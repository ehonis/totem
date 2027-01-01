// Where a notification's link lands (destination.ts), and for Productivity the
// page that destination opens (#177: one page per tool). Run with
// `node --test mobile/src/features/notifications/*.test.ts`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { notificationDestination as dest } from './destination.ts'
import { productivityPath, resolveNav } from '../../shell/routes.ts'

const BRIDGE = 'http://100.64.0.1:8787'
// openUrl.ts sends { kind: 'productivity', app } through navigateTo({ tab: 'productivity', app }).
const pageOf = (url, origins = [BRIDGE]) => {
  const d = dest(url, origins)
  assert.equal(d.kind, 'productivity', `${url} → ${JSON.stringify(d)}`)
  return productivityPath(d.app)
}

test('every tool’s web path opens that tool’s page', () => {
  for (const app of ['todos', 'calendar', 'habits', 'lists']) {
    assert.equal(pageOf(`/productivity/${app}`), `/productivity/${app}`)
    // A bare web tab id (router.ts toRoute: a tool id is its own first segment).
    assert.equal(pageOf(`/${app}`), `/productivity/${app}`)
    // Old /?tab= links.
    assert.equal(pageOf(`/?tab=${app}`), `/productivity/${app}`)
    assert.equal(pageOf(`/?tab=productivity&app=${app}`), `/productivity/${app}`)
    // The same path on the bridge's own origin.
    assert.equal(pageOf(`${BRIDGE}/productivity/${app}`), `/productivity/${app}`)
  }
})

test('the app’s old pager link (/productivity?app=) still opens the tool', () => {
  assert.equal(pageOf('/productivity?app=todos'), '/productivity/todos')
  assert.equal(pageOf('/productivity?app=lists#x'), '/productivity/lists')
  // The path wins over a query that disagrees with it.
  assert.equal(pageOf('/productivity/habits?app=todos'), '/productivity/habits')
})

test('a notification for a tool that has gone opens the hub, never the browser or a blank page', () => {
  for (const app of ['goals', 'recs', 'journal']) {
    for (const url of [`/productivity/${app}`, `/productivity/${app}#x1`, `/${app}`, `/${app}#x1`, `/?tab=${app}`, `/?tab=productivity&app=${app}`, `/productivity?app=${app}`, `${BRIDGE}/${app}`]) {
      assert.equal(pageOf(url), '/productivity', url)
    }
  }
})

test('Productivity with no tool, or one the app doesn’t have, opens the hub', () => {
  assert.equal(pageOf('/productivity'), '/productivity')
  assert.equal(pageOf('/productivity/'), '/productivity')
  assert.equal(pageOf('/productivity/brain'), '/productivity')
  assert.equal(pageOf('/productivity?app=brain'), '/productivity')
})

test('links that are not Productivity are unchanged', () => {
  assert.deepEqual(dest('/inbox#P12'), { kind: 'inbox', focus: 'P12' })
  assert.deepEqual(dest('/chat?thread=t1'), { kind: 'chat', thread: 't1', project: null })
  assert.deepEqual(dest('/settings/providers#usage'), { kind: 'settings', pane: 'providers', row: 'usage' })
  assert.deepEqual(dest('/'), { kind: 'landing' })
  assert.deepEqual(dest('/fleet#mini'), { kind: 'device', id: 'mini' })
  assert.deepEqual(dest('/home'), { kind: 'tab', tab: 'home' })
  assert.deepEqual(dest('/home/automations#totem_x'), { kind: 'tab', tab: 'home' })
  // The home.alarm push opens that alarm, ringing; a hash that is no alarm id opens the list.
  assert.deepEqual(dest('/home/alarms#wake_0630_k3f9'), { kind: 'alarms', focus: 'wake_0630_k3f9' })
  assert.deepEqual(dest('/home/alarms'), { kind: 'alarms', focus: null })
  assert.deepEqual(dest('/home/alarms#edit-x/../y'), { kind: 'alarms', focus: null })
  assert.deepEqual(dest('/cliproxy'), { kind: 'tab', tab: 'cliproxy' })
  assert.deepEqual(dest('/money'), { kind: 'tab', tab: 'money' })
  assert.deepEqual(resolveNav('money'), { pathname: '/money' })
  // The Feed is a page in the app (a feed push or a shared link opens it, not the browser).
  assert.deepEqual(dest('/feed'), { kind: 'tab', tab: 'feed' })
  assert.deepEqual(dest(`${BRIDGE}/feed`, [BRIDGE]), { kind: 'tab', tab: 'feed' })
  assert.deepEqual(dest('/dev'), { kind: 'web', path: '/dev' })
  assert.deepEqual(dest('https://github.com/x'), { kind: 'external', url: 'https://github.com/x' })
  // A query on another tab never turns into a tool.
  assert.deepEqual(dest('/search?app=todos'), { kind: 'tab', tab: 'search' })
})

// openUrl.ts sends { kind: 'settings' } through navigateTo({ tab: 'settings', sub: pane, hash: row }).
const settingsOf = (url) => {
  const d = dest(url, [BRIDGE])
  assert.equal(d.kind, 'settings', `${url} → ${JSON.stringify(d)}`)
  return resolveNav({ tab: 'settings', sub: d.pane, hash: d.row })
}

test('settings links land on the pane that has the setting now', () => {
  assert.deepEqual(settingsOf('/settings/providers#usage'), { pathname: '/settings', params: { sub: 'usage' } })
  assert.deepEqual(settingsOf('/settings/security#approval-code'), { pathname: '/settings', params: { sub: 'security', row: 'approval-code' } })
  assert.deepEqual(settingsOf('/settings/ai'), { pathname: '/settings', params: { sub: 'providers' } })
  assert.deepEqual(settingsOf('/settings/integrations'), { pathname: '/settings', params: { sub: 'general', row: 'public-url' } })
  assert.deepEqual(settingsOf('/settings/jobs'), { pathname: '/totems' })
  assert.deepEqual(settingsOf(`${BRIDGE}/settings/connections`), { pathname: '/settings', params: { sub: 'connections' } })
  // The old Logs tab and Studio's sections.
  assert.deepEqual(settingsOf('/logs'), { pathname: '/settings', params: { sub: 'logs' } })
  assert.deepEqual(settingsOf('/?tab=studio&stab=skills'), { pathname: '/settings', params: { sub: 'skills' } })
})

test('Analytics links open the page and the dates they name, and CLIProxy’s live page stays its own', () => {
  const open = (url: string) => { const d = dest(url) as any; return d.kind === 'tab' ? resolveNav(d.tab) : resolveNav({ tab: d.kind, sub: d.sub, hash: d.hash, dates: d.dates }) }
  for (const section of ['overview', 'work', 'activity', 'dev', 'agents', 'ai', 't3-code', 'tools', 'cliproxy', 'sleep', 'habits', 'spending', 'machines']) {
    assert.deepEqual(open('/analytics/' + section), { pathname: '/analytics', params: { section } })
  }
  assert.deepEqual(open('/analytics'), { pathname: '/analytics', params: { section: 'overview' } })
  assert.deepEqual(open('/analytics/sleep?range=week&on=2026-05-06&compare=off&other=1'),
    { pathname: '/analytics', params: { section: 'sleep', range: 'week', on: '2026-05-06', compare: 'off' } })
  assert.deepEqual(open('/analytics/cliproxy#live'), { pathname: '/cliproxy' })
  assert.deepEqual(open('/cliproxy'), { pathname: '/cliproxy' })
})

test('a Brain link opens the app’s Brain page, and its note over it, not the browser', () => {
  assert.deepEqual(dest('/brain'), { kind: 'brain', note: null })
  assert.deepEqual(dest('/?tab=brain'), { kind: 'brain', note: null })
  assert.deepEqual(dest('/brain#home/plants.md'), { kind: 'brain', note: 'home/plants.md' })
  assert.deepEqual(dest(`${BRIDGE}/brain#home%2Fplants.md`, [BRIDGE]), { kind: 'brain', note: 'home/plants.md' })
  // Not a note: the page alone.
  assert.deepEqual(dest('/brain#recent'), { kind: 'brain', note: null })
  // Pages the app still lacks open on the web.
  assert.equal(dest('/dev').kind, 'web')
})
