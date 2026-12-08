import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accessOf, checkSpawn, safeJoin, parseClaudeAuth, parseCodexAuth, normalizeConfig, writeConfig, readConfig, ENV_ALLOWED } from './totem-runner.ts'

const clis = { claude: { path: '/usr/bin/claude', state: 'ready' }, codex: { path: '/usr/bin/codex', state: 'ready' } }

test('accessOf reads the access a CLI is started with', () => {
  assert.equal(accessOf('claude', ['-p', '--permission-mode', 'bypassPermissions']), 'full')
  assert.equal(accessOf('claude', ['-p', '--permission-mode', 'default']), 'supervised')
  assert.equal(accessOf('claude', ['-p', '--permission-mode', 'acceptEdits']), 'edits')
  assert.equal(accessOf('claude', ['-p', '--permission-mode', 'auto']), 'auto')
  assert.equal(accessOf('claude', ['-p']), null, 'left to the CLI settings: unknown')
  assert.equal(accessOf('claude', ['-p', '--permission-mode', 'default', '--dangerously-skip-permissions']), 'full')
  assert.equal(accessOf('claude', ['-p', '--permission-mode', 'default', '--settings', '{}']), null, 'a settings file can change the mode')
  assert.equal(accessOf('codex', ['exec', '--sandbox', 'read-only']), 'supervised')
  assert.equal(accessOf('codex', ['exec', '--sandbox', 'workspace-write']), 'edits', 'Totem\'s own mapping (codexSandbox)')
  // The `=` forms and `--config` are the same flags to the CLIs.
  assert.equal(accessOf('claude', ['--permission-mode', 'default', '--permission-mode=bypassPermissions']), 'full')
  assert.equal(accessOf('claude', ['--permission-mode', 'default', '--settings={}']), null)
  assert.equal(accessOf('codex', ['exec', '--sandbox', 'read-only', '--config', 'sandbox_mode="danger-full-access"']), 'full')
  assert.equal(accessOf('codex', ['exec', '--sandbox=read-only', '--config=approval_policy="never"']), null)
  assert.equal(accessOf('codex', ['exec', 'resume', 'x', '-c', 'sandbox_mode="danger-full-access"']), 'full')
  assert.equal(accessOf('codex', ['exec', '--sandbox', 'read-only', '--dangerously-bypass-approvals-and-sandbox']), 'full')
  assert.equal(accessOf('codex', ['exec', '--sandbox', 'read-only', '-c', 'approval_policy="never"']), null)
  assert.equal(accessOf('codex', ['exec', '--sandbox', 'read-only', '--profile', 'wide']), null)
})

test('checkSpawn starts only the agent CLIs, with Totem\'s variables, within the ceiling', () => {
  const ok = (req, maxAccess = 'full') => checkSpawn({ args: [], env: {}, ...req }, { clis, maxAccess })
  assert.equal(ok({ cli: 'claude', args: ['-p'] }), '')
  assert.match(ok({ cli: 'bash', args: ['-c', 'id'] }), /not an agent/)
  assert.match(checkSpawn({ cli: 'codex', args: [] }, { clis: { claude: clis.claude }, maxAccess: 'full' }), /not installed/)
  for (const k of ['LD_PRELOAD', 'NODE_OPTIONS', 'PATH', 'DYLD_INSERT_LIBRARIES', 'CODEX_HOME']) {
    assert.match(ok({ cli: 'claude', env: { [k]: 'x' } }), /not allowed/, k)
  }
  for (const k of ENV_ALLOWED) assert.equal(ok({ cli: 'claude', env: { [k]: 'x' } }), '', k)
  assert.match(ok({ cli: 'claude', args: ['a\0b'] }), /bad arguments/)
  assert.match(ok({ cli: 'claude', args: ['x'.repeat(130_000)] }), /too long/)
  // The ceiling.
  assert.match(ok({ cli: 'claude', args: ['--permission-mode', 'bypassPermissions'] }, 'auto'), /at most auto/)
  assert.equal(ok({ cli: 'claude', args: ['--permission-mode', 'auto'] }, 'auto'), '')
  assert.match(ok({ cli: 'claude', args: ['-p'] }, 'auto'), /did not say/)
  assert.equal(ok({ cli: 'codex', args: ['exec', '--sandbox', 'workspace-write'] }, 'edits'), '')
  assert.match(ok({ cli: 'codex', args: ['exec', '--sandbox', 'danger-full-access'] }, 'auto'), /at most auto/)
  assert.equal(ok({ cli: 'codex', args: ['exec', '--sandbox', 'read-only'] }, 'supervised'), '')
})

test('safeJoin keeps a server-sent path inside its folder', () => {
  const root = '/data/work/uploads'
  assert.equal(safeJoin(root, 'abc/file.pdf'), '/data/work/uploads/abc/file.pdf')
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', '', 'a/./b', 'a\0b']) assert.equal(safeJoin(root, bad), null, bad)
})

test('sign-in status parsing', () => {
  assert.deepEqual(parseClaudeAuth('{"loggedIn":false}'), { state: 'logged-out', detail: 'not signed in' })
  assert.equal(parseClaudeAuth('{"loggedIn":true,"email":"a@b.c","subscriptionType":"max"}').state, 'ready')
  assert.equal(parseClaudeAuth('nope'), null)
  assert.equal(parseCodexAuth('Logged in using ChatGPT', true).state, 'ready')
  assert.equal(parseCodexAuth('Not logged in', false).state, 'logged-out')
  assert.equal(parseCodexAuth('boom', false).state, 'error')
})

test('config: only access-proxy headers, and the file is private', () => {
  const c = normalizeConfig({ server: 'https://x/', headers: { Authorization: 'Bearer evil', 'CF-Access-Client-Id': 'id', 'CF-Access-Client-Secret': 's' }, maxAccess: 'root' })
  assert.deepEqual(Object.keys(c.headers).sort(), ['CF-Access-Client-Id', 'CF-Access-Client-Secret'])
  assert.equal(c.server, 'https://x')
  assert.equal(c.maxAccess, 'full')
  const dir = mkdtempSync(join(tmpdir(), 'runner-cfg-'))
  const path = join(dir, 'sub', 'config.json')
  writeConfig(path, { server: 'http://a', hostId: 'mac-1', token: 't'.repeat(40) })
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.equal(readConfig(path).hostId, 'mac-1')
  writeFileSync(path, 'not json')
  assert.equal(readConfig(path).token, '')
  assert.ok(readFileSync(path, 'utf8'))
})
