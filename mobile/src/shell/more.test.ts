// The drawer's More (#541): every page is a tab, in the drawer itself, or in More.
import test from 'node:test'
import assert from 'node:assert/strict'
import { PLACED, moreOn, morePages } from './more.ts'
import { TAB_ROUTES } from './routes.ts'

const ALL = { home: true, money: true, cliproxy: true }
const ids = (pages) => pages.map((p) => p.id)

test('no page is left without a way in: the tab bar, the drawer or More', () => {
  const reachable = [...PLACED, ...ids(morePages(ALL))]
  assert.deepEqual([...reachable].sort(), Object.keys(TAB_ROUTES).sort())
  assert.equal(new Set(reachable).size, reachable.length, 'a page has one place, not two')
})

test('Brain is in More, and pages that are not set up are not', () => {
  assert.deepEqual(ids(morePages()), ['inbox', 'totems', 'fleet', 'analytics', 'brain'])
  assert.deepEqual(ids(morePages({ money: true })), ['inbox', 'totems', 'fleet', 'analytics', 'money', 'brain'])
  assert.deepEqual(ids(morePages({ home: true, cliproxy: true })), ['inbox', 'totems', 'fleet', 'home', 'analytics', 'cliproxy', 'brain'])
})

test('More is marked for its own pages and what is under them, and for nothing else', () => {
  assert.equal(moreOn('/brain')?.label, 'Brain')
  assert.equal(moreOn('/fleet/box')?.label, 'Fleet')
  // A page that was set up and is open stays marked whatever the bridge says now.
  assert.equal(moreOn('/money')?.label, 'Money')
  for (const path of ['/', '/chat', '/productivity/todos', '/feed', '/search', '/settings', '/homework']) assert.equal(moreOn(path), null, path)
})
