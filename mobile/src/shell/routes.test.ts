// Where navigateTo() lands (#177): every Productivity tool is its own page, and
// every old way in (a tool id, { tab: 'productivity', app }, the landing-tab
// preference) reaches it. Run with `node --test mobile/src/shell/*.test.ts`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { PRODUCTIVITY_APPS, TOOL_LABELS, currentPath, productivityPath, resolveNav } from './routes.ts'

test('{ tab: productivity, app } opens the tool; no app or an unknown one opens the hub', () => {
  assert.deepEqual(resolveNav({ tab: 'productivity', app: 'calendar' }), { pathname: '/productivity/calendar' })
  assert.deepEqual(resolveNav({ tab: 'productivity', app: null }), { pathname: '/productivity' })
  assert.deepEqual(resolveNav({ tab: 'productivity' }), { pathname: '/productivity' })
  assert.deepEqual(resolveNav('productivity'), { pathname: '/productivity' })
  assert.deepEqual(resolveNav({ tab: 'productivity', app: 'brain' }), { pathname: '/productivity' })
})

test('every stored landing-tab value lands somewhere real', () => {
  // GeneralPane's choices, old and new: "productivity" was the pager, now the hub.
  const expected = {
    overview: '/', productivity: '/productivity', inbox: '/inbox', chat: '/chat', totems: '/totems',
    todos: '/productivity/todos', calendar: '/productivity/calendar', habits: '/productivity/habits',
    lists: '/productivity/lists',
    // Tools that have gone, still saved on a phone.
    goals: '/productivity', recs: '/productivity', journal: '/productivity',
  }
  for (const [value, path] of Object.entries(expected)) assert.equal(resolveNav(value).pathname, path, value)
  // Home's page: the Overview's app row, and a notification's /home link (destination.ts).
  assert.equal(resolveNav('home').pathname, '/home')
  // A value from a newer or older build that this one doesn't know falls back to Overview.
  assert.equal(resolveNav('code').pathname, '/')
  assert.equal(resolveNav('').pathname, '/')
  assert.equal(resolveNav('constructor').pathname, '/')
})

test('settings keeps its pane and row, and retired panes land where they went', () => {
  assert.deepEqual(resolveNav('settings'), { pathname: '/settings', params: {} })
  assert.deepEqual(resolveNav({ tab: 'settings', sub: 'chat' }), { pathname: '/settings', params: { sub: 'chat' } })
  assert.deepEqual(resolveNav({ tab: 'settings', sub: 'providers', hash: 'api-keys' }), { pathname: '/settings', params: { sub: 'providers', row: 'api-keys' } })
  // The bridge's quota notifications still name the bottom of Providers.
  assert.deepEqual(resolveNav({ tab: 'settings', sub: 'providers', hash: 'usage' }), { pathname: '/settings', params: { sub: 'usage' } })
  // Every job is a totem.
  assert.deepEqual(resolveNav({ tab: 'settings', sub: 'jobs' }), { pathname: '/totems' })
  assert.deepEqual(resolveNav({ tab: 'settings', sub: 'ai' }), { pathname: '/settings', params: { sub: 'providers' } })
  assert.deepEqual(resolveNav({ tab: 'settings', sub: 'integrations' }), { pathname: '/settings', params: { sub: 'general', row: 'public-url' } })
  assert.deepEqual(resolveNav('logs'), { pathname: '/settings', params: { sub: 'logs' } })
  // Keyboard shortcuts need a physical keyboard; the list is the nearest thing.
  assert.deepEqual(resolveNav({ tab: 'settings', sub: 'shortcuts' }), { pathname: '/settings', params: {} })
  assert.deepEqual(resolveNav({ tab: 'settings', sub: 'no-such-pane' }), { pathname: '/settings', params: {} })
})

test('productivityPath opens each tool, and the hub for anything else', () => {
  for (const app of PRODUCTIVITY_APPS) {
    assert.equal(productivityPath(app), `/productivity/${app}`)
    assert.ok(TOOL_LABELS[app], app)
  }
  assert.equal(TOOL_LABELS.todos, 'Tasks')
  assert.equal(productivityPath('nope'), '/productivity')
})

test('the CLIProxy page has its own drawer page, as on the web', () => {
  assert.deepEqual(resolveNav('cliproxy'), { pathname: '/cliproxy' })
  // The Feed's page: the Overview's app row while the Feed is on.
  assert.deepEqual(resolveNav('feed'), { pathname: '/feed' })
  assert.deepEqual(resolveNav({ tab: 'cliproxy' }), { pathname: '/cliproxy' })
})

test('a tool that has gone opens the hub, and is offered nowhere', () => {
  assert.deepEqual([...PRODUCTIVITY_APPS], ['todos', 'calendar', 'habits', 'lists'])
  for (const app of ['goals', 'recs', 'journal']) {
    assert.deepEqual(resolveNav(app), { pathname: '/productivity' }, app)
    assert.deepEqual(resolveNav({ tab: app }), { pathname: '/productivity' }, app)
    assert.deepEqual(resolveNav({ tab: 'productivity', app }), { pathname: '/productivity' }, app)
  }
})

test('a link iOS opens the app with: a page or sheet that has gone opens Productivity', () => {
  for (const path of [
    'totem://productivity/goals', 'totem:///productivity/journal', '/productivity/recs?x=1', 'productivity/goals#g1',
    'totem://goals', '/journal', 'totem://goal/new?period=this_week', '/goal/edit', 'totem://journal/j1', '/journal/settings',
  ]) assert.equal(currentPath(path), '/productivity', path)
  for (const path of [
    'totem://productivity/habits', '/productivity', 'totem://todo/new', '/', '', 'totem://', '/chat?thread=goals', '/inbox#journal', '/goalkeeper',
  ]) assert.equal(currentPath(path), path, path)
})

test('a link iOS opens the app with keeps the page of Analytics and the dates it names', () => {
  for (const [path, opens] of [
    ['totem://analytics', 'totem://analytics'],
    ['totem://analytics/sleep', '/analytics?section=sleep'],
    ['/analytics/spending?range=month&on=2026-05-31&compare=off', '/analytics?section=spending&range=month&on=2026-05-31&compare=off'],
    ['totem://analytics/cliproxy', '/analytics?section=cliproxy'],
    ['totem://analytics/cliproxy?range=week#live', '/cliproxy'],
  ]) assert.equal(currentPath(path), opens, path)
})

test('Brain has its own page, as a start page and from a search hit or a link', () => {
  assert.deepEqual(resolveNav('brain'), { pathname: '/brain' })
  assert.deepEqual(resolveNav({ tab: 'brain' }), { pathname: '/brain' })
})
