// Run with: node --test feed/deck/own.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'

import { habitLine, ownEntry, ownLines, pullLine, rideLine, sleepLine, taskLine, wordLine } from './own.ts'
import { TZ, at } from '../testing.ts'

const DAY = '2026-12-24'
const noon = (k: string) => at(k)
const thread = (texts: [string, number][]) => ({ id: 't', title: 'A private title', messages: texts.map(([text, when], i) => ({ id: `m${i}`, role: 'user', content: text, createdAt: when })) })

test('lines are counted from the seven full days before, and hold none of his words', async () => {
  const said = 'secret plan '.repeat(1500)
  const lines = await ownLines({
    chats: () => [thread([[said, noon('2026-12-20')], ['secret '.repeat(9000), noon('2026-12-10')], ['secret '.repeat(9000), noon('2026-12-24')]])] as any,
    doneTasks: () => Array.from({ length: 6 }, (_, i) => ({ title: `Private ${i}`, completedAt: new Date(noon('2026-12-19')).toISOString() })) as any,
  }, DAY, TZ)
  assert.equal(lines.length, 2)
  assert.equal(lines[0].text, 'You sent your agents 3,000 words in the last seven days. That is about 11 pages of a paperback.')
  assert.equal(lines[1].text, 'You finished 6 tasks in the last seven days.')
  assert.ok(!/secret|private/i.test(JSON.stringify(lines)))
})

test('a reader that fails or is missing makes no line, never one that says zero', async () => {
  const boom = async () => { throw new Error('unreachable') }
  assert.deepEqual(await ownLines({ chats: boom, habits: boom, doneTasks: boom, activities: boom, nights: boom, pulls: boom } as any, DAY, TZ), [])
  assert.deepEqual(await ownLines({}, DAY, TZ), [])
})

test('a small week says nothing, and the sums are right', () => {
  assert.equal(wordLine(500), null)
  assert.equal(taskLine(2), null)
  assert.equal(habitLine(3), null)
  assert.equal(rideLine(20, 3), null)
  assert.equal(rideLine(100, null), null)
  assert.equal(sleepLine(7, 2), null)
  assert.equal(pullLine(null, null), null)
  assert.equal(taskLine(21).text, 'You finished 21 tasks in the last seven days, 3 a day.')
  assert.equal(habitLine(7).text, 'You logged a habit on every one of the last seven days.')
  assert.equal(rideLine(126.6, 3).text, 'You covered 127 km in the last seven days. That is the length of 3 marathons.')
  assert.equal(rideLine(50, 3).text, 'You covered 50 km in the last seven days. That is more than a marathon.')
  assert.equal(sleepLine(8, 6).text, 'You slept about 48 hours over the last 6 nights WHOOP recorded. That is 2 whole days.')
  assert.equal(pullLine(40, 'Tuesday').text, 'You merged 40 pull requests in the last seven days, most of any day on Tuesday.')
})

test('a line links its own page and is good for one Feed day', () => {
  const e = ownEntry(taskLine(21), DAY)
  assert.equal(e.goodUntil, DAY)
  assert.equal(e.data.page, '/productivity/todos')
  assert.equal(e.type, 'you')
})
