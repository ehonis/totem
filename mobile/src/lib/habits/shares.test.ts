// Shared habits (web/src/habits/shares.ts, mirrored byte for byte here). Behaviour is
// tested on the app's copy, which node loads with its types stripped.
// Run with `node --test mobile/src/lib/habits/shares.test.ts` (also in the root test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { friendDone, friendMarks, friendNote, friendProgress, friendStreak, sharedWith, shareLink } from './shares.ts'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path) => readFileSync(join(repo, path), 'utf8')

test('the app’s copy is the web’s, byte for byte, and imports nothing', () => {
  const web = read('web/src/habits/shares.ts')
  assert.equal(read('mobile/src/lib/habits/shares.ts'), web, 'mobile/src/lib/habits/shares.ts has drifted from web/src/habits/shares.ts')
  assert.doesNotMatch(web, /^\s*import\b/m)
})

const alex = {
  id: 'p_1', name: 'Alex', url: '/share/alex-x', path: '/share/alex-x', habitIds: ['no-hangs', 'water'],
  createdAt: '', lastSeenAt: null, devices: 0,
  entries: { '2026-11-28': { 'no-hangs': 1, water: 2 }, '2026-11-27': { 'no-hangs': 1 }, '2026-11-25': { 'no-hangs': 1 } },
}
const shares = { today: '2026-11-28', people: [alex, { ...alex, id: 'p_2', name: 'Al', habitIds: ['read'] }] }
const daily = { id: 'no-hangs', cadence: 'daily', target: 1 }

test('who a habit is shared with', () => {
  assert.deepEqual(sharedWith(shares, 'no-hangs').map((p) => p.name), ['Alex'])
  assert.deepEqual(sharedWith(null, 'no-hangs'), [])
})

test('the link: the bridge’s absolute one, else this origin', () => {
  assert.equal(shareLink(alex, 'https://totem.example.com/'), 'https://totem.example.com/share/alex-x')
  assert.equal(shareLink({ ...alex, url: 'https://t.example/share/alex-x' }, 'http://localhost'), 'https://t.example/share/alex-x')
})

test('done, streaks and marks', () => {
  assert.equal(friendDone(alex, daily, '2026-11-28'), true)
  assert.equal(friendDone(alex, { id: 'water', cadence: 'daily', target: 3 }, '2026-11-28'), false, 'two of three is not done')
  assert.equal(friendDone(alex, { id: 'water', cadence: 'weekly', target: 3 }, '2026-11-28'), true, 'a weekly habit: marked')
  assert.equal(friendStreak(alex, daily, '2026-11-28'), 2)
  assert.equal(friendStreak(alex, daily, '2026-11-29'), 2, 'today still open counts back from yesterday')
  assert.deepEqual(friendMarks(shares, daily, '2026-11-26', '2026-11-28'), [{ id: 'p_1', name: 'Alex', done: false, streak: 2, note: '' }])
})

test('a friend\'s note for the day, and none from a bridge older than notes', () => {
  const noted = { ...alex, notes: { '2026-11-27': { 'no-hangs': 'Climbed instead' } } }
  assert.equal(friendNote(noted, 'no-hangs', '2026-11-27'), 'Climbed instead')
  assert.equal(friendNote(noted, 'water', '2026-11-27'), '')
  assert.equal(friendNote(alex, 'no-hangs', '2026-11-27'), '')
  assert.equal(friendMarks({ today: '2026-11-28', people: [noted] }, daily, '2026-11-27', '2026-11-28')[0].note, 'Climbed instead')
})

test('a friend’s progress: ten whole weeks ending in this one, streaks, notes newest first', () => {
  const withNotes = { ...alex, notes: { '2026-11-27': { 'no-hangs': 'Climbed instead' }, '2026-11-20': { 'no-hangs': 'Sore' }, '2026-11-28': { water: 'x' } } }
  const [p] = friendProgress({ today: '2026-11-28', people: [withNotes] }, daily, '2026-11-28')
  assert.equal(p.name, 'Alex')
  assert.equal(p.days.length, 70)
  assert.equal(p.days[0].date, '2026-09-21', 'starts on a Monday')
  assert.equal(p.days.at(-1).date, '2026-11-29', 'the week ends on Sunday')
  assert.ok(p.days.at(-1).future)
  assert.equal(p.streak, 2)
  assert.equal(p.best, 2)
  assert.equal(p.recent, 3)
  assert.deepEqual(p.notes, [{ date: '2026-11-27', note: 'Climbed instead' }, { date: '2026-11-20', note: 'Sore' }], 'only this habit’s notes')

  const [mon] = friendProgress({ today: '2026-11-30', people: [alex] }, daily, '2026-11-30')
  assert.equal(mon.days.findIndex((d) => d.date === '2026-11-30'), 63, 'a Monday opens the last week')
  assert.ok(mon.days.slice(64).every((d) => d.future && d.level === 0 && !d.note))
  assert.equal(mon.days[0].date, '2026-09-28')
  const [sun] = friendProgress({ today: '2026-11-29', people: [alex] }, daily, '2026-11-29')
  assert.equal(sun.days[0].date, '2026-09-21', 'a Sunday reaches furthest back: 69 days, inside the 70 the bridge sends')

  const [part] = friendProgress(shares, { id: 'water', cadence: 'daily', target: 3 }, '2026-11-28')
  assert.equal(part.days.find((d) => d.date === '2026-11-28').level, 2, 'two of three is partway')
  const [weekly] = friendProgress(shares, { id: 'no-hangs', cadence: 'weekly', target: 3 }, '2026-11-28')
  assert.equal(weekly.streak, 0)
  assert.equal(weekly.best, 0)
  assert.equal(weekly.days.find((d) => d.date === '2026-11-28').level, 4, 'any mark of a weekly habit is a full day')
  assert.deepEqual(friendProgress(null, daily, '2026-11-28'), [])
})
