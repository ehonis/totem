// Run with: node --test scripts/service-definition.test.ts
//
// The checked edit that moves the service definition from bridge.mjs to bridge.ts
// (#419), against fixtures shaped like a real launchd plist and the systemd template.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import {
  planLaunchdMove, planSystemdMove, moveDefinitionFile, restoreDefinitionFile, parseLaunchctlPrint,
  parseSystemctlShow, loadedEntry, entryInCheckout, moveServiceForDeploy, defaultBackupDir, startedEntry,
  loadedDefinition,
} from './service-definition.ts'

const REPO = dirname(dirname(fileURLToPath(import.meta.url)))

// The shape launchd runs Totem with on a Mac (paths made up).
const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>EnvironmentVariables</key>
\t<dict>
\t\t<key>PATH</key>
\t\t<string>/opt/homebrew/opt/node@24/bin:/usr/bin:/bin</string>
\t</dict>
\t<key>KeepAlive</key>
\t<true/>
\t<key>Label</key>
\t<string>com.example.totem</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/opt/homebrew/opt/node@24/bin/node</string>
\t\t<string>--env-file=.env</string>
\t\t<string>bridge.mjs</string>
\t</array>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>StandardOutPath</key>
\t<string>/Users/owner/Library/Logs/bridge.mjs.log</string>
\t<key>WorkingDirectory</key>
\t<string>/Users/owner/apps/totem</string>
</dict>
</plist>
`

const UNIT = readFileSync(join(REPO, 'assistant-bridge.service'), 'utf8').replace('bridge.ts\n', 'bridge.mjs\n')

const tmp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'totem-service-def-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('a plist on bridge.mjs moves to bridge.ts, and only that argument changes', () => {
  const plan = planLaunchdMove(PLIST)
  assert.equal(plan.status, 'moved')
  if (plan.status !== 'moved') return
  assert.equal(plan.from, 'bridge.mjs')
  assert.equal(plan.text, PLIST.replace('<string>bridge.mjs</string>', '<string>bridge.ts</string>'))
  // The log path outside ProgramArguments is not an argument and is left alone.
  assert.match(plan.text, /bridge\.mjs\.log/)
  assert.equal(planLaunchdMove(plan.text).status, 'already')
})

test('an absolute bridge.mjs path keeps its directory', () => {
  const plan = planLaunchdMove(PLIST.replace('<string>bridge.mjs</string>', '<string>/srv/totem/bridge.mjs</string>'))
  assert.equal(plan.status === 'moved' && plan.to, '/srv/totem/bridge.ts')
})

test('a plist that does not look as expected is refused', () => {
  const cases = {
    'no ProgramArguments': PLIST.replace(/<key>ProgramArguments<\/key>[\s\S]*?<\/array>/, ''),
    'two entries': PLIST.replace('<string>--env-file=.env</string>', '<string>bridge.mjs</string>'),
    'both names': PLIST.replace('<string>--env-file=.env</string>', '<string>bridge.ts</string>'),
    'neither name': PLIST.replace('<string>bridge.mjs</string>', '<string>server.js</string>'),
    'a look-alike': PLIST.replace('<string>bridge.mjs</string>', '<string>mybridge.mjs</string>'),
    'a non-string element': PLIST.replace('<string>--env-file=.env</string>', '<integer>1</integer>'),
    'Program as well': PLIST.replace('<key>Label</key>', '<key>Program</key>\n\t<string>/bin/sh</string>\n\t<key>Label</key>'),
  }
  for (const [name, text] of Object.entries(cases)) assert.equal(planLaunchdMove(text).status, 'refused', name)
})

test('the systemd template on bridge.mjs moves to bridge.ts, nothing else changes', () => {
  const plan = planSystemdMove(UNIT)
  assert.equal(plan.status, 'moved')
  if (plan.status !== 'moved') return
  assert.equal(plan.text, UNIT.replace('--env-file=.env bridge.mjs\n', '--env-file=.env bridge.ts\n'))
  assert.equal(planSystemdMove(plan.text).status, 'already')
  // The template the repo ships is already on bridge.ts.
  assert.equal(planSystemdMove(readFileSync(join(REPO, 'assistant-bridge.service'), 'utf8')).status, 'already')
})

test('a unit that does not look as expected is refused', () => {
  const cases = {
    'two ExecStart lines': UNIT.replace('Restart=always', 'ExecStart=/bin/true\nRestart=always'),
    'no ExecStart': UNIT.replace(/^ExecStart=.*$/m, ''),
    'a continued line': UNIT.replace('--env-file=.env bridge.mjs', '--env-file=.env \\\n  bridge.mjs'),
    'a quoted argument': UNIT.replace('.env bridge.mjs', '.env "bridge.mjs"'),
    'neither name': UNIT.replace('.env bridge.mjs', '.env server.js'),
  }
  for (const [name, text] of Object.entries(cases)) assert.equal(planSystemdMove(text).status, 'refused', name)
})

test('moving a file backs it up outside its folder, keeps its mode, and a restore puts it back', async (t) => {
  const dir = tmp(t)
  const agents = join(dir, 'LaunchAgents')
  mkdirSync(agents)
  const file = join(agents, 'com.example.totem.plist')
  writeFileSync(file, PLIST)
  chmodSync(file, 0o640)
  const backupDir = join(dir, 'state', 'totem', 'service-backups')
  const moved = await moveDefinitionFile(file, 'launchd', { backupDir })
  assert.equal(moved.status, 'moved')
  if (moved.status !== 'moved') return
  assert.equal(dirname(moved.backup), backupDir)
  assert.equal(readFileSync(moved.backup, 'utf8'), PLIST)
  assert.match(readFileSync(file, 'utf8'), /<string>bridge\.ts<\/string>/)
  assert.equal(statSync(file).mode & 0o777, 0o640)
  // Nothing new is left in LaunchAgents, where launchd would load it.
  assert.deepEqual(readdirSync(agents), ['com.example.totem.plist'])
  // Run again: already moved, no second backup.
  assert.equal((await moveDefinitionFile(file, 'launchd', { backupDir })).status, 'already')
  assert.equal(readdirSync(backupDir).length, 1)
  await restoreDefinitionFile(file, moved.backup)
  assert.equal(readFileSync(file, 'utf8'), PLIST)
  assert.equal(statSync(file).mode & 0o777, 0o640)
})

test('a refused file is left exactly as it was, with no backup', async (t) => {
  const dir = tmp(t)
  const file = join(dir, 'assistant-bridge.service')
  const odd = UNIT.replace('Restart=always', 'ExecStart=/bin/true\nRestart=always')
  writeFileSync(file, odd)
  const backupDir = join(dir, 'backups')
  const res = await moveDefinitionFile(file, 'systemd', { backupDir })
  assert.equal(res.status, 'refused')
  assert.equal(readFileSync(file, 'utf8'), odd)
  assert.throws(() => readdirSync(backupDir))
  assert.equal((await moveDefinitionFile(join(dir, 'missing.service'), 'systemd', { backupDir })).status, 'refused')
})

test('a systemd drop-in that sets how it starts refuses the move', async (t) => {
  const dir = tmp(t)
  const file = join(dir, 'assistant-bridge.service')
  writeFileSync(file, UNIT)
  const dropIn = join(dir, 'override.conf')
  writeFileSync(dropIn, '[Service]\nExecStart=\nExecStart=/usr/bin/env node bridge.mjs\n')
  assert.equal((await moveDefinitionFile(file, 'systemd', { backupDir: join(dir, 'b'), dropIns: [dropIn] })).status, 'refused')
  assert.equal(readFileSync(file, 'utf8'), UNIT)
  writeFileSync(dropIn, '[Service]\nEnvironment=FOO=1\n')
  assert.equal((await moveDefinitionFile(file, 'systemd', { backupDir: join(dir, 'b'), dropIns: [dropIn] })).status, 'moved')
})

test('backups default to the XDG state folder, never LaunchAgents', () => {
  assert.equal(defaultBackupDir({ HOME: '/Users/owner' }), '/Users/owner/.local/state/totem/service-backups')
  assert.equal(defaultBackupDir({ HOME: '/h', XDG_STATE_HOME: '/s' }), '/s/totem/service-backups')
})

const LAUNCHCTL_PRINT = `gui/501/com.example.totem = {
\tactive count = 1
\tpath = /Users/owner/Library/LaunchAgents/com.example.totem.plist
\ttype = LaunchAgent
\tstate = running

\tprogram = /opt/homebrew/opt/node@24/bin/node
\targuments = {
\t\t/opt/homebrew/opt/node@24/bin/node
\t\t--env-file=.env
\t\tbridge.mjs
\t}

\tworking directory = /Users/owner/apps/totem

\tpid = 4242
}`

const SYSTEMCTL_SHOW = `ExecStart={ path=/usr/bin/env ; argv[]=/usr/bin/env node --env-file=.env bridge.mjs ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }
WorkingDirectory=/home/owner/projects/totem
FragmentPath=/home/owner/.config/systemd/user/assistant-bridge.service
DropInPaths=`

test('what is loaded is read from launchctl print and systemctl show', () => {
  const l = parseLaunchctlPrint(LAUNCHCTL_PRINT)
  assert.deepEqual(l, { args: ['/opt/homebrew/opt/node@24/bin/node', '--env-file=.env', 'bridge.mjs'], workingDirectory: '/Users/owner/apps/totem', file: '/Users/owner/Library/LaunchAgents/com.example.totem.plist', dropIns: [] })
  assert.equal(loadedEntry(l), 'bridge.mjs')
  const s = parseSystemctlShow(SYSTEMCTL_SHOW)
  assert.deepEqual(s, { args: ['/usr/bin/env', 'node', '--env-file=.env', 'bridge.mjs'], workingDirectory: '/home/owner/projects/totem', file: '/home/owner/.config/systemd/user/assistant-bridge.service', dropIns: [] })
  assert.equal(parseLaunchctlPrint('Could not find service'), null)
  assert.equal(parseSystemctlShow('ExecStart=\n'), null)
})

test('the entry counts only when it is in this checkout, through links', (t) => {
  const dir = tmp(t)
  const real = join(dir, 'apps', 'totem')
  mkdirSync(real, { recursive: true })
  symlinkSync(real, join(dir, 'link'))
  const def = { args: ['node', 'bridge.mjs'], workingDirectory: join(dir, 'link'), file: '', dropIns: [] }
  assert.equal(entryInCheckout(def, real), 'bridge.mjs')
  assert.equal(entryInCheckout({ ...def, args: ['node', join(real, 'bridge.ts')], workingDirectory: '/' }, real), 'bridge.ts')
  assert.equal(entryInCheckout({ ...def, workingDirectory: join(dir, 'elsewhere') }, real), null)
  assert.equal(entryInCheckout(null, real), null)
})

// The Deploy Totem job's step before it pulls (bridge.ts 'self-update').
function deployDeps(t, { kind = 'systemd', unit = UNIT, loaded = 'bridge.mjs', reloadFails = 0, isMain = true, unreadable = false } = {}) {
  const dir = tmp(t)
  const checkout = join(dir, 'totem')
  mkdirSync(checkout)
  writeFileSync(join(checkout, 'bridge.ts'), '')
  symlinkSync('bridge.ts', join(checkout, 'bridge.mjs'))
  const file = join(dir, 'assistant-bridge.service')
  writeFileSync(file, unit)
  const calls = []
  let fails = reloadFails
  const deps = {
    kind: kind as 'launchd' | 'systemd',
    checkout,
    loaded: async () => {
      if (unreadable) throw new Error('systemctl show failed')
      return isMain ? { args: ['/usr/bin/env', 'node', loaded], workingDirectory: checkout, file, dropIns: [] } : null
    },
    started: 'bridge.mjs',
    exists: (p) => { try { statSync(p); return true } catch { return false } },
    move: (f, dropIns) => moveDefinitionFile(f, 'systemd', { backupDir: join(dir, 'backups'), dropIns }),
    reload: async () => { calls.push('reload'); if (fails-- > 0) throw new Error('daemon-reload failed') },
    restore: async (f, b) => { calls.push('restore'); await restoreDefinitionFile(f, b) },
  }
  return { deps, file, calls, dir }
}

test('Deploy Totem moves a systemd unit on bridge.mjs and reloads it before pulling', async (t) => {
  const { deps, file, calls } = deployDeps(t)
  const res = await moveServiceForDeploy(deps)
  assert.equal(res.entry, 'bridge.ts')
  assert.match(res.note, /moved the service to bridge\.ts/)
  assert.match(readFileSync(file, 'utf8'), /--env-file=\.env bridge\.ts$/m)
  assert.deepEqual(calls, ['reload'])
})

test('Deploy Totem puts the unit back when systemd will not reload the moved one', async (t) => {
  const { deps, file, calls } = deployDeps(t, { reloadFails: 1 })
  const res = await moveServiceForDeploy(deps)
  assert.equal(res.entry, 'bridge.mjs')
  assert.match(res.note, /left the service on bridge\.mjs/)
  assert.equal(readFileSync(file, 'utf8'), UNIT)
  assert.deepEqual(calls, ['reload', 'restore', 'reload'])
})

test('Deploy Totem never edits a launchd plist, and does nothing when it is not the service', async (t) => {
  const mac = deployDeps(t, { kind: 'launchd' })
  assert.deepEqual(await moveServiceForDeploy(mac.deps), { entry: 'bridge.mjs', note: null })
  assert.equal(readFileSync(mac.file, 'utf8'), UNIT)
  assert.deepEqual(mac.calls, [])
  const other = deployDeps(t, { isMain: false })
  assert.deepEqual(await moveServiceForDeploy(other.deps), { entry: null, note: null })
  assert.deepEqual(other.calls, [])
})

test('Deploy Totem leaves a unit already on bridge.ts alone, and reloads one only moved on disk', async (t) => {
  const done = deployDeps(t, { unit: UNIT.replace('bridge.mjs\n', 'bridge.ts\n'), loaded: 'bridge.ts' })
  assert.deepEqual(await moveServiceForDeploy(done.deps), { entry: 'bridge.ts', note: null })
  assert.deepEqual(done.calls, [])
  const stale = deployDeps(t, { unit: UNIT.replace('bridge.mjs\n', 'bridge.ts\n'), loaded: 'bridge.mjs' })
  const res = await moveServiceForDeploy(stale.deps)
  assert.equal(res.entry, 'bridge.ts')
  assert.deepEqual(stale.calls, ['reload'])
})

test('Deploy Totem refuses nothing it cannot read, and reports a refused unit', async (t) => {
  const odd = UNIT.replace('Restart=always', 'ExecStart=/bin/true\nRestart=always')
  const { deps, file, calls } = deployDeps(t, { unit: odd })
  const res = await moveServiceForDeploy(deps)
  assert.equal(res.entry, 'bridge.mjs')
  assert.match(res.note, /left the service on bridge\.mjs: it has 2 ExecStart lines/)
  assert.equal(readFileSync(file, 'utf8'), odd)
  assert.deepEqual(calls, [])
})

test('the CLI moves a file and prints one line of JSON; loaded reads stdin', (t) => {
  const dir = tmp(t)
  const file = join(dir, 'com.example.totem.plist')
  writeFileSync(file, PLIST)
  const script = join(REPO, 'scripts', 'service-definition.ts')
  const out = JSON.parse(execFileSync(process.execPath, [script, 'move', '--kind', 'launchd', '--file', file, '--backup-dir', join(dir, 'b')], { encoding: 'utf8' }))
  assert.equal(out.status, 'moved')
  assert.equal(readFileSync(out.backup, 'utf8'), PLIST)
  const again = JSON.parse(execFileSync(process.execPath, [script, 'move', '--kind', 'launchd', '--file', file, '--backup-dir', join(dir, 'b')], { encoding: 'utf8' }))
  assert.equal(again.status, 'already')
  const loaded = execFileSync(process.execPath, [script, 'loaded', '--kind', 'launchd', '--checkout', '/Users/owner/apps/totem'], { input: LAUNCHCTL_PRINT, encoding: 'utf8' })
  assert.deepEqual(JSON.parse(loaded), { entry: 'bridge.mjs', file: '/Users/owner/Library/LaunchAgents/com.example.totem.plist', dropIns: '' })
  const none = execFileSync(process.execPath, [script, 'loaded', '--kind', 'systemd', '--checkout', '/x'], { input: '', encoding: 'utf8' })
  assert.deepEqual(JSON.parse(none), { entry: '', file: '', dropIns: '' })
})

// Running as root would write through every mode below.
const asRoot = process.getuid?.() === 0

test('a definition that cannot be changed is a refusal, with nothing left behind', { skip: asRoot }, async (t) => {
  const dir = tmp(t)
  // The unit's folder is read-only: the atomic write's temp file cannot be made.
  const units = join(dir, 'units')
  mkdirSync(units)
  const file = join(units, 'totem.service')
  writeFileSync(file, UNIT)
  chmodSync(units, 0o555)
  const backups = join(dir, 'b')
  const res = await moveDefinitionFile(file, 'systemd', { backupDir: backups }).finally(() => chmodSync(units, 0o755))
  assert.equal(res.status, 'refused')
  assert.match((res as any).reason, /could not be changed \(EACCES\)/)
  assert.equal(readFileSync(file, 'utf8'), UNIT)
  assert.deepEqual(readdirSync(units), ['totem.service'], 'no temp file')
  assert.deepEqual(readdirSync(backups), [], 'no backup of an edit that never happened')
  // The backup folder cannot be made.
  const locked = join(dir, 'locked')
  mkdirSync(locked, { mode: 0o555 })
  const res2 = await moveDefinitionFile(file, 'systemd', { backupDir: join(locked, 'b') })
  assert.equal(res2.status, 'refused')
  assert.equal(readFileSync(file, 'utf8'), UNIT)
})

test('a drop-in that cannot be read is refused, never skipped', async (t) => {
  const dir = tmp(t)
  const file = join(dir, 'totem.service')
  writeFileSync(file, UNIT)
  const res = await moveDefinitionFile(file, 'systemd', { backupDir: join(dir, 'b'), dropIns: [join(dir, 'missing.conf')] })
  assert.equal(res.status, 'refused')
  assert.match((res as any).reason, /the drop-in .*missing\.conf could not be read \(ENOENT\)/)
  assert.equal(readFileSync(file, 'utf8'), UNIT)
})

test('Deploy Totem keeps the loaded entry when the unit cannot be changed or put back', { skip: asRoot }, async (t) => {
  const locked = deployDeps(t)
  chmodSync(locked.dir, 0o555)
  const res = await moveServiceForDeploy(locked.deps).finally(() => chmodSync(locked.dir, 0o755))
  assert.equal(res.entry, 'bridge.mjs')
  assert.match(res.note, /left the service on bridge\.mjs: it could not be changed/)
  assert.deepEqual(locked.calls, [])
  // A move that throws, and a restore that throws after a failed reload.
  const throws = deployDeps(t)
  throws.deps.move = async () => { throw new Error('boom') }
  assert.equal((await moveServiceForDeploy(throws.deps)).entry, 'bridge.mjs')
  const stuck = deployDeps(t, { reloadFails: 2 })
  stuck.deps.restore = async () => { throw new Error('restore failed') }
  const res3 = await moveServiceForDeploy(stuck.deps)
  assert.equal(res3.entry, 'bridge.mjs')
  assert.match(res3.note, /putting the original back failed too/)
})

test('Deploy Totem judges by the file it was started with when the definition cannot be read', async (t) => {
  const { deps, file, calls } = deployDeps(t, { unreadable: true })
  const res = await moveServiceForDeploy(deps)
  assert.equal(res.entry, 'bridge.mjs')
  assert.match(res.note, /could not read how the service starts/)
  assert.equal(readFileSync(file, 'utf8'), UNIT)
  assert.deepEqual(calls, [])
})

test('the service\'s own answer that does not parse is judged by the started file, never read as "not the service"', async (t) => {
  const { deps, file, calls } = deployDeps(t)
  const reads = []
  deps.loaded = () => loadedDefinition('systemd', { isService: async () => true, read: async () => { reads.push('show'); return 'Unit=assistant-bridge.service\n' } })
  const res = await moveServiceForDeploy(deps)
  assert.equal(res.entry, 'bridge.mjs')
  assert.match(res.note, /could not read how the service starts \(its definition did not parse\)/)
  assert.equal(readFileSync(file, 'utf8'), UNIT)
  assert.deepEqual(calls, [])
  assert.deepEqual(reads, ['show'])
})

test('a definition naming both files is judged by the started file', async (t) => {
  const { deps, file, calls } = deployDeps(t)
  deps.loaded = async () => ({ args: ['/usr/bin/env', 'node', 'bridge.mjs', 'bridge.ts'], workingDirectory: deps.checkout, file, dropIns: [] })
  const res = await moveServiceForDeploy(deps)
  assert.equal(res.entry, 'bridge.mjs')
  assert.match(res.note, /could not tell which file the service starts; judged by bridge\.mjs/)
  assert.equal(readFileSync(file, 'utf8'), UNIT)
  assert.deepEqual(calls, [])
})

test('a main-process query that fails is judged by the started file, not read as "not the service"', async (t) => {
  const { deps, file } = deployDeps(t)
  deps.loaded = () => loadedDefinition('systemd', { isService: () => Promise.reject(new Error('timed out')), read: async () => '' })
  const res = await moveServiceForDeploy(deps)
  assert.equal(res.entry, 'bridge.mjs')
  assert.match(res.note, /could not read how the service starts \(timed out\)/)
  assert.equal(readFileSync(file, 'utf8'), UNIT)
})

test('a unit linked from the checkout that already names bridge.ts is reloaded, not refused', async (t) => {
  const dir = tmp(t)
  const checkout = join(dir, 'totem')
  mkdirSync(checkout)
  const inCheckout = join(checkout, 'assistant-bridge.service')
  writeFileSync(inCheckout, readFileSync(join(REPO, 'assistant-bridge.service'), 'utf8'))
  const linked = join(dir, 'assistant-bridge.service')
  symlinkSync(inCheckout, linked)
  assert.deepEqual(await moveDefinitionFile(linked, 'systemd', { checkout, backupDir: join(dir, 'b') }), { status: 'already', file: linked, entry: 'bridge.ts' })
})

test('a process that is not the service reads no definition', async () => {
  let read = false
  assert.equal(await loadedDefinition('launchd', { isService: async () => false, read: async () => { read = true; return '' } }), null)
  assert.equal(read, false)
  const def = await loadedDefinition('systemd', { isService: async () => true, read: async () => 'ExecStart={ path=/usr/bin/env ; argv[]=/usr/bin/env node bridge.ts ; ignore_errors=no }\nWorkingDirectory=/x\nFragmentPath=/u\nDropInPaths=\n' })
  assert.deepEqual(def, { args: ['/usr/bin/env', 'node', 'bridge.ts'], workingDirectory: '/x', file: '/u', dropIns: [] })
})

test('the started entry is argv[1] as a path in the checkout, through links', (t) => {
  const dir = tmp(t)
  const real = join(dir, 'apps', 'totem')
  mkdirSync(real, { recursive: true })
  symlinkSync(real, join(dir, 'link'))
  assert.equal(startedEntry(join(dir, 'link', 'bridge.mjs'), real), 'bridge.mjs')
  assert.equal(startedEntry(join(real, 'bridge.ts'), real), 'bridge.ts')
  assert.equal(startedEntry('/elsewhere/bridge.mjs', real), null)
  assert.equal(startedEntry(undefined, real), null)
})

test('a definition that is a file in the checkout, even through a link, is refused', async (t) => {
  const dir = tmp(t)
  const checkout = join(dir, 'totem')
  mkdirSync(checkout)
  writeFileSync(join(checkout, 'assistant-bridge.service'), UNIT)
  const linked = join(dir, 'totem.service')
  symlinkSync(join(checkout, 'assistant-bridge.service'), linked)
  const res = await moveDefinitionFile(linked, 'systemd', { backupDir: join(dir, 'b'), checkout })
  assert.equal(res.status, 'refused')
  assert.match((res as any).reason, /it is assistant-bridge\.service in the checkout/)
  assert.equal(readFileSync(join(checkout, 'assistant-bridge.service'), 'utf8'), UNIT)
  // A unit of its own beside it moves.
  const own = join(dir, 'own.service')
  writeFileSync(own, UNIT)
  assert.equal((await moveDefinitionFile(own, 'systemd', { backupDir: join(dir, 'b'), checkout })).status, 'moved')
})
