// Run with: node --test feed/wrapped/wrapped.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

import { OWNER_ACTOR } from '../../logs/store.ts'
import { createRetiredHttpHandler } from '../../http/retired.ts'
import { MIGRATIONS, openFeedDatabase } from '../db.ts'
import { harness } from '../testing.ts'
import { MIN_WEEK_PARTS, PARTS, PART_IDS, qualifying, refusalLine } from './parts.ts'
import { WRAPPED_NOTE, ruleSuggestions, suggestPrompt } from './suggest.ts'
import { createWrapped } from './wrapped.ts'

const OWNER = { actor: OWNER_ACTOR, auth: 'session' }

const dev = (o = {}) => ({ mergedPrs: 0, repos: [], titles: [], threads: 0, runs: 0, busiestDay: null, ...o })
const prompting = (o = {}) => ({ messages: 0, chats: 0, medianChars: 120, questionShare: 0, withFiles: 0, openers: [], busiestHour: null, t3Threads: null, ...o })
const life = (o = {}) => ({ habitDays: 0, habitEntries: 0, bestHabit: null, tasksDone: 0, ...o })
const fitness = (o = {}) => ({ activities: 0, distanceKm: 0, movingMinutes: 0, longest: null, sleepNights: null, avgSleepHours: null, ...o })
const ai = (o = {}) => ({ runs: 0, days: 0, byProvider: [], byChannel: [], ...o })
const taste = (o = {}) => ({ ratings: 0, likes: 0, dislikes: 0, days: 0, minutes: 0, topics: [], sources: [], ...o })

// Each part, just under its bar and just at it.
const BARS = {
  dev: [[dev({ mergedPrs: 2, threads: 4 }), false], [dev({ mergedPrs: 3 }), true], [dev({ threads: 5 }), true], [dev({ mergedPrs: 2, threads: null }), false]],
  prompting: [[prompting({ messages: 9 }), false], [prompting({ messages: 10 }), true]],
  life: [[life({ habitDays: 3, tasksDone: 4 }), false], [life({ habitDays: 4 }), true], [life({ tasksDone: 5 }), true]],
  fitness: [[fitness({ activities: 1, sleepNights: 3 }), false], [fitness({ activities: 2 }), true], [fitness({ sleepNights: 4 }), true]],
  ai: [[ai({ runs: 50, days: 2 }), false], [ai({ runs: 4, days: 4 }), false], [ai({ runs: 5, days: 3 }), true]],
  taste: [[taste({ ratings: 4 }), false], [taste({ ratings: 5 }), true]],
} as const

test('every part renders only at or above its bar, and an unread part is no part', () => {
  assert.deepEqual(Object.keys(BARS).sort(), [...PART_IDS].sort())
  for (const [id, cases] of Object.entries(BARS)) {
    for (const [stats, ok] of cases) {
      assert.deepEqual(qualifying({ [id]: stats }), ok ? [id] : [], `${id} ${JSON.stringify(stats)}`)
      if (ok) assert.ok(PARTS[id].slides(stats).length >= 1, `${id} makes a slide`)
    }
    assert.deepEqual(qualifying({ [id]: null }), [], `${id} unread`)
  }
})

test('Krakatoa is not a part, and a krakatoa source is never read', async (t) => {
  assert.deepEqual([...PART_IDS], ['dev', 'prompting', 'life', 'fitness', 'ai', 'taste'])
  assert.equal(PART_IDS.some((id) => /krakatoa|food|nutrition/i.test(id + PARTS[id].label)), false)
  const s = setup(t, { sources: { krakatoa: () => { throw new Error('read Krakatoa') } } as any })
  const stats = await s.wrapped.collect({ from: '2026-12-04', to: '2026-12-10', startMs: 0, endMs: Date.now() }, PART_IDS)
  assert.equal('krakatoa' in stats, false)
  assert.equal(s.reads.krakatoa, undefined)
})

test('the refusal is one line, naming what the part needs', () => {
  for (const id of [...PART_IDS, 'week'] as const) {
    const line = refusalLine(id, 1)
    assert.equal(line.includes('\n'), false)
    assert.ok(line.length < 160, line)
  }
  assert.match(refusalLine('dev'), /3 merged pull requests or 5 T3 Code threads/)
})

function setup(t, { sources = null as any, enabled = true, curatorReply = null as null | string, createTask = null as any, oldDecision = undefined as any } = {}) {
  const h = harness({ curatorOn: curatorReply != null })
  if (curatorReply != null) h.cur.setReply(() => curatorReply)
  if (enabled) h.service.updateSettings({ enabled: true })
  const writes = { tasks: [] as any[], notes: [] as any[] }
  const reads: Record<string, number> = {}
  const count = (id: string, v: any) => () => { reads[id] = (reads[id] || 0) + 1; return v }
  const wrapped = createWrapped({
    db: h.db, feed: h.service, tz: 'America/New_York', now: h.clock,
    sources: sources ?? {
      dev: count('dev', dev({ mergedPrs: 6, threads: 30, repos: [{ name: 'totem', count: 6 }], titles: ['A', 'B'] })),
      prompting: count('prompting', prompting({ messages: 40, chats: 9, medianChars: 60, questionShare: 0.7 })),
      life: count('life', life({ habitDays: 5, habitEntries: 9 })),
      fitness: count('fitness', fitness({ activities: 1 })),
      ai: count('ai', ai({ runs: 2, days: 1 })),
    },
    curator: curatorReply != null ? h.cur.curator : null,
    oldDecision,
    createTask: createTask ?? ((input) => { writes.tasks.push(input); return `t${writes.tasks.length}` }),
    writeNote: async (path, md) => { writes.notes.push({ path, md }) },
    actionLog: { record: (e) => h.log.push(e) },
  })
  return { ...h, wrapped, writes, reads }
}

test('fewer than three parts: no Sunday wrap, nothing written', async (t) => {
  const s = setup(t, { sources: { dev: () => dev({ mergedPrs: 4 }), prompting: () => prompting({ messages: 3 }), fitness: () => { throw new Error('Bushido down') } } })
  const out = await s.wrapped.sundayRun()
  assert.equal(out.status, 'ok')
  assert.match(out.output, /No wrap this week/)
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM wraps').get().n, 0)
  assert.equal((await s.wrapped.state()).week, null)
  assert.ok(MIN_WEEK_PARTS === 3)
})

test('the Sunday wrap: slides for each part, suggestions pending, nothing written on its own', async (t) => {
  const s = setup(t)
  const out = await s.wrapped.sundayRun()
  assert.match(out.output, /Wrapped the week/)
  const { week } = await s.wrapped.state()
  assert.deepEqual(week.parts, ['dev', 'prompting', 'life'])
  const parts = week.slides.map((x) => x.part)
  assert.equal(parts[0], 'intro')
  assert.ok(parts.includes('dev') && parts.includes('prompting') && parts.includes('life'))
  assert.equal(parts.includes('fitness') || parts.includes('ai') || parts.includes('taste'), false, 'below the bar never renders')
  assert.deepEqual(parts.slice(-2), ['suggestions', 'outro'])
  assert.ok(week.suggestions.length >= 2 && week.suggestions.length <= 3)
  for (const sug of week.suggestions) {
    assert.equal(sug.decision, 'pending')
    assert.equal(sug.applied, false)
  }
  assert.deepEqual(s.writes, { tasks: [], notes: [] })
  // Once a week: a second run adds nothing.
  await s.wrapped.sundayRun()
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM wraps').get().n, 1)
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM wrap_suggestions').get().n, week.suggestions.length)
})

test('nothing is made until the owner accepts; accepting makes it once, and one turned down is never made', async (t) => {
  const s = setup(t)
  await s.wrapped.sundayRun()
  const { week } = await s.wrapped.state()
  const task = week.suggestions.find((x) => x.effect === 'task')
  const note = week.suggestions.find((x) => x.effect === 'note')
  assert.ok(task && note, JSON.stringify(week.suggestions.map((x) => x.effect)))
  assert.deepEqual(s.writes, { tasks: [], notes: [] })

  assert.deepEqual(await s.wrapped.apply(task.id, OWNER), { applied: true, result: 'task:t1' })
  await s.wrapped.apply(task.id, OWNER)
  assert.equal(s.writes.tasks.length, 1, 'a second tap makes no second task')
  assert.match(s.writes.tasks[0].description, /Weekly Wrapped/)
  assert.throws(() => s.wrapped.decline(task.id, OWNER), { code: 'SUGGESTION_APPLIED', status: 409 })

  assert.deepEqual(s.wrapped.decline(note.id, OWNER), { declined: true })
  s.wrapped.decline(note.id, OWNER)
  await assert.rejects(s.wrapped.apply(note.id, OWNER), { code: 'SUGGESTION_DECLINED', status: 409 })
  assert.equal(s.writes.notes.length, 0)
  const now = (await s.wrapped.state()).week.suggestions
  assert.deepEqual([task, note].map((x) => now.find((y) => y.id === x.id)).map((x) => [x.decision, x.applied]), [['accepted', true], ['declined', false]])
  assert.equal(s.log.filter((e) => e.action === 'feed.wrapped.decline').length, 1)
  assert.equal(s.log.filter((e) => e.action === 'feed.wrapped.apply').length, 1)
  await assert.rejects(s.wrapped.apply('nope'), { code: 'SUGGESTION_NOT_FOUND', status: 404 })
  assert.throws(() => s.wrapped.decline('nope'), { code: 'SUGGESTION_NOT_FOUND', status: 404 })
})

test('a suggestion from before #555 keeps the answer its recommendation has', async (t) => {
  const old: Record<string, string> = {}
  const s = setup(t, { oldDecision: (id) => { if (old[id] === 'broken') throw new Error('no such table'); return old[id] } })
  await s.wrapped.sundayRun()
  const ids = (await s.wrapped.state()).week.suggestions.map((x) => x.id)
  ids.forEach((id, i) => s.db.prepare('UPDATE wrap_suggestions SET rec_id = ? WHERE id = ?').run(`rec-${i}`, id))
  const decision = async (i) => (await s.wrapped.state()).week.suggestions[i].decision
  old['rec-0'] = 'declined'
  assert.equal(await decision(0), 'declined')
  await assert.rejects(s.wrapped.apply(ids[0], OWNER), { code: 'SUGGESTION_DECLINED' })
  old['rec-0'] = 'deferred'
  assert.equal(await decision(0), 'deferred')
  old['rec-1'] = 'broken'
  assert.equal(await decision(1), 'pending', 'an unreadable table is not a decision')
  // Accepted before the update with nothing made yet: Accept still makes it.
  old['rec-1'] = 'accepted'
  assert.equal(await decision(1), 'accepted')
  await s.wrapped.apply(ids[1], OWNER)
  assert.equal(s.writes.tasks.length + s.writes.notes.length, 1)
})

/** The route an iPhone app from before #555 sends his decision to. */
async function oldRoute(s, method, path, body?: any) {
  const handler = createRetiredHttpHandler({ wrapped: s.wrapped, authMethod: () => 'session' })
  const req: any = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), { method, url: path })
  const out: any = {}
  const res = { writeHead: (status) => { out.status = status }, end: (text) => { out.json = JSON.parse(text) } }
  out.handled = await handler(req, res, new URL(path, 'http://x'))
  return out
}

test('an older app’s decision still makes the task, and its follow-up apply makes no second one', async (t) => {
  const s = setup(t)
  await s.wrapped.sundayRun()
  const [a, b, c] = (await s.wrapped.state()).week.suggestions
  const yes = await oldRoute(s, 'POST', `/api/recs/${a.recId}/decision`, { decision: 'accepted' })
  assert.equal(yes.status, 200)
  assert.deepEqual(yes.json, { rec: { id: a.recId, decision: 'accepted' }, applied: true })
  await s.wrapped.apply(a.id, OWNER)
  assert.equal(s.writes.tasks.length + s.writes.notes.length, 1)

  const no = await oldRoute(s, 'POST', `/api/recs/${b.recId}/decision`, { decision: 'declined' })
  assert.deepEqual([no.status, no.json], [200, { rec: { id: b.recId, decision: 'declined' } }])
  assert.equal((await s.wrapped.state()).week.suggestions[1].decision, 'declined')
  const late = await oldRoute(s, 'POST', `/api/recs/${b.recId}/decision`, { decision: 'accepted' })
  assert.deepEqual([late.status, late.json.error.code], [409, 'SUGGESTION_DECLINED'])
  assert.equal(s.writes.tasks.length + s.writes.notes.length, 1)

  // A deferral has nowhere to come back to, and a rec Wrapped did not make is gone.
  const third = c || b
  assert.equal((await oldRoute(s, 'POST', `/api/recs/${third.recId}/decision`, { decision: 'deferred', deferDays: 7 })).status, 400)
  const other = await oldRoute(s, 'POST', '/api/recs/some-old-rec/decision', { decision: 'accepted' })
  assert.deepEqual([other.status, other.json.error.code], [410, 'GONE'])
  assert.equal(s.writes.tasks.length + s.writes.notes.length, 1)
})

test('a skill change the agent suggests becomes a note to the fixed path; nothing edits or proposes a skill', async (t) => {
  const reply = JSON.stringify({ suggestions: [
    { title: 'Tighten the review skill', body: 'It asks twice.', evidence: '12 reviews', effect: 'skill', skill: 'change-totem' },
    { title: 'Write down the prompt that worked', body: 'Reuse it.', evidence: '40 messages', effect: 'note' },
  ] })
  const s = setup(t, { curatorReply: reply })
  await s.wrapped.sundayRun()
  assert.equal(s.cur.runs.length, 1)
  assert.equal(s.cur.runs[0].web, false, 'the suggestion run has no tools')
  assert.doesNotMatch(s.cur.runs[0].prompt, /"skill"/, 'the prompt offers no skill effect')
  const { week } = await s.wrapped.state()
  assert.deepEqual(week.suggestions.slice(0, 2).map((x) => [x.title, x.effect]), [['Tighten the review skill', 'note'], ['Write down the prompt that worked', 'note']])
  for (const sug of week.suggestions) {
    await s.wrapped.apply(sug.id)
  }
  assert.ok(s.writes.notes.length >= 2)
  assert.deepEqual([...new Set(s.writes.notes.map((x) => x.path))], [WRAPPED_NOTE])
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM wrap_suggestions WHERE effect NOT IN ('task', 'note')").get().n, 0)
})

test('two taps at once wait on one run; a failed write leaves it retryable; a claim a restart cut off is taken again', async (t) => {
  let release
  const gate = new Promise((r) => { release = r })
  const made: string[] = []
  let fail = true
  const s = setup(t, { createTask: async (input) => { await gate; if (fail) { fail = false; throw new Error('disk full') } made.push(input.title); return `t${made.length}` } })
  await s.wrapped.sundayRun()
  const task = (await s.wrapped.state()).week.suggestions.find((x) => x.effect === 'task')
  const a = s.wrapped.apply(task.id)
  const b = s.wrapped.apply(task.id)
  release()
  // Both taps see the one failure; neither reports a write that did not happen.
  await assert.rejects(a, { code: 'APPLY_FAILED', status: 502 })
  await assert.rejects(b, { code: 'APPLY_FAILED' })
  assert.equal((await s.wrapped.state()).week.suggestions.find((x) => x.id === task.id).applied, false)
  assert.equal((await s.wrapped.apply(task.id)).result, 'task:t1')
  assert.equal(made.length, 1)
  // A claim left behind by a restart mid-write reads as not applied, and is taken again.
  const note = (await s.wrapped.state()).week.suggestions.find((x) => x.effect === 'note')
  s.db.prepare("UPDATE wrap_suggestions SET applied_at = 1, result = 'applying' WHERE id = ?").run(note.id)
  assert.equal((await s.wrapped.state()).week.suggestions.find((x) => x.id === note.id).applied, false)
  assert.equal((await s.wrapped.apply(note.id)).result, `note:${WRAPPED_NOTE}`)
  assert.equal(s.writes.notes.length, 1)
})

test('a week without prompting still gets two suggestions, and one made or turned down in the last 30 days is not made again', async (t) => {
  const sources = { dev: () => dev({ mergedPrs: 3, repos: [{ name: 'totem', count: 3 }] }), life: () => life({ tasksDone: 5 }), ai: () => ai({ runs: 5, days: 3 }) }
  const s = setup(t, { sources })
  await s.wrapped.sundayRun()
  const first = (await s.wrapped.state()).week.suggestions
  assert.ok(first.length >= 2, JSON.stringify(first.map((x) => x.title)))

  const week2 = async (days: number, declineAfter = 0) => {
    const x = setup(t, { sources })
    await x.wrapped.sundayRun()
    const made = (await x.wrapped.state()).week.suggestions
    x.setNow(x.clock() + declineAfter * 86_400_000)
    if (declineAfter) x.wrapped.decline(made[0].id, OWNER)
    x.setNow(x.clock() + days * 86_400_000)
    await x.wrapped.sundayRun()
    return { made, next: (await x.wrapped.state()).week.suggestions }
  }
  // Next week: none of last week's come back, whatever he did with them.
  const soon = await week2(7)
  assert.ok(soon.next.length >= 1)
  assert.deepEqual(soon.next.filter((x) => soon.made.some((y) => y.title === x.title)), [])
  // Five weeks on they may, but not the one he turned down three weeks ago.
  const later = await week2(21, 14)
  assert.equal(later.next.some((x) => x.title === later.made[0].title), false)
  assert.equal(later.next.some((x) => x.title === later.made[1].title), true)
})

test('the best card and the taste count follow where his rating ended up', async (t) => {
  const s = setup(t, { sources: { dev: () => dev({ mergedPrs: 3 }), life: () => life({ tasksDone: 5 }), ai: () => ai({ runs: 5, days: 3 }) } })
  const cards = (await s.service.openEdition()).editions[0].cards.filter((c) => c.title)
  const [flipped, toggled, kept] = cards
  // Liked, then turned down: a thumbs down, never the best card.
  s.service.signal(flipped.id, 'like')
  s.service.signal(flipped.id, 'dislike')
  // Liked and unliked five times: one card, not liked.
  for (let i = 0; i < 5; i += 1) { s.service.signal(toggled.id, 'like'); s.service.signal(toggled.id, 'unlike') }
  s.service.signal(kept.id, 'dwell', 120)
  s.setNow(s.clock() + 2 * 86_400_000) // Sunday: this week is the wrap's
  const range = { ...(await import('./week.ts')).wrapWeek(s.clock(), 'America/New_York') }
  const stats = s.wrapped.tasteStats(range)
  assert.equal(stats.likes, 0)
  assert.equal(stats.dislikes, 1)
  assert.equal(stats.ratings, 1)
  assert.equal(PARTS.taste.qualifies(stats), false, 'toggling is not five ratings')
  await s.wrapped.sundayRun()
  const best = (await s.wrapped.state()).week.slides.find((x) => x.part === 'best')
  assert.equal(best.card.title, kept.title)
  assert.equal(best.big, '2 min')
  assert.notEqual(best.line, best.card.title, 'the title is not said twice')
  assert.notEqual(best.card.source, 'hn')
})

test('last week\'s like stays last week\'s: a look this week neither counts it nor crowns it', async (t) => {
  const s = setup(t, { sources: { dev: () => dev({ mergedPrs: 3 }), life: () => life({ tasksDone: 5 }), ai: () => ai({ runs: 5, days: 3 }) } })
  const [kept, unliked, flipped] = (await s.service.openEdition()).editions[0].cards.filter((c) => c.title)
  for (const c of [kept, unliked, flipped]) s.service.signal(c.id, 'like')
  // The harness's Friday, December 11, is in the week of the 7th; the next starts on the 14th.
  const { rangeOf } = await import('./week.ts')
  const week1 = rangeOf('2026-12-07', '2026-12-13', 'America/New_York')
  const week2 = rangeOf('2026-12-14', '2026-12-20', 'America/New_York')
  assert.ok(s.clock() >= week1.startMs && s.clock() < week1.endMs)
  s.setNow(week2.startMs + 3_600_000) // the Sunday edition still open past midnight
  s.service.signal(kept.id, 'dwell', 2)
  s.service.signal(unliked.id, 'unlike')
  s.service.signal(flipped.id, 'dislike')
  const stats = s.wrapped.tasteStats(week2)
  // Only the thumbs down was given this week; the replay still starts from last week's likes.
  assert.deepEqual([stats.likes, stats.dislikes, stats.ratings], [0, 1, 1])
  assert.equal(s.wrapped.bestCard(week2), null)
  assert.equal(s.wrapped.tasteStats(week1).likes, 3)
})

test('on demand: a part with enough returns slides, too little returns the one line, and neither writes or spends', async (t) => {
  const s = setup(t)
  await s.service.openEdition()
  const before = s.service.refreshState()
  const editions = s.db.prepare('SELECT COUNT(*) AS n FROM editions').get().n
  const devWrap = await s.wrapped.ask('dev')
  assert.ok('wrap' in devWrap)
  assert.equal(devWrap.wrap.id, null)
  assert.deepEqual(devWrap.wrap.parts, ['dev'])
  assert.deepEqual(devWrap.wrap.suggestions, [])
  const fit = await s.wrapped.ask('fitness')
  assert.ok('refused' in fit)
  assert.equal(fit.refused, refusalLine('fitness'))
  const week = await s.wrapped.ask('week')
  assert.ok('wrap' in week)
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM wraps').get().n, 0)
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM editions').get().n, editions)
  assert.deepEqual(s.service.refreshState(), before)
  assert.deepEqual(s.writes, { tasks: [], notes: [] })
  await assert.rejects(s.wrapped.ask('krakatoa'), { code: 'INVALID_PART' })
})

test('the Feed off: no Sunday run, no asking', async (t) => {
  const s = setup(t, { enabled: false })
  assert.equal((await s.wrapped.sundayRun()).status, 'skipped')
  await assert.rejects(s.wrapped.ask('dev'), { code: 'FEED_OFF' })
  assert.equal(s.reads.dev, undefined)
  assert.equal((await s.wrapped.state()).week, null)
})

test('the suggestion prompt carries his numbers, never his words', () => {
  const text = suggestPrompt({ stats: { prompting: prompting({ messages: 12, openers: ['private fixture', 'can you'] }) as any }, parts: ['prompting'] })
  assert.match(text, /"messages":12/)
  assert.doesNotMatch(text, /private fixture|can you/i)
})

test('every thinnest week that wraps gets at least 3 suggestions from the numbers alone', () => {
  // Each way a part can just clear its minimum, with nothing to set off a sharper rule.
  const ways: Record<string, any[]> = {
    dev: [dev({ mergedPrs: 3, threads: null }), dev({ mergedPrs: null, threads: 5 }), dev({ mergedPrs: 0, threads: 6 })],
    prompting: [prompting({ messages: 10, chats: 1 })],
    life: [life({ habitDays: 4 }), life({ habitDays: 7, tasksDone: 0 }), life({ habitDays: null, tasksDone: 5 })],
    fitness: [fitness({ activities: 2 }), fitness({ activities: null, sleepNights: 4 })],
    ai: [ai({ runs: 5, days: 3 })],
    taste: [taste({ ratings: 5, likes: 5 }), taste({ ratings: 5, likes: 3, dislikes: 2 })],
  }
  const ids = Object.keys(ways)
  let weeks = 0
  for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) for (let c = b + 1; c < ids.length; c++) {
    for (const x of ways[ids[a]]) for (const y of ways[ids[b]]) for (const z of ways[ids[c]]) {
      const stats: any = { [ids[a]]: x, [ids[b]]: y, [ids[c]]: z }
      assert.equal(qualifying(stats).length, MIN_WEEK_PARTS, JSON.stringify(stats))
      const got = ruleSuggestions(stats)
      assert.ok(got.length >= 3, `${got.length} for ${ids[a]}, ${ids[b]}, ${ids[c]}: ${got.map((s) => s.title).join(' | ')}`)
      weeks++
    }
  }
  assert.ok(weeks > 50)
})

test('migration 6 keeps every suggestion an older feed.db holds, as it was, twice', () => {
  const dir = mkdtempSync(join(tmpdir(), 'feed-wrapped-'))
  try {
    const file = join(dir, 'feed.db')
    const old = openFeedDatabase({ file, migrations: MIGRATIONS.filter((m) => m.version < 6) } as any)
    old.prepare("INSERT INTO wraps (id, kind, week_key, data, created_at) VALUES ('w1', 'week', '2026-12-14', '{}', 1)").run()
    old.prepare("INSERT INTO wrap_suggestions (id, wrap_id, rec_id, effect, payload, applied_at, result) VALUES ('s1', 'w1', 'r1', 'task', '{}', 5, 'task:t1'), ('s2', 'w1', 'r2', 'note', '{}', NULL, NULL)").run()
    const rows = (db) => db.prepare('SELECT * FROM wrap_suggestions ORDER BY id').all().map((r) => ({ ...r }))
    const before = rows(old)
    old.close()
    for (let i = 0; i < 2; i += 1) {
      const db = openFeedDatabase({ file })
      assert.deepEqual(rows(db), before.map((r) => ({ ...r, declined_at: null })))
      db.close()
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
