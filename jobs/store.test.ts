// Run with: node --test jobs/store.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createJobStore } from './store.ts'
import { dueState, localParts } from './schedule.ts'

const TZ = 'America/New_York'

const SEED_DEFS = {
  'daily-brief': { name: 'Daily brief', schedule: { type: 'daily', time: '07:30' }, enabled: false, skillId: 'daily-brief' },
  'whoop-sleep-ingest': { name: 'WHOOP sleep sync', schedule: { type: 'daily', time: '11:00' }, enabled: false, runner: 'whoop-sleep' },
}

// What each `runner` name means. agentless/fixedProvider describe the code, so
// they live here rather than in saved state.
const RUNNERS = {
  'whoop-sleep': { agentless: true },
  // No shipped runner currently pins its provider; kept as a fixture so the
  // fixedProvider plumbing stays covered.
  'pinned-provider-runner': { fixedProvider: true },
}

async function freshStore(opts = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-'))
  return createJobStore({
    file: join(dir, 'jobs.json'),
    runsFile: join(dir, 'job-runs.jsonl'),
    notificationsFile: join(dir, 'notifications.json'),
    seedDefs: SEED_DEFS,
    runners: RUNNERS,
    tz: TZ,
    ...opts,
  })
}

test('seeds default jobs from the old studio-state shape, preserving enabled + time', async () => {
  const store = await freshStore()
  // This is the exact state that was on disk when the WHOOP sync was fixed.
  const jobs = await store.list({ seed: { 'whoop-sleep-ingest': { enabled: true, time: '11:00' }, 'daily-brief': { enabled: false } } })
  const whoop = jobs.find((j) => j.id === 'whoop-sleep-ingest')
  assert.equal(whoop.enabled, true, 'migration must not silently disable a job')
  assert.equal(whoop.schedule.time, '11:00')
  assert.equal(whoop.kind, 'seeded')
  assert.equal(jobs.find((j) => j.id === 'daily-brief').enabled, false)
})

test('an enabled job always has a next run after reschedule', async () => {
  const store = await freshStore()
  await store.list({ seed: { 'whoop-sleep-ingest': { enabled: true, time: '11:00' } } })
  const jobs = await store.reschedule()
  const whoop = jobs.find((j) => j.id === 'whoop-sleep-ingest')
  assert.ok(whoop.nextRunAt > Date.now(), 'enabled job must be scheduled')
  const p = localParts(whoop.nextRunAt, TZ)
  assert.equal(`${p.hour}:${String(p.minute).padStart(2, '0')}`, '11:00')
  // A disabled job carries no next run, so the tick loop can skip it cheaply.
  assert.equal(jobs.find((j) => j.id === 'daily-brief').nextRunAt, null)
})

// The whole point of the seeded/system distinction going away: a job that shipped
// with Totem is editable in every field, exactly like one you wrote yourself.
test('a seeded job can be renamed, re-described, and repointed at another skill', async () => {
  const store = await freshStore()
  await store.list()
  const patched = await store.update('daily-brief', {
    name: 'Morning rundown',
    description: 'My version.',
    skillId: 'my-own-brief',
  })
  assert.equal(patched.name, 'Morning rundown')
  assert.equal(patched.description, 'My version.')
  assert.equal(patched.skillId, 'my-own-brief')
  // Still seeded — that's provenance, and it's what lets the UI offer a reset.
  assert.equal(patched.kind, 'seeded')
})

test('a seeded job schedule and toggle stay editable', async () => {
  const store = await freshStore()
  await store.list()
  const moved = await store.update('daily-brief', { enabled: true, schedule: { type: 'weekly', time: '06:15', days: [1, 5] } })
  assert.equal(moved.enabled, true)
  assert.equal(moved.scheduleLabel, 'Mon, Fri at 6:15 AM')
  assert.ok(moved.nextRunAt > Date.now())
})

test('a seeded job can be deleted, and does not come back on the next boot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-'))
  const paths = {
    file: join(dir, 'jobs.json'),
    runsFile: join(dir, 'job-runs.jsonl'),
    notificationsFile: join(dir, 'notifications.json'),
  }
  const store = createJobStore({ ...paths, seedDefs: SEED_DEFS, runners: RUNNERS, tz: TZ })
  await store.list()
  const removed = await store.remove('daily-brief')
  assert.equal(removed.ok, true)
  assert.equal(removed.wasSeeded, true)
  assert.equal(await store.get('daily-brief'), null)

  // Restart: the backfill must respect the delete rather than overruling it.
  const rebooted = createJobStore({ ...paths, seedDefs: SEED_DEFS, runners: RUNNERS, tz: TZ })
  const jobs = await rebooted.list()
  assert.equal(jobs.find((j) => j.id === 'daily-brief'), undefined)
  // …but a genuinely new default still arrives.
  assert.ok(jobs.find((j) => j.id === 'whoop-sleep-ingest'))
})

test('a deleted default can be restored deliberately', async () => {
  const store = await freshStore()
  await store.list()
  await store.remove('daily-brief')
  const restored = await store.restore('daily-brief')
  assert.equal(restored.ok, true)
  assert.equal(restored.job.name, 'Daily brief')
  assert.equal(restored.job.skillId, 'daily-brief')
  // And restoring clears the tombstone, so it survives the next backfill.
  assert.ok((await store.list()).find((j) => j.id === 'daily-brief'))
})

test('restore refuses for a job that never shipped', async () => {
  const store = await freshStore()
  const mine = await store.create({ name: 'Mine', prompt: 'x' })
  await store.remove(mine.id)
  assert.equal((await store.restore(mine.id)).ok, false)
})

test('runner metadata comes from the registry, not from saved state', async () => {
  const store = await freshStore()
  const jobs = await store.list()
  const whoop = jobs.find((j) => j.id === 'whoop-sleep-ingest')
  assert.equal(whoop.runner, 'whoop-sleep')
  assert.equal(whoop.agentless, true)
  assert.equal(whoop.provider, undefined, 'an agentless job has no AI to pick')
  assert.equal(whoop.runnerMissing, false)
})

test('a job pointing at a runner the bridge no longer defines is flagged, not hidden', async () => {
  const store = await freshStore()
  await store.list()
  const patched = await store.update('daily-brief', { runner: 'runner-that-was-deleted' })
  assert.equal(patched.runnerMissing, true)
})

test('detaching a runner turns a code job into an ordinary prompt job', async () => {
  const store = await freshStore()
  await store.list()
  const patched = await store.update('whoop-sleep-ingest', { runner: null, prompt: 'Ask WHOOP nicely.' })
  assert.equal(patched.runner, null)
  assert.equal(patched.agentless, false)
  assert.equal(patched.prompt, 'Ask WHOOP nicely.')
  // It can pick an AI now that it is no longer two HTTP calls.
  assert.equal(patched.provider, 'default')
})

// Same trap as the runner one: `null ?? def.skillId` would hand the seed's skill
// straight back, so "stop using a skill, use this prompt instead" would not stick.
test('a seeded job can drop its skill in favour of an inline prompt', async () => {
  const store = await freshStore()
  await store.list()
  const patched = await store.update('daily-brief', { skillId: null, prompt: 'Just tell me the weather.' })
  assert.equal(patched.skillId, null)
  assert.equal(patched.prompt, 'Just tell me the weather.')
})

test('a job can be created against a skill instead of an inline prompt', async () => {
  const store = await freshStore()
  const job = await store.create({
    name: 'Second Plaud sweep',
    skillId: 'plaud-action-items-ingest',
    schedule: { type: 'daily', time: '17:00' },
  })
  assert.equal(job.skillId, 'plaud-action-items-ingest')
  assert.equal(job.kind, 'user')
  assert.equal(job.scheduleLabel, 'Every day at 5:00 PM')
})

test('an edit to a seeded job survives a restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-'))
  const paths = {
    file: join(dir, 'jobs.json'),
    runsFile: join(dir, 'job-runs.jsonl'),
    notificationsFile: join(dir, 'notifications.json'),
  }
  const store = createJobStore({ ...paths, seedDefs: SEED_DEFS, runners: RUNNERS, tz: TZ })
  await store.list()
  await store.update('daily-brief', { name: 'Morning rundown' })
  const rebooted = createJobStore({ ...paths, seedDefs: SEED_DEFS, runners: RUNNERS, tz: TZ })
  assert.equal((await rebooted.get('daily-brief')).name, 'Morning rundown')
})

// Upgrade path: a jobs.json written before this change has no name/runner/skillId
// stored for its built-ins, because the old code refused to persist them.
test('a pre-existing store without runner/skillId picks them up from the seed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-'))
  const file = join(dir, 'jobs.json')
  await writeFile(file, JSON.stringify({
    jobs: {
      'whoop-sleep-ingest': { enabled: true, schedule: { type: 'daily', time: '11:00' }, nextRunAt: null },
    },
  }))
  const store = createJobStore({
    file,
    runsFile: join(dir, 'job-runs.jsonl'),
    notificationsFile: join(dir, 'notifications.json'),
    seedDefs: SEED_DEFS,
    runners: RUNNERS,
    tz: TZ,
  })
  const whoop = (await store.list()).find((j) => j.id === 'whoop-sleep-ingest')
  assert.equal(whoop.name, 'WHOOP sleep sync')
  assert.equal(whoop.runner, 'whoop-sleep')
  assert.equal(whoop.agentless, true)
  assert.equal(whoop.enabled, true, 'the upgrade must not disable a running job')
})

test('user jobs round-trip a prompt, provider, and interval schedule', async () => {
  const store = await freshStore()
  const job = await store.create({
    name: '  Check the deploy  ',
    prompt: 'Check whether the latest deploy is healthy and summarise.',
    provider: 'claude',
    schedule: { type: 'interval', everyMinutes: 90 },
    notify: 'always',
  })
  assert.equal(job.name, 'Check the deploy')
  assert.equal(job.kind, 'user')
  assert.equal(job.provider, 'claude')
  assert.equal(job.scheduleLabel, 'Every 1h 30m')
  assert.ok(job.nextRunAt > Date.now())
  assert.equal((await store.get(job.id)).prompt, 'Check whether the latest deploy is healthy and summarise.')
  assert.equal((await store.remove(job.id)).ok, true)
  assert.equal(await store.get(job.id), null)
})

test('disabling clears the next run; re-enabling recomputes it', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'x', prompt: 'y', schedule: { type: 'daily', time: '09:00' } })
  assert.ok(job.nextRunAt)
  assert.equal((await store.update(job.id, { enabled: false })).nextRunAt, null)
  assert.ok((await store.update(job.id, { enabled: true })).nextRunAt > Date.now())
})

test('claim is exclusive, so two overlapping ticks cannot both run one job', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'x', prompt: 'y', schedule: { type: 'daily', time: '09:00' } })
  const first = await store.claim(job.id)
  assert.ok(first, 'first claim wins')
  assert.equal(await store.claim(job.id), null, 'second claim while running must be refused')
  await store.finish(job.id, { status: 'ok', startedAt: Date.now() - 10, output: 'done' })
  assert.ok(await store.claim(job.id), 'claimable again once finished')
})

test('a scheduled claim advances the slot; a manual run leaves it alone', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'x', prompt: 'y', schedule: { type: 'daily', time: '09:00' } })
  const slot = job.nextRunAt

  await store.claim(job.id, { trigger: 'manual' })
  await store.finish(job.id, { status: 'ok', startedAt: Date.now(), trigger: 'manual' })
  assert.equal((await store.get(job.id)).nextRunAt, slot, 'Run now must not cancel today’s real run')

  await store.claim(job.id, { trigger: 'schedule' })
  assert.ok((await store.get(job.id)).nextRunAt > slot, 'a scheduled run moves to the next slot')
})

// What the tick does with a slot past the catch-up window (runDueJobs in bridge.ts).
const missSlot = (store, job) => store.finish(job.id, { status: 'skipped', startedAt: job.nextRunAt, errorKind: 'missed', error: 'missed its slot' })

test('a missed slot is recorded once and the job moves on to its next time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 1, 4) }) // midnight in New York
  const store = await freshStore()
  const at = (day, hour, minute = 0) => Date.UTC(2026, 5, day, hour + 4, minute)
  const everyDay = [0, 1, 2, 3, 4, 5, 6]
  const make = (schedule) => store.create({ name: 'x', prompt: 'y', schedule })
  const jobs = [
    [await make({ type: 'daily', time: '09:00' }), at(4, 9)],
    [await make({ type: 'weekly', time: '09:00', days: [1] }), at(8, 9)], // June 1 is a Monday
    [await make({ type: 'window', from: '07:00', to: '23:00', everyMinutes: 60, days: everyDay }), at(3, 21)],
    // Stays on the times it had (00:45, 01:30, ...), not 45 minutes from when Totem came back.
    [await make({ type: 'interval', everyMinutes: 45 }), at(3, 21)],
  ] as [any, number][]

  const now = at(3, 20, 20) // Totem was off for almost three days
  t.mock.timers.setTime(now)
  for (const [job, next] of jobs) {
    assert.equal(dueState(job.nextRunAt, now, job.catchUpMinutes * 60_000), 'missed')
    const { job: after } = await missSlot(store, job)
    assert.equal(new Date(after.nextRunAt).toISOString(), new Date(next).toISOString(), job.schedule.type)
    assert.equal(after.lastRun.errorKind, 'missed')
  }
})

test('recording a missed slot leaves a job edited, switched off or made a watch meanwhile alone', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 5, 1, 4) })
  const store = await freshStore()
  const make = () => store.create({ name: 'x', prompt: 'y', schedule: { type: 'interval', everyMinutes: 60 } })
  const [edited, off, watch] = [await make(), await make(), await make()]
  t.mock.timers.setTime(Date.now() + 10 * 60 * 60_000)
  const { nextRunAt } = await store.update(edited.id, { schedule: { type: 'interval', everyMinutes: 1 } })
  await store.update(off.id, { enabled: false })
  await store.update(watch.id, { trigger: WATCH })
  t.mock.timers.setTime(nextRunAt + 1) // the edit's own time comes before the old slot is recorded
  assert.equal((await missSlot(store, edited)).job.nextRunAt, nextRunAt)
  assert.equal((await missSlot(store, off)).job.nextRunAt, null)
  const { job } = await missSlot(store, watch)
  assert.ok(job.trigger)
  assert.equal(job.nextRunAt, null)
})

test('failures accumulate and successes reset the counter', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'x', prompt: 'y', schedule: { type: 'daily', time: '09:00' } })
  for (const _ of [1, 2, 3]) {
    await store.claim(job.id)
    await store.finish(job.id, { status: 'error', startedAt: Date.now(), error: 'provider logged out', errorKind: 'provider-auth' })
  }
  let current = await store.get(job.id)
  assert.equal(current.consecutiveFailures, 3)
  assert.equal(current.lastRun.status, 'error')
  assert.equal(current.lastRun.errorKind, 'provider-auth')
  assert.equal(current.lastRun.error, 'provider logged out')

  await store.claim(job.id)
  await store.finish(job.id, { status: 'ok', startedAt: Date.now() })
  current = await store.get(job.id)
  assert.equal(current.consecutiveFailures, 0)
  assert.equal(current.lastRun.error, null)
})

test('finish judges the whole reply once and keeps the answer beside an unchanged status', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'Trail', prompt: 'p', schedule: { type: 'daily', time: '09:00' } })
  const finish = async (status, output) => {
    await store.claim(job.id)
    const { record } = await store.finish(job.id, { status, output, startedAt: Date.now() })
    // The answer reaches every place a screen reads a run from, across a reload.
    const saved = await store.get(job.id)
    assert.equal(saved.lastRun.problem, record.problem, output)
    assert.equal((await store.runs({ jobId: job.id, limit: 1 }))[0].problem, record.problem, output)
    assert.equal((await store.list()).find((j) => j.id === job.id).lastRun.problem, record.problem, output)
    assert.equal(saved.consecutiveFailures, 0)
    return record
  }
  // `preview` has lost its line breaks, so these are only told apart on the reply itself.
  for (const [status, output] of [
    ['ok', '## Trail report\n\nFAILED RUN: the page asked for a sign-in.'],
    ['ok', '## Trail report\n\nCouldn’t load the page after three tries.'],
    ['ok', '# Trail report\n\nRun failed: no access.'],
    ['skipped', '## Trail report\n\nI couldn’t open the page.'],
  ]) {
    const record = await finish(status, output)
    assert.equal(record.problem, true, output)
    assert.equal(record.status, status)
    assert.ok(!record.preview.includes('\n'))
  }
  for (const output of [
    '## Morning brief\n\n- Two flights on time\n- Rain from noon\n- I couldn’t load the pollen count',
    'Three things today\n- Garlic is ready to plant\n- I couldn’t check the tide table',
    'All four holds are ready to pick up\n\nI couldn’t open the fifth one',
    'Two beds are ready to plant.',
    '',
  ]) assert.ok(!('problem' in await finish('ok', output)), output)

  // A runner that got only part of the way: no status of its own, so nothing that reads one changes.
  const partly = await finish('degraded', '0 headlines seen, 0 new; 3 searches failed')
  assert.equal(partly.status, 'ok')
  assert.equal(partly.problem, true)
})

test('an error needs no second mark, and a run from before the mark keeps its record', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-'))
  const files = { file: join(dir, 'jobs.json'), runsFile: join(dir, 'job-runs.jsonl') }
  const store = await freshStore(files)
  const job = await store.create({ name: 'Trail', prompt: 'p', schedule: { type: 'daily', time: '09:00' } })
  const { record } = await store.finish(job.id, { status: 'error', error: 'Timed out.', output: 'FAILED RUN: no access.', startedAt: Date.now() })
  assert.equal(record.status, 'error')
  assert.ok(!('problem' in record))

  const old = { ts: 1, status: 'ok', startedAt: 1, ms: 0, trigger: 'schedule', preview: 'FAILED RUN: no access.' }
  const raw = JSON.parse(await readFile(files.file, 'utf8'))
  raw.jobs[job.id].lastRun = old
  await writeFile(files.file, JSON.stringify(raw))
  await writeFile(files.runsFile, JSON.stringify({ ...old, jobId: job.id }) + '\n')
  const again = await freshStore(files)
  await again.reschedule()
  assert.deepEqual((await again.get(job.id)).lastRun, old)
  assert.deepEqual(await again.runs({ jobId: job.id }), [{ ...old, jobId: job.id }])
})

test('run history is newest-first and filterable per job', async () => {
  const store = await freshStore()
  const a = await store.create({ name: 'a', prompt: 'p', schedule: { type: 'daily', time: '09:00' } })
  const b = await store.create({ name: 'b', prompt: 'p', schedule: { type: 'daily', time: '09:00' } })
  for (const id of [a.id, b.id, a.id]) {
    await store.claim(id)
    await store.finish(id, { status: 'ok', startedAt: Date.now(), output: `ran ${id}` })
  }
  const all = await store.runs()
  assert.equal(all.length, 3)
  assert.ok(all[0].ts >= all[1].ts, 'newest first')
  assert.equal((await store.runs({ jobId: a.id })).length, 2)
  assert.equal((await store.runs({ jobId: b.id })).length, 1)
})

test('a jobs file that cannot be read is left alone, never replaced by the defaults', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-'))
  const file = join(dir, 'jobs.json')
  const store = createJobStore({ file, runsFile: join(dir, 'runs.jsonl'), notificationsFile: join(dir, 'n.json'), seedDefs: SEED_DEFS, runners: RUNNERS, tz: TZ })
  const mine = await store.create({ name: 'Mine', prompt: 'Do it.' })
  const good = await readFile(file, 'utf8')
  for (const damaged of [good + ',', '', '[]', '{}', '{"jobs":[]}']) {
    await writeFile(file, damaged)
    for (const call of [() => store.list(), () => store.reschedule(), () => store.create({ name: 'Other' }), () => store.claim(mine.id)]) {
      await assert.rejects(call, { code: 'JOBS_UNREADABLE' })
    }
    assert.equal(await readFile(file, 'utf8'), damaged)
  }
  await writeFile(file, good)
  assert.equal((await store.get(mine.id)).prompt, 'Do it.')
})

test('a run that ends while the jobs file cannot be read is recorded once it can', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-'))
  const file = join(dir, 'jobs.json')
  const store = createJobStore({ file, runsFile: join(dir, 'runs.jsonl'), notificationsFile: join(dir, 'n.json'), seedDefs: SEED_DEFS, runners: RUNNERS, tz: TZ })
  const { id } = await store.create({ name: 'Mine', prompt: 'Do it.' })
  await store.claim(id)
  const good = await readFile(file, 'utf8')
  await writeFile(file, good + ',')
  await assert.rejects(store.finish(id, { status: 'ok' }), { code: 'JOBS_UNREADABLE' })
  // The file comes back only once a save has failed and is waiting to try again.
  let tryAgain
  const waiting = new Promise((resolve) => t.mock.method(globalThis, 'setTimeout', (fn) => { tryAgain = fn; resolve(null) }))
  const done = store.finish(id, { status: 'ok' }, { retryMs: 5 })
  await Promise.race([waiting, done])
  await writeFile(file, good)
  tryAgain()
  assert.equal((await done).job.lastRun.status, 'ok')
  assert.equal((await store.get(id)).lastRun.status, 'ok')
})

test('concurrent mutations do not lose writes', async () => {
  // Without the mutex these read-modify-writes clobber each other and only the
  // last one survives, which is how a toggle flipped during a run gets lost.
  const store = await freshStore()
  const created = await Promise.all(
    Array.from({ length: 12 }, (_, i) => store.create({ name: `job ${i}`, prompt: 'p', schedule: { type: 'daily', time: '09:00' } })),
  )
  const jobs = await store.list()
  assert.equal(jobs.filter((j) => j.kind === 'user').length, 12)
  await Promise.all(created.map((j, i) => store.update(j.id, { enabled: i % 2 === 0 })))
  const after = await store.list()
  assert.equal(after.filter((j) => j.kind === 'user' && j.enabled).length, 6)
})

test('notifications ring buffer records errors and marks them read', async () => {
  const store = await freshStore()
  await store.notify({ level: 'error', title: 'Job failed', body: 'cursor is logged out', jobId: 'x' })
  await store.notify({ level: 'info', title: 'Job ran' })
  let feed = await store.notifications()
  assert.equal(feed.unread, 2)
  assert.equal(feed.items[0].title, 'Job ran', 'newest first')
  await store.markNotificationsRead([feed.items[0].id])
  feed = await store.notifications()
  assert.equal(feed.unread, 1)
  await store.markNotificationsRead()
  assert.equal((await store.notifications()).unread, 0)
})

test('the notification webhook is best effort and never breaks a run', async () => {
  const calls = []
  const store = await freshStore({
    webhookUrl: 'https://ntfy.example/totem',
    fetchImpl: async (url, init) => { calls.push({ url, init }); throw new Error('network down') },
  })
  // Must resolve despite the webhook throwing.
  const item = await store.notify({ level: 'error', title: 'Job failed', body: 'boom' })
  assert.equal(item.title, 'Job failed')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.headers.Title, 'Job failed')
  assert.equal(calls[0].init.headers.Priority, 'high')
  assert.equal((await store.notifications()).unread, 1, 'stored even though delivery failed')
})

test('a notification the dedupe gate held back does not go out over the webhook either', async () => {
  const calls = []
  const store = await freshStore({
    webhookUrl: 'https://ntfy.example/totem',
    fetchImpl: async (url, init) => { calls.push({ url, init }); return { ok: true } },
    deliver: async () => ({ ok: false, suppressed: true, reason: 'same-key' }),
  })
  const item = await store.notify({ level: 'error', title: 'Job failed', body: 'boom' })
  assert.equal(calls.length, 0)
  assert.equal((await store.notifications()).unread, 1, 'still in the job log')
  // The caller can tell: dev/alerts.ts counts an alert delivered only if it was.
  assert.equal(item.delivery.suppressed, true)
})

test('a job added to the code catalog later appears without wiping the store', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-'))
  const paths = {
    file: join(dir, 'jobs.json'),
    runsFile: join(dir, 'job-runs.jsonl'),
    notificationsFile: join(dir, 'notifications.json'),
    tz: TZ,
  }
  const before = createJobStore({ ...paths, seedDefs: SEED_DEFS, runners: RUNNERS })
  await before.update('daily-brief', { enabled: true })

  const after = createJobStore({
    ...paths,
    runners: RUNNERS,
    seedDefs: { ...SEED_DEFS, 'brand-new-job': { name: 'Brand new', schedule: { type: 'daily', time: '05:00' } } },
  })
  const jobs = await after.list()
  assert.ok(jobs.find((j) => j.id === 'brand-new-job'), 'new built-in backfilled')
  assert.equal(jobs.find((j) => j.id === 'daily-brief').enabled, true, 'existing state preserved')
  // And it survives to disk, not just this read.
  const onDisk = JSON.parse(await readFile(paths.file, 'utf8'))
  assert.ok(onDisk.jobs['brand-new-job'])
})

test('a seeded job can be pointed at a different AI, but an agentless one cannot', async () => {
  const store = await freshStore()
  await store.list()
  const brief = await store.update('daily-brief', { provider: 'claude', model: 'opus' })
  assert.equal(brief.provider, 'claude')
  assert.equal(brief.model, 'opus')
  // The WHOOP sync is plain HTTP against WHOOP's API — there is no AI to choose,
  // so the field must not exist rather than sit there doing nothing.
  const whoop = await store.update('whoop-sleep-ingest', { provider: 'claude' })
  assert.equal(whoop.agentless, true)
  assert.equal(whoop.provider, undefined)
  assert.equal((await store.get('whoop-sleep-ingest')).provider, undefined)
})

test('user jobs default to the default provider rather than a hardcoded one', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'x', prompt: 'y', schedule: { type: 'daily', time: '09:00' } })
  assert.equal(job.provider, 'default')
})

test('a notification is handed to the delivery hook as well as written down', async () => {
  // jobs/store owns the raising of a notification; notify/ owns getting it to the
  // phone. Before this hook, a failed WHOOP sync died in a JSON ring nobody opened.
  const delivered = []
  const store = await freshStore({ deliver: async (item) => { delivered.push(item) } })
  await store.notify({ level: 'error', title: 'WHOOP sleep sync failed', body: 'token refresh 400', jobId: 'whoop-sleep-ingest' })
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].title, 'WHOOP sleep sync failed')
  assert.equal(delivered[0].jobId, 'whoop-sleep-ingest')
  assert.equal((await store.notifications()).items.length, 1)
})

test('a failing delivery hook never loses the notification', async () => {
  const store = await freshStore({ deliver: async () => { throw new Error('phone is gone') } })
  await store.notify({ level: 'error', title: 'still recorded' })
  const { items } = await store.notifications()
  assert.equal(items[0].title, 'still recorded')
})

test('a notification can name its own category, and defaults to a job failure', async () => {
  // Everything routed as `job.failed` meant approval codes deferred overnight —
  // and a single-use, time-limited code that arrives in the morning is worthless.
  const seen = []
  const store = await freshStore({ deliver: async (item) => { seen.push(item) } })
  await store.notify({ title: 'Approval needed', category: 'approval.pending', url: '/logs' })
  await store.notify({ title: 'WHOOP sync failed', level: 'error' })
  assert.deepEqual(seen.map((i) => i.category), ['approval.pending', 'job.failed'])
  assert.equal(seen[0].url, '/logs')
})

test('a job saved under a renamed id and runner carries over with its settings', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-rename-'))
  const file = join(dir, 'jobs.json')
  await writeFile(file, JSON.stringify({
    jobs: { 'old-sync': { enabled: true, runner: 'old-runner', schedule: { type: 'interval', everyMinutes: 15 }, createdAt: '2026-09-01T00:00:00.000Z' } },
    deletedSeeds: [],
  }))
  const store = createJobStore({
    file, runsFile: join(dir, 'runs.jsonl'), notificationsFile: join(dir, 'n.json'),
    seedDefs: { 'new-sync': { name: 'Sync', runner: 'new-runner', enabled: false, schedule: { type: 'interval', everyMinutes: 15 } } },
    runners: { 'new-runner': { agentless: true } },
    tz: TZ,
    renamedIds: { 'old-sync': 'new-sync' },
    renamedRunners: { 'old-runner': 'new-runner' },
  })
  const jobs = await store.list()
  assert.deepEqual(jobs.map((j) => j.id), ['new-sync'])
  assert.equal(jobs[0].enabled, true, 'an enabled job stays enabled')
  assert.equal(jobs[0].runner, 'new-runner')
})

test('a saved job under a retired id is dropped, enabled or deleted, and nothing tries to run it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-retired-'))
  const file = join(dir, 'jobs.json')
  await writeFile(file, JSON.stringify({
    jobs: {
      'task-sheet-sync': { enabled: true, runner: 'task-sheet-sync', schedule: { type: 'interval', everyMinutes: 15 }, nextRunAt: 1, createdAt: '2026-09-01T00:00:00.000Z' },
      'older-sheet-sync': { enabled: true, runner: 'older-sheet-sync', schedule: { type: 'interval', everyMinutes: 15 }, createdAt: '2026-09-01T00:00:00.000Z' },
      'daily-brief': { enabled: false, skillId: 'daily-brief', schedule: { type: 'daily', time: '07:30' }, createdAt: '2026-09-01T00:00:00.000Z' },
    },
    deletedSeeds: ['task-sheet-sync', 'whoop-sleep-ingest'],
  }))
  const store = createJobStore({
    file, runsFile: join(dir, 'runs.jsonl'), notificationsFile: join(dir, 'n.json'),
    seedDefs: SEED_DEFS, runners: RUNNERS, tz: TZ,
    retiredIds: ['task-sheet-sync', 'older-sheet-sync'],
  })
  const jobs = await store.list()
  assert.deepEqual(jobs.map((j) => j.id).sort(), ['daily-brief'])
  assert.ok(jobs.every((j) => !j.runnerMissing))
  assert.equal((await store.reschedule()).some((j) => j.id === 'task-sheet-sync'), false)
  // The file sheds it with the next write.
  await store.update('daily-brief', { enabled: true })
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(Object.keys(saved.jobs).sort(), ['daily-brief'])
  assert.deepEqual(saved.deletedSeeds, ['whoop-sleep-ingest'], 'only the retired id leaves the deleted list')
})

test('a job whose code was retired is dropped from a saved store, not run or re-seeded', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-retired-'))
  const file = join(dir, 'jobs.json')
  await writeFile(file, JSON.stringify({
    jobs: {
      'github-todos-sync': { enabled: true, runner: 'github-todos-sync', schedule: { type: 'interval', everyMinutes: 15 }, nextRunAt: 1, createdAt: '2026-09-01T00:00:00.000Z' },
      'kept': { enabled: true, runner: 'kept-runner', schedule: { type: 'interval', everyMinutes: 15 }, createdAt: '2026-09-01T00:00:00.000Z' },
    },
    deletedSeeds: ['github-todos-sync'],
  }))
  const options = {
    file, runsFile: join(dir, 'runs.jsonl'), notificationsFile: join(dir, 'n.json'),
    seedDefs: { kept: { name: 'Kept', runner: 'kept-runner', enabled: false, schedule: { type: 'interval', everyMinutes: 15 } } },
    runners: { 'kept-runner': { agentless: true } },
    tz: TZ,
    retiredIds: ['github-todos-sync'],
  }
  const store = createJobStore(options)
  const jobs = await store.list()
  assert.deepEqual(jobs.map((j) => j.id), ['kept'])
  assert.equal(jobs[0].enabled, true, 'the other saved jobs keep their settings')
  assert.ok(!(await store.reschedule()).some((j) => j.id === 'github-todos-sync'), 'nothing schedules it')
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(Object.hasOwn(saved.jobs, 'github-todos-sync'), false, 'the stale entry is written out of jobs.json')
  assert.deepEqual(saved.deletedSeeds, [])
  // A fresh store over the rewritten file reads it cleanly.
  assert.deepEqual((await createJobStore(options).list()).map((j) => j.id), ['kept'])
})

// ---- watch triggers --------------------------------------------------------

const WATCH = { type: 'watch', source: { kind: 'git', repo: 'https://github.com/o/r.git', ref: 'main' }, everyMinutes: 2 }
const KEY = 'git https://github.com/o/r.git main'

test('a watch job has no clock-based next run, ever', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'Deploy', prompt: 'deploy it', trigger: WATCH })
  assert.equal(job.nextRunAt, null)
  assert.match(job.scheduleLabel, /^When main changes in o\/r/)
  const [after] = (await store.reschedule()).filter((j) => j.id === job.id)
  assert.equal(after.nextRunAt, null)
  const claimed = await store.claim(job.id, { trigger: 'watch' })
  assert.equal(claimed.nextRunAt, null)
  const { job: done } = await store.finish(job.id, { status: 'ok', startedAt: Date.now(), trigger: 'watch', event: 'main moved' })
  assert.equal(done.nextRunAt, null)
  assert.equal(done.lastRun.event, 'main moved')
})

test('switching between schedule and watch recomputes the next run and resets the baseline', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'Flip', prompt: 'x', schedule: { type: 'daily', time: '09:00' } })
  assert.ok(job.nextRunAt)
  const watching = await store.update(job.id, { trigger: WATCH })
  assert.equal(watching.nextRunAt, null)
  await store.recordWatch(job.id, { seen: { [KEY]: { fingerprint: 'abc', label: 'abc' } }, checkedAt: 1 })
  assert.equal((await store.update(job.id, { trigger: { ...WATCH, everyMinutes: 10 } })).watch.seen[KEY].fingerprint, 'abc', 'same source keeps its baseline')
  assert.equal((await store.update(job.id, { trigger: { ...WATCH, source: { ...WATCH.source, ref: 'dev' } } })).watch, null, 'a new source starts over')
  const back = await store.update(job.id, { trigger: null })
  assert.equal(back.trigger, null)
  assert.ok(back.nextRunAt)
})

test('adding a source keeps the baselines of the ones it already watches, and checks at once', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'Two', prompt: 'x', trigger: WATCH })
  await store.recordWatch(job.id, { seen: { [KEY]: { fingerprint: 'abc', label: 'abc' } }, checkedAt: 1 })
  const other = { kind: 'git', repo: 'https://github.com/o/s.git', ref: 'main' }
  const both = await store.update(job.id, { trigger: { type: 'watch', sources: [WATCH.source, other], everyMinutes: 2 } })
  assert.deepEqual(Object.keys(both.watch.seen), [KEY])
  assert.equal(both.watch.checkedAt, null)
  assert.match(both.scheduleLabel, /^When main in o\/r or main in o\/s changes/)
  const one = await store.update(job.id, { trigger: { type: 'watch', sources: [other], everyMinutes: 2 } })
  assert.equal(one.watch, null, 'nothing it still watches had a baseline')
})

test('a saved single-source watch from before lists of sources keeps its baseline', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'Old', prompt: 'x', trigger: WATCH })
  await store.recordWatch(job.id, { fingerprint: 'abc', label: 'abc', checkedAt: 1 })
  const [after] = (await store.list()).filter((j) => j.id === job.id)
  assert.deepEqual(after.watch.seen, { [KEY]: { fingerprint: 'abc', label: 'abc' } })
})

test('recordWatch saves check state without counting as an edit, and only for watch jobs', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'W', prompt: 'x', trigger: WATCH })
  const saved = await store.recordWatch(job.id, { seen: { [KEY]: { fingerprint: 'f1', label: 'f1' } }, label: 'f1', checkedAt: 5, error: null })
  assert.deepEqual({ ...saved.watch }, { seen: { [KEY]: { fingerprint: 'f1', label: 'f1' } }, label: 'f1', checkedAt: 5, changedAt: null, error: null, failures: 0 })
  assert.equal(saved.updatedAt, job.updatedAt)
  const plain = await store.create({ name: 'P', prompt: 'x' })
  assert.equal(await store.recordWatch(plain.id, { fingerprint: 'f' }), null)
})

test('a seed can ship a watch trigger and a notify mode', async () => {
  const store = await freshStore({
    seedDefs: { ...SEED_DEFS, deploy: { name: 'Deploy', runner: 'whoop-sleep', enabled: false, notify: 'always', schedule: { type: 'daily', time: '04:00' }, trigger: WATCH } },
  })
  const job = (await store.list()).find((j) => j.id === 'deploy')
  assert.equal(job.notify, 'always')
  assert.equal(job.trigger.sources[0].ref, 'main')
  assert.equal(job.nextRunAt, null)
})

test('recoverInterrupted fails runs a restart cut off, so the job can run again', async () => {
  const store = await freshStore()
  const job = await store.create({ name: 'Long', prompt: 'x' })
  await store.claim(job.id, { trigger: 'manual' })
  assert.equal(await store.claim(job.id, { trigger: 'manual' }), null, 'still running blocks a claim')
  assert.deepEqual(await store.recoverInterrupted(), [job.id])
  const after = await store.get(job.id)
  assert.equal(after.lastRun.status, 'error')
  assert.equal(after.lastRun.errorKind, 'interrupted')
  assert.ok(await store.claim(job.id, { trigger: 'manual' }), 'claimable again')
  assert.deepEqual(await store.recoverInterrupted({ before: (await store.get(job.id)).lastRun.startedAt }), [], 'a run this process started is left alone')
  assert.deepEqual(await store.recoverInterrupted(), [job.id].slice(0, 1), 'the new claim is itself running')
  assert.deepEqual(await store.recoverInterrupted(), [])
})

test('a job keeps its gitSync hosts across a reload, minus any it cannot use', async () => {
  const store = await freshStore()
  await store.list()
  const patched = await store.update('daily-brief', {
    gitSync: { hosts: [{ name: 'here' }, { name: 'box', ssh: '-oProxyCommand=x', dir: '~/r' }], install: 'scripts/i.sh' },
  })
  assert.deepEqual(patched.gitSync, { hosts: [{ name: 'here', ssh: null, dir: null }], install: 'scripts/i.sh' })
  const again = (await store.list()).find((j) => j.id === 'daily-brief')
  assert.deepEqual(again.gitSync, patched.gitSync)
  assert.equal((await store.update('daily-brief', { gitSync: null })).gitSync, null)
})

test('a seed may ship an inline prompt (an agent totem), and an edit to it is kept', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-'))
  const paths = { file: join(dir, 'jobs.json'), runsFile: join(dir, 'job-runs.jsonl'), notificationsFile: join(dir, 'notifications.json') }
  const seeds = { ...SEED_DEFS, 'standing-agent': { name: 'Standing agent', schedule: { type: 'weekly', time: '09:00', days: [1, 3] }, enabled: false, prompt: 'Do the thing.' } }
  const store = createJobStore({ ...paths, seedDefs: seeds, runners: RUNNERS, tz: TZ })
  const job = (await store.list()).find((j) => j.id === 'standing-agent')
  assert.deepEqual([job.prompt, job.enabled, job.runner, job.skillId], ['Do the thing.', false, null, null])
  await store.update('standing-agent', { prompt: 'Do it my way.' })
  const rebooted = createJobStore({ ...paths, seedDefs: seeds, runners: RUNNERS, tz: TZ })
  assert.equal((await rebooted.get('standing-agent')).prompt, 'Do it my way.')
  await store.update('standing-agent', { prompt: '' })
  assert.equal((await rebooted.get('standing-agent')).prompt, '', 'a cleared prompt stays cleared')
})

test("a totem's access is kept only as a known mode, and unset stays the standard limits", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-jobs-'))
  const paths = { file: join(dir, 'jobs.json'), runsFile: join(dir, 'job-runs.jsonl'), notificationsFile: join(dir, 'notifications.json') }
  const store = createJobStore({ ...paths, seedDefs: SEED_DEFS, runners: RUNNERS, tz: TZ })
  const plain = await store.create({ name: 'Watcher', prompt: 'Watch a page.' })
  assert.equal(plain.access, null, 'a new totem without the setting keeps the standard limits')
  const odd = await store.create({ name: 'Odd', prompt: 'x', access: 'root' })
  assert.equal(odd.access, null, 'an unknown mode is dropped, not trusted')
  const sweeper = await store.create({ name: 'Sweeper', prompt: 'Check the fleet.', access: 'full' })
  assert.equal(sweeper.access, 'full')
  assert.equal((await store.update(plain.id, { access: 'full' })).access, 'full')
  assert.equal((await store.update(sweeper.id, { access: null })).access, null)
  assert.equal((await store.update(plain.id, { name: 'Watcher 2' })).access, 'full', 'an unrelated edit keeps it')
  const rebooted = createJobStore({ ...paths, seedDefs: SEED_DEFS, runners: RUNNERS, tz: TZ })
  assert.equal((await rebooted.get(plain.id)).access, 'full')
  assert.equal((await rebooted.get(sweeper.id)).access, null)
})
