// Run with: node --test feed/curator-run.test.ts
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { CuratorUnavailable, FEED_WEB_ALLOWED_TOOLS, FEED_WEB_CLAUDE_ARGS, curatorRunOptions, pickCuratorProvider } from './curator-run.ts'

const drivers = { claude: 'claude', claude_work: 'claude', codex: 'codex', cursor: 'cursor', opencode: 'opencode', antigravity: 'antigravity' }
const driverOf = (id) => drivers[id]

test('the Curator runs on a Claude account only: the totem\'s own, else the first, else none', () => {
  const instances = [{ id: 'codex', driver: 'codex' }, { id: 'claude_work', driver: 'claude' }]
  assert.equal(pickCuratorProvider({ preferred: 'claude_work', instances, driverOf }), 'claude_work')
  assert.equal(pickCuratorProvider({ preferred: 'claude', instances: [...instances, { id: 'claude', driver: 'claude' }], driverOf }), 'claude', 'the totem\'s own Claude account first')
  for (const preferred of ['codex', 'cursor', 'opencode', 'antigravity', null]) {
    assert.equal(pickCuratorProvider({ preferred, instances, driverOf }), 'claude_work', `${preferred} is never used`)
  }
  assert.throws(() => pickCuratorProvider({ preferred: 'codex', instances: [{ id: 'codex', driver: 'codex' }, { id: 'cursor', driver: 'cursor' }], driverOf }), CuratorUnavailable)
})

test('a Claude account the owner switched off is never the Curator\'s, even as the totem\'s own (R2-F3)', () => {
  // `instances` is the enabled accounts; 'claude' is the totem's pick but switched off.
  assert.equal(pickCuratorProvider({ preferred: 'claude', instances: [{ id: 'codex', driver: 'codex' }, { id: 'claude_work', driver: 'claude' }], driverOf }), 'claude_work')
  assert.throws(() => pickCuratorProvider({ preferred: 'claude', instances: [{ id: 'codex', driver: 'codex' }], driverOf }), CuratorUnavailable)
})

test('picking and notes run with no tools; a prompt with web search and fetch only; both read-only, no fallback', () => {
  const pick = curatorRunOptions({ provider: 'claude', model: 'claude-sonnet-5-5', web: false })
  assert.deepEqual(pick, { provider: 'claude', model: 'claude-sonnet-5-5', readOnly: true, readTools: true, toolless: true, noFallback: true, timeoutMs: 180_000 })
  const web = curatorRunOptions({ provider: 'claude', web: true })
  assert.deepEqual(web, { provider: 'claude', readOnly: true, readTools: true, webTools: true, noFallback: true, timeoutMs: 300_000 })
  assert.deepEqual([...FEED_WEB_CLAUDE_ARGS], ['--tools', 'WebSearch,WebFetch', '--strict-mcp-config', '--no-session-persistence', '--settings', '{"disableAllHooks":true}'])
  assert.deepEqual([...FEED_WEB_ALLOWED_TOOLS], ['WebSearch', 'WebFetch'])
})

// The wiring lives in bridge.ts; losing one of these lines would hand the web's text
// to a model with tools (feed/curator-bridge.test.ts drives the web mode end to end).
test('the bridge keeps the Curator\'s wiring', () => {
  const src = readFileSync(new URL('../bridge.ts', import.meta.url), 'utf8')
  const fn = src.slice(src.indexOf('async function runFeedCurator('), src.indexOf('const feedDatabase = openFeedDatabase('))
  assert.ok(fn.length > 100 && fn.length < 4000, 'runFeedCurator found')
  assert.match(fn, /pickCuratorProvider\(/)
  assert.match(fn, /throw new CuratorUnavailable\(pre\.error\)/)
  assert.match(fn, /runAgent\(prompt, 'revise', curatorRunOptions\(/)
  // A toolless or web-only run never reaches a CLI that would ignore the switch.
  assert.match(src, /if \(\(options\.toolless \|\| options\.webTools\) && driver !== 'claude'\) throw/)
  assert.match(src, /if \(webTools && !toolless\) args\.push\(\.\.\.FEED_WEB_CLAUDE_ARGS\)\n\s+else if \(toolless\) args\.push\(\.\.\.TOOLLESS_CLAUDE_ARGS\)/)
  assert.match(src, /if \(toolless && readTools\) args\.push\('--no-session-persistence', '--settings', '\{"disableAllHooks":true\}'\)/)
  assert.match(src, /if \(!readTools\) args\.push\(\.\.\.splitLaunchArgs\(account\.config\.launchArgs\)\)/)
  assert.match(src, /webTools: !!options\.webTools/)
})
