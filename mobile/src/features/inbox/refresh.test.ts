import test from 'node:test'
import assert from 'node:assert/strict'
import { refreshInbox } from './refresh.ts'

const page = (items = []) => {
  const p = { items, failed: '', said: [] }
  const refresh = (read) => refreshInbox({
    read, newest: () => true, listed: () => p.items.length > 0, show: (x) => { p.items = x; p.failed = '' }, fail: (m) => { p.failed = m }, say: (m) => { p.said.push(m) },
  })
  return { p, refresh }
}
const fails = (message, status = 500) => async () => { throw Object.assign(new Error(message), { status }) }

test('every refresh that fails over a list is said, though the words are the same', async () => {
  const { p, refresh } = page([{ id: 'P1' }])
  await refresh(fails('Notes folder gone'))
  await refresh(fails('Notes folder gone'))
  assert.deepEqual(p, { items: [{ id: 'P1' }], failed: 'Notes folder gone', said: ['Notes folder gone', 'Notes folder gone'] })
  await refresh(async () => ({ items: [{ id: 'P2' }] }))
  assert.deepEqual([p.items, p.failed, p.said.length], [[{ id: 'P2' }], '', 2])
})

test('with no list the page says it and nothing else does; signed out says neither', async () => {
  const { p, refresh } = page()
  await refresh(fails(''))
  assert.deepEqual([p.failed, p.said], ['Totem didn’t answer.', []])
  const out = page([{ id: 'P1' }])
  await out.refresh(fails('unauthorized', 401))
  assert.deepEqual([out.p.failed, out.p.said], ['', []])
})
