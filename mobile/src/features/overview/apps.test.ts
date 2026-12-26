// The Overview's app row (#542) holds what the tab bar and the drawer have no button for.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { overviewApps } from './apps.ts'
import { PLACED, morePages } from '../../shell/more.ts'
import { PRODUCTIVITY_APPS, resolveNav } from '../../shell/routes.ts'

const ALL = { home: true, money: true, cliproxy: true }
const ids = (list) => list.map((a) => a.id)

test('no page with a button of its own is in the row, and every other page and tool is', () => {
  const row = ids(overviewApps(ALL))
  for (const id of PLACED) assert.ok(!row.includes(id), `${id} already has a button`)
  for (const id of [...ids(morePages(ALL)), ...PRODUCTIVITY_APPS]) assert.ok(row.includes(id), `${id} is missing`)
  assert.equal(new Set(row).size, row.length)
})

test('Home, Money and CLIProxy wait until they are set up', () => {
  assert.deepEqual(ids(overviewApps()), ['totems', 'analytics', 'todos', 'calendar', 'habits', 'lists', 'inbox', 'fleet', 'brain', 'logs', 'skills'])
  assert.deepEqual(ids(overviewApps({ home: true, money: true })).slice(7, 10), ['fleet', 'home', 'money'])
})

test('each one opens a page of its own', () => {
  const paths = overviewApps(ALL).map((a) => JSON.stringify(resolveNav(a.to)))
  assert.equal(new Set(paths).size, paths.length)
  assert.ok(!paths.some((p) => p === JSON.stringify(resolveNav('overview'))))
})

test('the limits line is the web’s, byte for byte', () => {
  const read = (path) => readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8')
  assert.equal(read('mobile/src/lib/components/overview/limits.ts'), read('web/src/components/overview/limits.ts'))
})
