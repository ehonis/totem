import assert from 'node:assert/strict'
import test from 'node:test'
import { recentChats } from './recents.ts'
import { DAY_MS, settleChange, settleFieldsOf, snoozeChange } from './settle.ts'

const now = 10 * DAY_MS
const chat = (id: string, at = now) => ({ id, kind: 'regular' as const, createdAt: at, updatedAt: at, messages: [], messageCount: 1 })

test('a settled draft leaves room for the next recent chat and returns on undo', () => {
  const original = chat('draft')
  const draft = { ...original, ...settleChange(now) }
  const others = [{ ...chat('recent'), ...settleChange(now) }, chat('active', now - 1000)]
  const options = { now, drafts: { draft: 'Saved words', active: 'Keep writing' }, limit: 2 }
  const rows = recentChats([draft, ...others], options)
  assert.deepEqual(rows.map(r => r.thread.id), ['active', 'recent'])

  const restored = { ...draft, ...settleFieldsOf(original) }
  assert.equal(recentChats([restored, ...others], options)[0].draft, 'Saved words')
})

test('snoozing a settled chat moves its draft off the Settled shelf until it wakes', () => {
  const wake = now + DAY_MS
  const thread = { ...chat('draft'), ...settleChange(now), ...snoozeChange(wake, now) }
  const drafts = { draft: '1 attachment' }
  assert.equal(recentChats([thread], { drafts, now }).length, 1)
  assert.equal(recentChats([thread], { drafts, now: wake }).length, 0)
})

test('drafts follow auto-settle settings and stay visible while running or waiting for input', () => {
  const threads = ['idle', 'running', 'waiting'].map(id => chat(id, now - 2 * DAY_MS))
  const options = {
    now, drafts: { idle: 'a', running: 'b', waiting: 'c' },
    live: (id: string) => id === 'running',
    needsYou: (t: { id: string }) => t.id === 'waiting',
  }
  const rows = recentChats(threads, { ...options, autoDays: 1 })
  assert.deepEqual(rows.map(r => r.thread.id), ['running', 'waiting'])
  assert.equal(recentChats(threads, { ...options, autoDays: 0 }).length, 3)
})
