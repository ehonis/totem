// Run with: node --test scripts/deploy-totem.test.ts
//
// The built-in Deploy Totem job (the 'self-update' runner in bridge.ts) against a real
// bridge running from a git copy of this tree, with stand-in systemctl and pnpm on PATH
// and a local origin. #419: a systemd unit still on bridge.mjs is moved to bridge.ts
// before the pull, and the job never pulls a commit that deletes the file the service
// runs, so the restart never starts a deleted file.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bridgePort, FAST_SQLITE, removeTree, untilListening } from './test-bridge.ts'

const REPO = dirname(dirname(fileURLToPath(import.meta.url)))
const SECRET = 'deploy-totem-test-secret'
const SKIP = new Set(['node_modules', '.git', 'data', 'secrets', 'mobile', 'desktop', 'docs', '.env', 'AGENTS.local.md'])

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.fsync=none', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

// How the stand-in systemctl answers: the bridge is its parent, so it reports the
// bridge as the unit's main process, and it reads the unit file for ExecStart.
// With the show-fails flag it reports the main process but cannot say how the unit starts.
const fakeSystemctl = ({ log, unit, app, flags }) => `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$*" in
  *--property=MainPID*) echo "$PPID" ;;
  *--property=ExecStart*)
    [ -f '${flags}/show-fails' ] && { echo "Failed to get properties: Access denied" >&2; exit 1; }
    printf 'ExecStart={ path=/usr/bin/env ; argv[]=%s ; ignore_errors=no ; start_time=[n/a] }\\n' "$(sed -n 's/^ExecStart=//p' '${unit}' | head -1)"
    printf 'WorkingDirectory=${app}\\nFragmentPath=${unit}\\nDropInPaths=\\n' ;;
esac
exit 0
`

const UNIT = readFileSync(join(REPO, 'assistant-bridge.service'), 'utf8').replace('--env-file=.env bridge.ts', '--env-file=.env bridge.mjs')

// One bridge for the whole file, started by its old name as a service installed
// before #419 is. The tests that refuse run first; the one that pulls runs last.
let B: Awaited<ReturnType<typeof startBridge>>

async function startBridge() {
  const dir = mkdtempSync(join(tmpdir(), 'totem-deploy-job-'))
  const state = join(dir, 'state')
  const flags = join(dir, 'flags')
  mkdirSync(flags)
  const app = join(dir, 'app')
  cpSync(REPO, app, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => {
      const rel = relative(REPO, src)
      return !SKIP.has(rel.split('/')[0]) && !rel.startsWith('web/node_modules') && !rel.startsWith('web/dist') && !/\.test\.tsx?$|^\.DS_Store$/.test(basename(src))
    },
  })
  // The tree as it was before #420: bridge.mjs a link to bridge.ts.
  symlinkSync('bridge.ts', join(app, 'bridge.mjs'))
  git(app, 'init', '-q', '-b', 'main')
  git(app, 'add', '-A')
  git(app, 'commit', '-q', '-m', 'base')
  const origin = join(dir, 'origin.git')
  git(dir, 'clone', '-q', '--bare', app, origin)
  git(app, 'remote', 'add', 'origin', origin)
  symlinkSync(realpathSync(join(REPO, 'node_modules')), join(app, 'node_modules'))
  mkdirSync(join(app, 'web', 'dist'), { recursive: true })
  writeFileSync(join(app, 'web', 'dist', 'index.html'), '<!doctype html><title>test</title>')
  mkdirSync(join(app, 'data'))

  // Upstream deletes bridge.mjs (what #420 did). Pushed from a clone of its own, so the app
  // has to fetch it, and with no files checked out: a second copy of the tree took this
  // setup past its limit on a busy disk.
  const work = join(dir, 'work')
  git(dir, 'clone', '-q', '--no-checkout', origin, work)
  git(work, 'read-tree', 'HEAD')
  git(work, 'rm', '-q', '--cached', 'bridge.mjs')
  git(work, 'commit', '-q', '-m', 'retire bridge.mjs')
  git(work, 'push', '-q', 'origin', 'main')

  const home = join(dir, 'user-home')
  mkdirSync(home)
  const unit = join(dir, 'units', 'totem-test.service')
  mkdirSync(dirname(unit))
  writeFileSync(unit, UNIT)
  const calls = join(dir, 'systemctl.log')
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'systemctl'), fakeSystemctl({ log: calls, unit, app, flags }), { mode: 0o755 })
  mkdirSync(state)
  writeFileSync(join(bin, 'pnpm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })

  let child
  let output = ''
  const stop = async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill('SIGTERM')
      setTimeout(() => child.kill('SIGKILL'), 3000).unref()
      await exited
    }
    // Folders a test made read-only are made writable again before the cleanup.
    for (const p of [dirname(unit), state]) { try { chmodSync(p, 0o755) } catch { /* gone */ } }
    await removeTree(dir)
  }
  // Its own bridge on a port no other test file was handed (scripts/test-bridge.ts).
  let port = 0
  try {
    for (let tries = 0; ; tries++) {
      port = await bridgePort()
      output = ''
      child = spawn(process.execPath, [...FAST_SQLITE, 'bridge.mjs'], {
        cwd: app,
        env: {
          PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, BRIDGE_PORT: String(port), BRIDGE_SECRET: SECRET,
          BRIDGE_NO_SCHEDULER: '1', TZ: 'UTC', TOTEM_SERVICE_NAME: 'totem-test', GIT_CONFIG_NOSYSTEM: '1', XDG_STATE_HOME: state,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      child.stdout.on('data', (d) => { output += d })
      child.stderr.on('data', (d) => { output += d })
      if (await untilListening(child, port, () => output) === 'up') break
      if (tries >= 4) throw new Error(`no free port after 5 tries:\n${output}`)
    }
  } catch (e) {
    await stop()
    throw e
  }
  const base = `http://127.0.0.1:${port}`
  const runJob = async () => {
    const res = await fetch(`${base}/api/jobs/run`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'self-update' }) })
    return ((await res.json()) as any).run
  }
  const systemctlCalls = () => (existsSync(calls) ? readFileSync(calls, 'utf8') : '')
  // What each test starts from: the unit on bridge.mjs, no calls, no flags.
  const reset = (unitText = UNIT) => {
    writeFileSync(unit, unitText)
    rmSync(calls, { force: true })
    rmSync(join(flags, 'show-fails'), { force: true })
  }
  const flag = (name: string) => writeFileSync(join(flags, name), '')
  return { app, unit, state, runJob, systemctlCalls, reset, flag, stop, log: () => output, head: () => git(app, 'rev-parse', 'HEAD'), originHead: () => git(origin, 'rev-parse', 'main') }
}

// A hook timeout doesn't cancel startBridge. The copy can still be in progress
// when teardown runs, so wait for the pending bridge even if B isn't set yet.
let starting: ReturnType<typeof startBridge>
before(async () => {
  starting = startBridge()
  B = await starting
}, { timeout: 120_000 })
after(async () => {
  const bridge = await starting?.catch(() => undefined) // startBridge cleans up a failed launch
  await bridge?.stop()
})

test('Deploy Totem refuses to pull a commit that deletes the file the service runs', { timeout: 120_000 }, async () => {
  // Two ExecStart lines: the checked edit refuses, so the service stays on bridge.mjs.
  const odd = UNIT.replace('Restart=always', 'ExecStart=/bin/true\nRestart=always')
  B.reset(odd)
  const { unit, runJob, systemctlCalls, head } = B
  const before = head()
  const run = await runJob()
  assert.equal(run.status, 'error', JSON.stringify(run))
  assert.match(run.error || run.preview, /the service runs bridge\.mjs, which main no longer has/)
  assert.match(run.error || run.preview, /left the service on bridge\.mjs: it has 2 ExecStart lines/)
  assert.equal(head(), before, 'nothing pulled')
  assert.equal(readFileSync(unit, 'utf8'), odd)
  await new Promise((r) => setTimeout(r, 500))
  assert.doesNotMatch(systemctlCalls(), /restart|daemon-reload/)
})

// Running as root would write through the read-only folders below.
const asRoot = process.getuid?.() === 0

test('Deploy Totem still refuses the pull when the unit or its backup cannot be written', { timeout: 120_000, skip: asRoot }, async () => {
  B.reset()
  const { unit, state, runJob, systemctlCalls, head } = B
  const before = head()
  // No folder for the backup.
  chmodSync(state, 0o555)
  let run = await runJob().finally(() => chmodSync(state, 0o755))
  assert.equal(run.status, 'error', JSON.stringify(run))
  assert.match(run.error || run.preview, /the service runs bridge\.mjs, which main no longer has/)
  assert.match(run.error || run.preview, /it could not be changed \(EACCES\)/)
  // The unit's own folder read-only: the atomic write cannot make its temp file.
  chmodSync(dirname(unit), 0o555)
  run = await runJob().finally(() => chmodSync(dirname(unit), 0o755))
  assert.equal(run.status, 'error', JSON.stringify(run))
  assert.match(run.error || run.preview, /the service runs bridge\.mjs, which main no longer has/)
  assert.match(run.error || run.preview, /it could not be changed \(EACCES\)/)
  assert.equal(head(), before, 'nothing pulled')
  assert.equal(readFileSync(unit, 'utf8'), UNIT)
  await new Promise((r) => setTimeout(r, 500))
  assert.doesNotMatch(systemctlCalls(), /restart|daemon-reload/)
})

test('Deploy Totem judges by the file it was started with when systemd cannot say how the unit starts', { timeout: 120_000 }, async () => {
  B.reset()
  B.flag('show-fails')
  const { unit, runJob, systemctlCalls, head } = B
  const before = head()
  const run = await runJob()
  assert.equal(run.status, 'error', JSON.stringify(run))
  assert.match(run.error || run.preview, /the service runs bridge\.mjs, which main no longer has/)
  assert.match(run.error || run.preview, /could not read how the service starts/)
  assert.equal(head(), before, 'nothing pulled')
  assert.equal(readFileSync(unit, 'utf8'), UNIT)
  await new Promise((r) => setTimeout(r, 500))
  assert.doesNotMatch(systemctlCalls(), /restart|daemon-reload/)
})

// Last: the only test that pulls.
test('Deploy Totem moves a systemd unit on bridge.mjs to bridge.ts, then pulls and restarts', { timeout: 120_000 }, async () => {
  B.reset()
  const { unit, runJob, systemctlCalls, head, originHead, app } = B
  const run = await runJob()
  assert.equal(run.status, 'ok', JSON.stringify(run))
  assert.match(run.output || run.preview, /moved the service to bridge\.ts/)
  assert.equal(readFileSync(unit, 'utf8'), UNIT.replace('--env-file=.env bridge.mjs', '--env-file=.env bridge.ts'))
  assert.equal(head(), originHead(), 'pulled')
  assert.equal(existsSync(join(app, 'bridge.mjs')), false)
  assert.equal(existsSync(join(app, 'bridge.ts')), true)
  // Reloaded before the pull, restarted after it.
  for (const deadline = Date.now() + 20_000; !/restart --no-block totem-test/.test(systemctlCalls());) {
    if (Date.now() > deadline) throw new Error(systemctlCalls())
    await new Promise((r) => setTimeout(r, 200))
  }
  const calls = systemctlCalls().split('\n')
  assert.ok(calls.indexOf('--user daemon-reload') >= 0, systemctlCalls())
  assert.ok(calls.indexOf('--user daemon-reload') < calls.findIndex((l) => l.includes('restart --no-block')), systemctlCalls())
})
