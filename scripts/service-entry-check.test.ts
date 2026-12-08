// Run with: node --test scripts/service-entry-check.test.ts
//
// The check `pnpm run build` starts with (#420): a Deploy Totem job from before #419
// runs this tree's build and then restarts the service, so a service still on the
// deleted bridge.mjs is moved (systemd) or the build fails before that restart
// (launchd). Anywhere else it does nothing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkServiceEntry, processOf, startedByProcess } from './service-entry-check.ts'
import type { CheckDeps } from './service-entry-check.ts'

const REPO = dirname(import.meta.dirname)
const UNIT = readFileSync(join(REPO, 'assistant-bridge.service'), 'utf8')
const OLD_UNIT = UNIT.replace('--env-file=.env bridge.ts', '--env-file=.env bridge.mjs')

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'service-entry-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const show = (entry: string, checkout: string, file: string) => `ExecStart={ path=/usr/bin/env ; argv[]=/usr/bin/env node --env-file=.env ${entry} ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }
WorkingDirectory=${checkout}
FragmentPath=${file}
DropInPaths=
`
const print = (entry: string, checkout: string) => `gui/501/com.example.totem = {
\tpath = /Users/owner/Library/LaunchAgents/com.example.totem.plist
\targuments = {
\t\t/opt/homebrew/opt/node@24/bin/node
\t\t--env-file=.env
\t\t${entry}
\t}

\tworking directory = ${checkout}

\tpid = 4242
}`

/** A service manager that answers like systemd or launchd, and a call log. */
function deps(t, { kind = 'systemd', entry = 'bridge.mjs', ancestor = true, linkLeft = false, pidFails = false, showFails = false, started = undefined as string | undefined, procFails = false, elsewhere = false } = {}) {
  const checkout = join(tmp(t), 'totem')
  mkdirSync(checkout)
  // The live checkout the service runs from, when this build is another one (a
  // worktree a chat builds in).
  const serviceDir = elsewhere ? join(dirname(checkout), 'live') : checkout
  writeFileSync(join(checkout, 'bridge.ts'), '')
  if (linkLeft) writeFileSync(join(checkout, 'bridge.mjs'), '')
  const unit = join(dirname(checkout), 'assistant-bridge.service')
  writeFileSync(unit, entry === 'bridge.mjs' ? OLD_UNIT : UNIT)
  const calls: string[] = []
  const d: CheckDeps = {
    checkout,
    target: kind === 'launchd' ? { kind: 'launchd', label: 'com.example.totem', domain: 'gui/501' } as any : { kind: 'systemd', unit: 'assistant-bridge' } as any,
    run: async (cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`)
      if (cmd === 'launchctl') return print(entry, serviceDir)
      if (args.includes('--property=MainPID')) { if (pidFails) throw new Error('no user bus'); return '4242\n' }
      if (args[1] === 'show') { if (showFails) throw new Error('no user bus'); return show(entry, serviceDir, unit) }
      return ''
    },
    isAncestor: (pid) => ancestor && pid === 4242,
    processOf: async (pid) => {
      calls.push(`processOf ${pid}`)
      if (procFails) throw new Error('no /proc')
      return { args: ['/usr/bin/node', '--env-file=.env', started ?? entry], cwd: serviceDir }
    },
    exists: (p) => { try { readFileSync(p); return true } catch { return false } },
    log: () => {},
  }
  return { d, calls, unit }
}

test('inside a systemd service still on the deleted bridge.mjs: the unit moves to bridge.ts and is reloaded', async (t) => {
  const was = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = tmp(t)
  t.after(() => { if (was === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = was })
  const { d, calls, unit } = deps(t)
  const r = await checkServiceEntry(d)
  assert.equal(r.ok, true)
  assert.match((r as any).note, /moved the service to bridge\.ts/)
  assert.equal(readFileSync(unit, 'utf8'), UNIT)
  assert.ok(calls.includes('systemctl --user daemon-reload'), calls.join('\n'))
})

test('inside a launchd service still on bridge.mjs: the build fails with the fix, and nothing is touched', async (t) => {
  const { d, calls } = deps(t, { kind: 'launchd' })
  const r = await checkServiceEntry(d)
  assert.equal(r.ok, false)
  assert.match((r as any).reason, /com\.example\.totem still starts bridge\.mjs/)
  // Edit the plist it names, rebuild the dashboard this build did not get to, then reload.
  assert.match((r as any).reason, /bridge\.ts in \/Users\/owner\/Library\/LaunchAgents\/com\.example\.totem\.plist, run pnpm run build in .*, then reload it: launchctl bootout gui\/501\/com\.example\.totem; launchctl bootstrap gui\/501 \/Users\/owner\/Library\/LaunchAgents\/com\.example\.totem\.plist\./)
  assert.deepEqual(calls.filter((c) => !c.startsWith('launchctl print') && !c.startsWith('processOf')), [])
})

test('a systemd unit the edit refuses also fails the build', async (t) => {
  const { d, unit } = deps(t)
  writeFileSync(unit, OLD_UNIT.replace('--env-file=.env bridge.mjs', '--env-file=.env "bridge.mjs"'))
  // systemd still reports the argument unquoted.
  const r = await checkServiceEntry(d)
  assert.equal(r.ok, false)
  assert.match((r as any).reason, /assistant-bridge still starts bridge\.mjs/)
  assert.match((r as any).reason, /on the ExecStart line of .*assistant-bridge\.service, then: cd .* && pnpm run build && systemctl --user daemon-reload && systemctl --user restart assistant-bridge\./)
})

test('nothing to do: not inside the service, already on bridge.ts, a tree that still has bridge.mjs, no service, or a query that fails', async (t) => {
  for (const [why, over] of [
    ['a terminal, CI or deploy.yml', { ancestor: false }],
    ['already moved', { entry: 'bridge.ts' }],
    ['bridge.mjs still here', { linkLeft: true }],
    ['no user bus', { pidFails: true }],
  ] as const) {
    const { d, calls, unit } = deps(t, over as any)
    const before = readFileSync(unit, 'utf8')
    assert.deepEqual(await checkServiceEntry(d), { ok: true, note: null }, why)
    assert.equal(readFileSync(unit, 'utf8'), before, why)
    assert.ok(!calls.includes('systemctl --user daemon-reload'), why)
  }
  const { d } = deps(t)
  assert.deepEqual(await checkServiceEntry({ ...d, target: null }), { ok: true, note: null }, 'Docker: no service manager')
  // The build runs under some other service (deploy.yml's runner): its definition names
  // neither file, so nothing is said or done.
  const runner = deps(t, { kind: 'launchd', entry: 'run.sh' })
  assert.deepEqual(await checkServiceEntry(runner.d), { ok: true, note: null }, 'a runner')
  // A chat in the live service builds a worktree: the service runs the other
  // checkout, whatever its process says.
  const worktree = deps(t, { elsewhere: true })
  assert.deepEqual(await checkServiceEntry(worktree.d), { ok: true, note: null }, 'a worktree')
  const worktreeNoProc = deps(t, { elsewhere: true, procFails: true })
  assert.deepEqual(await checkServiceEntry(worktreeNoProc.d), { ok: true, note: null }, 'a worktree, process unread')
  // The service's definition cannot be read, but its process was started on bridge.ts,
  // or from another checkout.
  const onTs = deps(t, { showFails: true, started: 'bridge.ts' })
  const r = await checkServiceEntry(onTs.d)
  assert.equal(r.ok, true)
  assert.match((r as any).note, /^could not read how assistant-bridge starts \(no user bus\); judged by its main process's command line, which runs bridge\.ts$/)
  const other = deps(t, { showFails: true, elsewhere: true })
  assert.deepEqual(await checkServiceEntry(other.d), { ok: true, note: null }, 'another checkout')
})

test('the service with a definition that cannot be read is judged by its process, and an unread process fails the build', async (t) => {
  // Started on bridge.mjs: the build fails, the unit untouched.
  const old = deps(t, { showFails: true })
  const r = await checkServiceEntry(old.d)
  assert.equal(r.ok, false)
  assert.match((r as any).reason, /assistant-bridge still starts bridge\.mjs/)
  assert.match((r as any).reason, /judged by its main process's command line, which runs bridge\.mjs/)
  assert.doesNotMatch((r as any).reason, /this process|judged by nothing/)
  assert.equal(readFileSync(old.unit, 'utf8'), OLD_UNIT)
  // Neither the definition nor the process: nothing says the restart is safe.
  const blind = deps(t, { showFails: true, procFails: true })
  const b = await checkServiceEntry(blind.d)
  assert.equal(b.ok, false)
  // Named as the service the build runs under: on a Mac that may be deploy.yml's runner.
  assert.match((b as any).reason, /^The service this build runs under \(assistant-bridge\) could not be read: not its definition \(no user bus\), and not its main process's command line\./)
  assert.doesNotMatch((b as any).reason, /this process|judged by nothing/)
  assert.match((b as any).reason, /pnpm run build/)
  assert.equal(readFileSync(blind.unit, 'utf8'), OLD_UNIT)
  // A relative entry with no working directory is unknown too.
  const noCwd = deps(t, { showFails: true })
  noCwd.d.processOf = async () => ({ args: ['node', 'bridge.ts'], cwd: '' })
  assert.equal((await checkServiceEntry(noCwd.d)).ok, false)
})

test('processOf reads a Linux process from /proc', { skip: process.platform !== 'linux' && 'Linux only' }, async () => {
  const p = await processOf(process.pid, async () => { throw new Error('not called') })
  assert.ok(p)
  assert.equal(p.cwd, process.cwd())
  assert.ok(p.args.some((a) => a.endsWith('service-entry-check.test.ts')) || p.args.includes('--test'), p.args.join(' '))
})

test('processOf reads a macOS process with ps and lsof', async () => {
  const run = async (cmd: string, args: string[]) => {
    if (cmd === 'ps') { assert.deepEqual(args, ['-o', 'args=', '-p', '4242']); return '/opt/homebrew/bin/node --env-file=.env bridge.mjs\n' }
    if (cmd === 'lsof') return 'p4242\nfcwd\nn/Users/owner/apps/totem\n'
    throw new Error(cmd)
  }
  assert.deepEqual(await processOf(4242, run, 'darwin'), { args: ['/opt/homebrew/bin/node', '--env-file=.env', 'bridge.mjs'], cwd: '/Users/owner/apps/totem', line: '/opt/homebrew/bin/node --env-file=.env bridge.mjs' })
})

test('a checkout with a space in its path: ps splits the entry, and it is still found or counted unknown, never passed', async (t) => {
  const spaced = join(tmp(t), 'My Apps', 'totem')
  mkdirSync(spaced, { recursive: true })
  const ps = (entry: string, cwd: string) => {
    const line = `/opt/homebrew/bin/node --env-file=.env ${entry}`
    return { args: line.split(/\s+/), cwd, line }
  }
  // Absolute, from either working directory: rejoined and found.
  for (const cwd of [spaced, '/']) {
    assert.equal(startedByProcess(ps(`${spaced}/bridge.mjs`, cwd), spaced), 'bridge.mjs', cwd)
    assert.equal(startedByProcess(ps(`${spaced}/bridge.ts`, cwd), spaced), 'bridge.ts', cwd)
  }
  // Relative to a parent with a space in between.
  assert.equal(startedByProcess(ps('My Apps/totem/bridge.mjs', dirname(dirname(spaced))), spaced), 'bridge.mjs')
  // Another checkout is still another checkout.
  assert.equal(startedByProcess(ps('/Users/owner/live/bridge.mjs', '/'), spaced), null)
  // Split with no line to rejoin from: a fragment resolving to a wrong path is unknown.
  assert.equal(startedByProcess({ args: ['/opt/homebrew/bin/node', '/x/My', 'Apps/totem/bridge.mjs'], cwd: spaced }, spaced), undefined)

  // Through the check, with the definition unreadable: refused from either cwd.
  for (const cwd of [spaced, '/']) {
    const { d } = deps(t, { showFails: true })
    d.checkout = spaced
    d.processOf = async () => ps(`${spaced}/bridge.mjs`, cwd)
    const r = await checkServiceEntry(d)
    assert.equal(r.ok, false, cwd)
    assert.match((r as any).reason, /assistant-bridge still starts bridge\.mjs/, cwd)
  }
})

test('the script, run by the build inside a systemd service on bridge.mjs, moves the unit', { skip: process.platform === 'darwin' && 'serviceTarget is launchd here' }, (t) => {
  // This test process stands in for the service: the stand-in systemctl reports its
  // pid as the unit's main pid, and the script is its child.
  const dir = tmp(t)
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  const unit = join(dir, 'assistant-bridge.service')
  writeFileSync(unit, OLD_UNIT)
  const log = join(dir, 'calls')
  writeFileSync(join(bin, 'systemctl'), `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$*" in
  *MainPID*) echo ${process.pid} ;;
  *ExecStart*) cat <<'EOF'
${show('bridge.mjs', REPO, unit)}EOF
  ;;
esac
`, { mode: 0o755 })
  const r = spawnSync(process.execPath, [join(REPO, 'scripts', 'service-entry-check.ts')], {
    encoding: 'utf8',
    timeout: 30_000,
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, XDG_STATE_HOME: join(dir, 'state'), TOTEM_SERVICE_NAME: 'assistant-bridge' },
  })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /moved the service to bridge\.ts/)
  assert.equal(readFileSync(unit, 'utf8'), UNIT)
  assert.match(readFileSync(log, 'utf8'), /^--user daemon-reload$/m)
  assert.equal(readdirSync(join(dir, 'state', 'totem', 'service-backups')).length, 1)
})

test('the build runs the check first', () => {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  assert.match(pkg.scripts.build, /^node scripts\/service-entry-check\.ts && /)
})
