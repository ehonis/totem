// Run with: node --test feed/wrapped/sources.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'

import { aiStats, devStats, fitnessStats, lifeStats, ownerMessages, promptingStats, t3Count, wrappedSources } from './sources.ts'
import { PARTS, qualifying } from './parts.ts'
import { rangeOf } from './week.ts'

const TZ = 'America/New_York'
const R = rangeOf('2026-11-30', '2026-12-06', TZ)
const at = (day: string, hh = 12) => Date.parse(`${day}T${String(hh).padStart(2, '0')}:00:00-05:00`)

test('dev: only pull requests merged inside the week count', () => {
  const s = devStats({
    pulls: [
      { repo: 'o/totem', title: 'Before', mergedAt: '2026-11-29T23:00:00-05:00' },
      { repo: 'o/totem', title: 'A', mergedAt: '2026-12-01T10:00:00-05:00' },
      { repo: 'o/bushido', title: 'B', mergedAt: '2026-12-01T15:00:00-05:00' },
      { repo: 'o/totem', title: 'C', mergedAt: '2026-12-06T23:30:00-05:00' },
      { repo: 'o/totem', title: 'After', mergedAt: '2026-12-07T00:30:00-05:00' },
    ],
    threads: [{ updatedAt: '2026-12-02T12:00:00Z' }, { updatedAt: '2026-11-01T12:00:00Z' }],
    runs: null,
  }, R, TZ)
  assert.equal(s.mergedPrs, 3)
  assert.deepEqual(s.repos, [{ name: 'totem', count: 2 }, { name: 'bushido', count: 1 }])
  assert.equal(s.threads, 1)
  assert.equal(s.runs, null)
  assert.equal(s.busiestDay, 'Tuesday')
})

test('prompting: his own words only, never wakes, approvals, compactions, voice or totems', () => {
  const chats = [
    { id: 'c1', kind: 'regular', messages: [
      { role: 'user', content: 'can you fix the build?', createdAt: at('2026-12-01', 9) },
      { role: 'assistant', content: 'Done.', createdAt: at('2026-12-01', 9) },
      { role: 'user', content: 'can you add a test', createdAt: at('2026-12-02', 9), attachments: [{ id: 'u1' }] },
      { role: 'user', content: 'Woke: ticket replied', createdAt: at('2026-12-02', 10), wake: { kind: 'tool' } },
      { role: 'user', content: '/compact', createdAt: at('2026-12-02', 11), command: 'compact' },
      { role: 'user', content: 'Accepted', createdAt: at('2026-12-02', 12), inbox: { id: 'P1' } },
      { role: 'user', content: 'old', createdAt: at('2026-11-20', 9) },
    ] },
    { id: 'voice-1', kind: 'voice', messages: [{ role: 'user', content: 'lights off', createdAt: at('2026-12-03') }] },
    { id: 'totem-feed-curator', kind: 'regular', messages: [{ role: 'user', content: 'run', createdAt: at('2026-12-03') }] },
  ]
  const msgs = ownerMessages(chats, R)
  assert.deepEqual(msgs.map((m) => m.text), ['can you fix the build?', 'can you add a test'])
  const s = promptingStats(msgs, 4, TZ)
  assert.equal(s.messages, 2)
  assert.equal(s.chats, 1)
  assert.equal(s.withFiles, 1)
  assert.equal(s.questionShare, 1)
  assert.deepEqual(s.openers, ['can you'])
  assert.equal(s.busiestHour, 9)
  assert.equal(s.t3Threads, 4)
})

test('life: hand-logged habits only; Krakatoa, app and WHOOP fills and skips never count', () => {
  const s = lifeStats({
    habits: [
      { id: 'read', name: 'Read' },
      { id: 'food', name: 'Log food', linkedApp: 'krakatoa' },
      { id: 'sleep', name: 'Sleep' },
      { id: 'old', name: 'Old', archived: true },
    ],
    entries: {
      '2026-12-01': { read: { count: 1 }, food: { count: 1 }, sleep: { count: 1, source: 'whoop' } },
      '2026-12-02': { food: { count: 1 }, read: { count: 0, skipped: true } },
      '2026-12-03': { food: { count: 1 }, old: { count: 1 } },
      '2026-12-04': { read: { count: 1 } },
      '2026-11-29': { read: { count: 1 } },
    },
    tasks: [
      { completedAt: '2026-12-02T15:00:00Z', outcome: 'completed' },
      { completedAt: '2026-12-02T15:00:00Z', outcome: 'not_doing' },
      { completedAt: '2026-11-02T15:00:00Z', outcome: 'completed' },
    ],
  }, R)
  assert.equal(s.habitDays, 2)
  assert.equal(s.habitEntries, 2)
  assert.deepEqual(s.bestHabit, { name: 'Read', days: 2 })
  assert.equal(s.tasksDone, 1)
})

test('fitness: the week’s activities and nights; neither readable is no part', () => {
  const s = fitnessStats({
    activities: [{ name: 'Ride', date: '2026-12-01', distanceKm: 30.04, movingMin: 70 }, { name: 'Run', date: '2026-12-03', distanceKm: 8, movingMin: 40 }, { name: 'Old', date: '2026-11-20', distanceKm: 99 }],
    nights: [{ date: '2026-12-01', totalMin: 420 }, { date: '2026-12-01', totalMin: 30 }, { date: '2026-12-02', totalMin: 480 }],
  }, R)
  assert.equal(s.activities, 2)
  assert.equal(s.distanceKm, 38)
  assert.equal(s.movingMinutes, 110)
  assert.deepEqual(s.longest, { name: 'Ride', km: 30 })
  assert.equal(s.sleepNights, 2)
  assert.equal(s.avgSleepHours, 7.5)
  assert.equal(fitnessStats({ activities: null, nights: null }, R), null)
  assert.equal(fitnessStats({ activities: [], nights: null }, R).sleepNights, null)
})

test('ai: agent runs in the week from the usage log; reads that called no agent do not count', () => {
  const lines = [
    { ts: at('2026-11-29'), channel: 'web', provider: 'claude' },
    { ts: at('2026-12-01'), channel: 'web', provider: 'claude' },
    { ts: at('2026-12-01'), channel: 'mcp', agentless: true },
    { ts: at('2026-12-02'), channel: 'job', provider: 'codex' },
    { ts: at('2026-12-07', 9), channel: 'web', provider: 'claude' },
  ].map((e) => JSON.stringify(e)).join('\n') + '\nnot json\n'
  const s = aiStats(lines, R, TZ)
  assert.equal(s.runs, 2)
  assert.equal(s.days, 2)
  assert.deepEqual(s.byProvider.map((p) => p.name).sort(), ['claude', 'codex'])
})

test('a reader that throws makes its part unreadable, never zeros', async () => {
  const src = wrappedSources({
    pulls: async () => { throw new Error('gh signed out') },
    habits: async () => { throw new Error('bad file') },
    activities: async () => { throw new Error('Bushido down') },
    nights: async () => { throw new Error('Bushido down') },
  }, TZ)
  assert.equal(await src.dev(R), null)
  assert.equal(await src.life(R), null)
  assert.equal(await src.fitness(R), null)
  assert.equal(await src.prompting(R), null)
  assert.equal(await src.ai(R), null)
})

test('one source down beside one that read: the part still shows, the unread numbers are left out', async () => {
  const fiveThreads = Array.from({ length: 5 }, (_, i) => ({ updatedAt: `2026-12-0${i + 1}T12:00:00Z` }))
  const src = wrappedSources({
    pulls: async () => { throw new Error('gh signed out') },
    t3Threads: async () => ({ threads: fiveThreads }),
    habits: async () => { throw new Error('bad file') },
    doneTasks: async () => Array.from({ length: 5 }, () => ({ completedAt: '2026-12-02T15:00:00Z', outcome: 'completed' })),
    activities: async () => { throw new Error('Bushido down') },
    nights: async () => ['01', '02', '03', '04'].map((d) => ({ date: `2026-12-${d}`, totalMin: 420 })),
  }, TZ)
  const dev = await src.dev(R)
  assert.equal(dev.mergedPrs, null, 'GitHub unread is not 0 merged')
  assert.equal(dev.threads, 5)
  const life = await src.life(R)
  assert.equal(life.habitDays, null, 'habits unread are not 0 days')
  assert.equal(life.tasksDone, 5)
  const fitness = await src.fitness(R)
  assert.equal(fitness.activities, null, 'Strava unread is not 0 activities')
  assert.equal(fitness.sleepNights, 4)
  assert.deepEqual(qualifying({ dev, life, fitness }), ['dev', 'life', 'fitness'])
  const devSlide = PARTS.dev.slides(dev)[0]
  assert.equal(devSlide.big, '5')
  assert.equal(devSlide.facts.some((f) => f.label === 'Merged'), false)
  assert.doesNotMatch(JSON.stringify(PARTS.fitness.slides(fitness)), /\b0 (activities|km)/)
})

test('T3 Code out of reach is no count, never 0; a capped or partial list is a floor', async () => {
  const src = wrappedSources({ pulls: async () => [], t3Threads: async () => { throw new Error('T3 Code unreachable') } }, TZ)
  assert.equal((await src.dev(R)).threads, null)
  const recent = Array.from({ length: 40 }, () => ({ updatedAt: '2026-12-03T12:00:00Z' }))
  assert.deepEqual(t3Count({ threads: recent, capped: true }, R), { count: 40, atLeast: true })
  assert.deepEqual(t3Count({ threads: [...recent.slice(1), { updatedAt: '2026-11-01T00:00:00Z' }], capped: true }, R), { count: 39, atLeast: false })
  assert.deepEqual(t3Count({ threads: recent.slice(0, 3), partial: true }, R), { count: 3, atLeast: true })
  const dev = devStats({ pulls: [], threads: { threads: recent, capped: true }, runs: null }, R, TZ)
  assert.equal(PARTS.dev.slides(dev)[0].big, '40+')
})

test('one machine cut at 30 inside the week is a floor, though another reaches back further', () => {
  // The bridge hands over the cut's time: one machine's 30 newest all fall in the week,
  // and a second machine's older thread does not make the first one's count whole.
  const busy = Array.from({ length: 30 }, () => ({ updatedAt: '2026-12-04T12:00:00Z' }))
  const list = { threads: [...busy, { updatedAt: '2026-11-01T00:00:00Z' }], capped: true, cutoff: '2026-12-04T12:00:00Z' }
  assert.deepEqual(t3Count(list, R), { count: 30, atLeast: true })
  assert.equal(PARTS.dev.slides(devStats({ pulls: null, threads: list, runs: null }, R, TZ))[0].big, '30+')
  // A cut before the week leaves the week's count whole.
  assert.deepEqual(t3Count({ ...list, cutoff: '2026-11-20T00:00:00Z' }, R), { count: 30, atLeast: false })
})

test('life: habits an app (Bushido) or WHOOP fills never count as check-ins', () => {
  const days = ['01', '02', '03', '04']
  const entries = Object.fromEntries(days.map((d) => [`2026-12-${d}`, { ride: { count: 1 }, sleep: { count: 1 }, marked: { count: 1 } }]))
  const s = lifeStats({
    habits: [
      { id: 'ride', name: 'Ride', linkedApp: 'bushido' },
      { id: 'sleep', name: 'Sleep 7h', metric: { source: 'whoop-sleep' } },
      { id: 'marked', name: 'Wear the band', filledElsewhere: true },
    ],
    entries, tasks: [],
  }, R)
  assert.equal(s.habitDays, 0)
  assert.equal(PARTS.life.qualifies(s), false)
})

test('fitness: a week of workouts with no distance leads with minutes, never 0 km', () => {
  const s = fitnessStats({ activities: [{ name: 'Lift', date: '2026-12-01', distanceKm: 0, movingMin: 50 }, { name: 'Yoga', date: '2026-12-02', distanceKm: 0, movingMin: 30 }], nights: null }, R)
  const slide = PARTS.fitness.slides(s)[0]
  assert.equal(slide.big, '80')
  assert.equal(slide.unit, 'minutes moving')
})

test('a reader that hangs is unread on its own: the part keeps what its other readers read', { timeout: 3000 }, async () => {
  const hang = () => new Promise<any>(() => {})
  const five = Array.from({ length: 5 }, () => ({ updatedAt: '2026-12-02T12:00:00Z' }))
  const src = wrappedSources({ pulls: hang, t3Threads: async () => five, devRuns: hang, habits: hang, doneTasks: async () => [] }, TZ, { readerTimeoutMs: 30 })
  const dev = await src.dev(R)
  assert.equal(dev.mergedPrs, null)
  assert.equal(dev.threads, 5)
  assert.equal(dev.runs, null)
  assert.ok(PARTS.dev.qualifies(dev))
  const life = await src.life(R)
  assert.equal(life.habitDays, null)
  assert.equal(life.tasksDone, 0)
})
