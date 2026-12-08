// Run with: node --test scripts/deploy-workflow.test.ts
//
// Runs the deploy workflow's own restart and rollback scripts (.github/workflows/deploy.yml)
// with stand-ins for launchctl, systemctl and uname, against a launchd plist and a systemd
// unit in a temp dir. #419: the restart moves a definition still on bridge.mjs to bridge.ts
// with a backup outside its folder, reloads it and starts it; the rollback puts the
// original back the same way; a definition that cannot be moved keeps running.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = dirname(dirname(fileURLToPath(import.meta.url)))
const WORKFLOW = readFileSync(join(REPO, '.github', 'workflows', 'deploy.yml'), 'utf8')

/** The `run: |` script of the step with this name, dedented as Actions does. */
function stepScript(name: string) {
  const lines = WORKFLOW.split('\n')
  const at = lines.findIndex((l) => l.trim() === `- name: ${name}`)
  assert.ok(at >= 0, `no step named ${name}`)
  const run = lines.findIndex((l, i) => i > at && /^\s+run: \|$/.test(l))
  const next = lines.findIndex((l, i) => i > at && /^\s+- name: /.test(l))
  assert.ok(run > at && (next < 0 || run < next), `${name} has no run block`)
  const keyIndent = lines[run].search(/\S/)
  const body = []
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && line.search(/\S/) <= keyIndent) break
    body.push(line)
  }
  const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)))
  const script = body.map((l) => l.slice(indent)).join('\n')
  assert.doesNotMatch(script, /\$\{\{/, `${name} reads a workflow expression; pass it through env`)
  return script
}

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>com.example.totem</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/usr/local/bin/node</string>
\t\t<string>--env-file=.env</string>
\t\t<string>bridge.mjs</string>
\t</array>
\t<key>WorkingDirectory</key>
\t<string>__CHECKOUT__</string>
</dict>
</plist>
`

// A shape the edit does not know (a Program key beside ProgramArguments), so it refuses.
const ODD_PLIST = PLIST.replace('\t<key>ProgramArguments</key>', '\t<key>Program</key>\n\t<string>/usr/local/bin/node</string>\n\t<key>ProgramArguments</key>')

// launchd as far as the scripts see it: a loaded copy of the plist, and a call log.
// Switches, as files in the state folder: refuse-bootstrap (only a plist on bridge.ts),
// refuse-all-bootstraps (the probe too), bootout-sticks (bootout unloads nothing),
// bootstrap-hangs (the service's next bootstrap waits, for a cancel to land in).
// A second bootstrap of a loaded job fails, and so does a kickstart of one that is not
// loaded, as launchd's do.
const FAKE_LAUNCHCTL = `#!/bin/sh
S="$FAKE_STATE"
printf '%s\\n' "$*" >> "$S/calls"
case "$1" in
  print)
    [ -f "$S/loaded" ] || { echo "Could not find service" >&2; exit 113; }
    printf '%s = {\\n\\tpath = %s\\n\\targuments = {\\n' "$2" "$(cat "$S/path")"
    sed -n '/ProgramArguments/,/<\\/array>/p' "$S/loaded" | sed -n 's/.*<string>\\(.*\\)<\\/string>.*/\\t\\t\\1/p'
    printf '\\t}\\n\\n\\tworking directory = %s\\n}\\n' "$(cat "$S/wd")" ;;
  bootout)
    case "$2" in
      *deploy-probe*) [ -f "$S/probe-bootout-fails" ] && { echo "Boot-out failed: 5" >&2; exit 5; }; rm -f "$S/probe" ;;
      *) [ -f "$S/bootout-sticks" ] || rm -f "$S/loaded" ;;
    esac ;;
  bootstrap)
    if [ -f "$S/refuse-all-bootstraps" ]; then echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi
    if grep -q deploy-probe "$3"; then touch "$S/probe"; exit 0; fi
    if [ -f "$S/bootstrap-hangs" ]; then rm -f "$S/bootstrap-hangs"; touch "$S/hanging"; /bin/sleep 30; exit 5; fi
    if [ -f "$S/loaded" ]; then echo "Bootstrap failed: 37: Operation already in progress" >&2; exit 37; fi
    if [ -f "$S/refuse-bootstrap" ] && grep -q '<string>bridge.ts</string>' "$3"; then echo "Bootstrap failed: 5" >&2; exit 5; fi
    cp "$3" "$S/loaded" ;;
  kickstart)
    [ -f "$S/loaded" ] || { echo "Could not find service" >&2; exit 113; } ;;
esac
exit 0
`

// systemd --user: the loaded unit is the copy daemon-reload last read.
const FAKE_SYSTEMCTL = `#!/bin/sh
S="$FAKE_STATE"
printf '%s\\n' "$*" >> "$S/calls"
if [ -f "$S/systemctl-fails" ]; then
  case "$*" in *restart*|*daemon-reload*) echo "Job for totem.service failed." >&2; exit 1 ;; esac
fi
case "$*" in
  *MainPID*) echo 0 ;;
  *--property=ExecStart*)
    printf 'ExecStart={ path=/usr/bin/env ; argv[]=%s ; ignore_errors=no }\\n' "$(sed -n 's/^ExecStart=//p' "$S/loaded")"
    printf 'WorkingDirectory=%s\\nFragmentPath=%s\\nDropInPaths=\\n' "$(cat "$S/wd")" "$(cat "$S/path")" ;;
  *daemon-reload*) cp "$(cat "$S/path")" "$S/loaded" ;;
esac
exit 0
`

function setUp(t, { os, definition, bridgeMjs = true }: { os: 'Darwin' | 'Linux', definition: string, bridgeMjs?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'totem-deploy-wf-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const checkout = join(dir, 'totem')
  mkdirSync(join(checkout, 'scripts'), { recursive: true })
  for (const f of ['service-definition.ts', 'is-entry.ts']) copyFileSync(join(REPO, 'scripts', f), join(checkout, 'scripts', f))
  writeFileSync(join(checkout, 'bridge.ts'), '')
  if (bridgeMjs) symlinkSync('bridge.ts', join(checkout, 'bridge.mjs'))
  writeFileSync(join(checkout, 'pnpm-lock.yaml'), '')
  const state = join(dir, 'state')
  mkdirSync(state)
  const file = os === 'Darwin' ? join(dir, 'LaunchAgents', 'com.example.totem.plist') : join(dir, 'systemd', 'totem.service')
  mkdirSync(dirname(file))
  const text = definition.replace('__CHECKOUT__', checkout)
  writeFileSync(file, text)
  writeFileSync(join(state, 'loaded'), text)
  writeFileSync(join(state, 'path'), file)
  writeFileSync(join(state, 'wd'), checkout)
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  const sh = (name, body) => writeFileSync(join(bin, name), body, { mode: 0o755 })
  sh('uname', `#!/bin/sh\necho ${os}\n`)
  sh('launchctl', FAKE_LAUNCHCTL)
  sh('systemctl', FAKE_SYSTEMCTL)
  sh('plutil', `#!/bin/sh\n[ -f "${state}/plutil-fails" ] && { echo "bad plist" >&2; exit 1; }\nexit 0\n`)
  // The retries' and waits' pauses, which only slow the test.
  sh('sleep', '#!/bin/sh\nexit 0\n')
  // The rollback's code steps, which this test does not exercise.
  for (const name of ['git', 'pnpm', 'npm', 'corepack']) sh(name, '#!/bin/sh\nexit 0\n')
  const runnerTemp = join(dir, 'runner-temp')
  mkdirSync(runnerTemp)
  const output = join(dir, 'github-output')
  writeFileSync(output, '')
  const env = {
    PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: join(dir, 'home'),
    XDG_STATE_HOME: join(dir, 'xdg-state'),
    RUNNER_TEMP: runnerTemp,
    GITHUB_OUTPUT: output,
    DEPLOY_SERVICE: 'com.example.totem',
    FAKE_STATE: state,
  }
  const args = (name: string) => ['--noprofile', '--norc', '-eo', 'pipefail', '-c', stepScript(name)]
  const run = (name: string, extra: Record<string, string> = {}) => {
    const r = spawnSync('bash', args(name), { cwd: checkout, env: { ...env, ...extra }, encoding: 'utf8', timeout: 60_000 })
    return { status: r.status, out: `${r.stdout}${r.stderr}` }
  }
  // The step in a process group of its own, as the runner starts it, for a signal to it.
  const start = (name: string) => spawn('bash', args(name), { cwd: checkout, env, detached: true })
  const outputs = () => Object.fromEntries(readFileSync(output, 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
  // The service's calls; the bootstrap probe's throwaway agent is left out.
  const calls = () => (existsSync(join(state, 'calls')) ? readFileSync(join(state, 'calls'), 'utf8').trim().split('\n').filter((l) => !l.includes('deploy-probe')) : [])
  const probed = () => existsSync(join(state, 'calls')) && readFileSync(join(state, 'calls'), 'utf8').includes('deploy-probe')
  const loaded = () => readFileSync(join(state, 'loaded'), 'utf8')
  const resetCalls = () => rmSync(join(state, 'calls'), { force: true })
  const flag = (name: string) => writeFileSync(join(state, name), '')
  return { dir, checkout, state, file, text, run, start, outputs, calls, probed, loaded, resetCalls, flag, runnerTemp }
}

test('macOS: the restart moves the plist to bridge.ts, reloads and starts it; the rollback puts it back', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  assert.equal(s.run('Service helpers').status, 0)
  const r = s.run('Restart once nothing is running')
  assert.equal(r.status, 0, r.out)
  assert.equal(readFileSync(s.file, 'utf8'), s.text.replace('<string>bridge.mjs</string>', '<string>bridge.ts</string>'))
  assert.match(s.loaded(), /<string>bridge\.ts<\/string>/, 'launchd loaded the moved plist')
  const { file, backup } = s.outputs()
  assert.equal(file, s.file)
  assert.equal(readFileSync(backup, 'utf8'), s.text)
  assert.ok(backup.startsWith(join(s.dir, 'xdg-state', 'totem', 'service-backups')), 'backed up outside LaunchAgents')
  assert.deepEqual(readdirSync(dirname(s.file)), ['com.example.totem.plist'])
  const calls = s.calls()
  const order = ['bootout', 'bootstrap', 'kickstart'].map((c) => calls.findIndex((l) => l.startsWith(c)))
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), calls.join('\n'))
  assert.ok(calls.includes('kickstart gui/' + process.getuid() + '/com.example.totem'), 'an explicit start, not kickstart -k')
  assert.ok(s.probed(), 'launchd was asked to take a bootstrap before the service was booted out')
  assert.ok(!existsSync(join(s.state, 'probe')), 'the probe\'s agent was booted out')
  assert.deepEqual(readdirSync(s.runnerTemp).filter((f) => f.includes('deploy-probe')), [], 'and its plist removed')

  s.resetCalls()
  const back = s.run('Roll back', { BEFORE: 'abc123', DEFINITION: file, DEFINITION_BACKUP: backup })
  assert.equal(back.status, 0, back.out)
  assert.equal(readFileSync(s.file, 'utf8'), s.text, 'the original plist is back')
  assert.match(s.loaded(), /<string>bridge\.mjs<\/string>/, 'and loaded')
  assert.ok(s.calls().some((l) => l.startsWith('bootstrap')), s.calls().join('\n'))
})

test('macOS: a plist already on bridge.ts is restarted as before, with nothing moved', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST.replace('<string>bridge.mjs</string>', '<string>bridge.ts</string>') })
  s.run('Service helpers')
  const r = s.run('Restart once nothing is running')
  assert.equal(r.status, 0, r.out)
  assert.deepEqual(s.outputs(), {})
  assert.ok(s.calls().some((l) => l.startsWith('kickstart -k')), s.calls().join('\n'))
  assert.ok(!s.calls().some((l) => l.startsWith('bootout')))
  // And a rollback with nothing moved restarts as before.
  s.resetCalls()
  assert.equal(s.run('Roll back', { BEFORE: 'abc123', DEFINITION: '', DEFINITION_BACKUP: '' }).status, 0)
  assert.deepEqual(s.calls().filter((l) => !l.startsWith('print')), ['kickstart -k gui/' + process.getuid() + '/com.example.totem'])
})

test('macOS: a plist that does not look as expected is left alone and restarted on bridge.mjs', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: ODD_PLIST })
  s.run('Service helpers')
  const r = s.run('Restart once nothing is running')
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /::warning::The service stays on bridge\.mjs/)
  assert.equal(readFileSync(s.file, 'utf8'), s.text)
  assert.deepEqual(s.outputs(), {})
  assert.ok(s.calls().some((l) => l.startsWith('kickstart -k')))
})

test('macOS: a moved plist launchd will not load is put back and loaded at once, and the step fails', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  writeFileSync(join(s.state, 'refuse-bootstrap'), '')
  s.run('Service helpers')
  const r = s.run('Restart once nothing is running')
  assert.notEqual(r.status, 0, r.out)
  assert.equal(readFileSync(s.file, 'utf8'), s.text)
  assert.match(s.loaded(), /<string>bridge\.mjs<\/string>/, 'the original is loaded again')
})

test('the restart never starts a file the checkout does not have', (t) => {
  // bridge.mjs gone (what #420 does) and a plist the edit refuses: no restart at all.
  const s = setUp(t, { os: 'Darwin', definition: ODD_PLIST, bridgeMjs: false })
  s.run('Service helpers')
  const r = s.run('Restart once nothing is running')
  assert.notEqual(r.status, 0, r.out)
  assert.match(r.out, /::error::The service runs bridge\.mjs, which this checkout does not have/)
  assert.ok(!s.calls().some((l) => /^(kickstart|bootout|bootstrap)/.test(l)), s.calls().join('\n'))
})

test('Linux: the unit moves to bridge.ts with daemon-reload and a restart; the rollback puts it back', (t) => {
  const unit = readFileSync(join(REPO, 'assistant-bridge.service'), 'utf8').replace('--env-file=.env bridge.ts', '--env-file=.env bridge.mjs').replace('WorkingDirectory=%h/projects/totem', 'WorkingDirectory=__CHECKOUT__')
  const s = setUp(t, { os: 'Linux', definition: unit })
  s.run('Service helpers')
  const r = s.run('Restart once nothing is running')
  assert.equal(r.status, 0, r.out)
  assert.match(readFileSync(s.file, 'utf8'), /--env-file=\.env bridge\.ts$/m)
  assert.match(s.loaded(), /bridge\.ts$/m)
  const calls = s.calls()
  assert.ok(calls.indexOf('--user daemon-reload') < calls.indexOf('--user restart com.example.totem'), calls.join('\n'))
  const { file, backup } = s.outputs()
  s.resetCalls()
  assert.equal(s.run('Roll back', { BEFORE: 'abc123', DEFINITION: file, DEFINITION_BACKUP: backup }).status, 0)
  assert.equal(readFileSync(s.file, 'utf8'), s.text)
  assert.match(s.loaded(), /bridge\.mjs$/m)
})

test('macOS: when launchd refuses a bootstrap from the runner, nothing is booted out and the service restarts as before', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  s.flag('refuse-all-bootstraps')
  s.run('Service helpers')
  const r = s.run('Restart once nothing is running')
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /::warning::launchd refused a bootstrap\/bootout probe from the runner; the service stays on bridge\.mjs/)
  assert.doesNotMatch(r.out, /would not boot it out/)
  assert.ok(s.probed())
  assert.equal(readFileSync(s.file, 'utf8'), s.text, 'the plist is not edited')
  assert.deepEqual(s.outputs(), {})
  assert.ok(!s.calls().some((l) => l.startsWith('bootout gui/') && l.endsWith('/com.example.totem')), s.calls().join('\n'))
  assert.ok(s.calls().includes(`kickstart -k gui/${process.getuid()}/com.example.totem`), s.calls().join('\n'))
  assert.match(s.loaded(), /<string>bridge\.mjs<\/string>/)
})

test('macOS: a bootout that unloads nothing fails the reload instead of going green on the old job', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  s.flag('bootout-sticks')
  s.run('Service helpers')
  const r = s.run('Restart once nothing is running')
  assert.notEqual(r.status, 0, r.out)
  assert.match(r.out, /::error::The moved definition would not load/)
  assert.equal(readFileSync(s.file, 'utf8'), s.text, 'the original is back on disk')
  assert.match(s.loaded(), /<string>bridge\.mjs<\/string>/, 'and the old job is still loaded')
})

test('macOS: a moved plist that does not lint is put back, writes no outputs, and the service restarts on bridge.mjs', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  s.flag('plutil-fails')
  s.run('Service helpers')
  const r = s.run('Restart once nothing is running')
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /::warning::The moved plist does not lint/)
  assert.equal(readFileSync(s.file, 'utf8'), s.text)
  assert.deepEqual(s.outputs(), {}, 'nothing for the rollback to put back')
  assert.ok(s.calls().some((l) => l.startsWith('kickstart -k')), s.calls().join('\n'))
})

test('macOS: a plist already on bridge.ts but loaded on bridge.mjs is reloaded, and the rollback reloads it too', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  const moved = s.text.replace('<string>bridge.mjs</string>', '<string>bridge.ts</string>')
  writeFileSync(s.file, moved)
  s.run('Service helpers')
  const r = s.run('Restart once nothing is running')
  assert.equal(r.status, 0, r.out)
  assert.match(s.loaded(), /<string>bridge\.ts<\/string>/)
  assert.deepEqual(s.outputs(), { file: s.file }, 'the definition for the rollback, and no backup')
  s.resetCalls()
  const back = s.run('Roll back', { BEFORE: 'abc123', DEFINITION: s.file, DEFINITION_BACKUP: '' })
  assert.equal(back.status, 0, back.out)
  assert.ok(s.calls().some((l) => l.startsWith('bootstrap')), 'reloaded, not kickstarted: the job had been booted out')
  assert.match(s.loaded(), /<string>bridge\.ts<\/string>/)
})

test('macOS: a rollback that cannot load the job again says so loudly, with the command', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  s.run('Service helpers')
  assert.equal(s.run('Restart once nothing is running').status, 0)
  const { file, backup } = s.outputs()
  s.flag('refuse-all-bootstraps')
  const back = s.run('Roll back', { BEFORE: 'abc123', DEFINITION: file, DEFINITION_BACKUP: backup })
  assert.notEqual(back.status, 0, back.out)
  assert.equal(readFileSync(s.file, 'utf8'), s.text, 'the original is back on disk')
  assert.match(back.out, new RegExp(`::error::Totem's launchd job is not loaded\\. Load it by hand: launchctl bootstrap gui/${process.getuid()} ${s.file.replace(/[.]/g, '\\.')}`))
})

test('Linux: a rollback whose restart fails says so loudly and fails the step', (t) => {
  const unit = readFileSync(join(REPO, 'assistant-bridge.service'), 'utf8').replace('--env-file=.env bridge.ts', '--env-file=.env bridge.mjs').replace('WorkingDirectory=%h/projects/totem', 'WorkingDirectory=__CHECKOUT__')
  const s = setUp(t, { os: 'Linux', definition: unit })
  s.run('Service helpers')
  assert.equal(s.run('Restart once nothing is running').status, 0)
  const { file, backup } = s.outputs()
  s.flag('systemctl-fails')
  const back = s.run('Roll back', { BEFORE: 'abc123', DEFINITION: file, DEFINITION_BACKUP: backup })
  assert.notEqual(back.status, 0, back.out)
  assert.equal(readFileSync(s.file, 'utf8'), s.text, 'the original is back on disk')
  assert.match(back.out, /::error::Totem's service did not start\. Start it by hand: systemctl --user daemon-reload && systemctl --user restart com\.example\.totem/)
})

test('macOS: a probe agent that will not boot out counts as a refusal, and nothing is moved', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  s.run('Service helpers')
  s.flag('probe-bootout-fails')
  const r = s.run('Restart once nothing is running')
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /::warning::launchd refused a bootstrap\/bootout probe from the runner/)
  assert.match(r.out, new RegExp(`::warning::launchd booted in the probe agent (com\\.totem\\.deploy-probe\\.\\d+\\.\\d+) but would not boot it out\\. Remove it by hand: launchctl bootout gui/${process.getuid()}/com\\.totem\\.deploy-probe\\.`))
  assert.equal(readFileSync(s.file, 'utf8'), s.text)
  assert.deepEqual(s.outputs(), {})
  assert.deepEqual(readdirSync(s.runnerTemp).filter((f) => f.includes('deploy-probe')), [], 'its plist is removed all the same')
  assert.ok(s.calls().some((l) => l.startsWith('kickstart -k')), s.calls().join('\n'))
})

test('macOS: a job that is not loaded does not end the step in the wait for idle', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  s.run('Service helpers')
  rmSync(join(s.state, 'loaded'))
  const r = s.run('Restart once nothing is running')
  // Past the wait: the step goes on to ask how the job starts.
  assert.ok(s.calls().filter((l) => l.startsWith('print')).length >= 2, `${s.calls().join('\n')}\n${r.out}`)
  // And a job that is not loaded fails with how to load it, never launchctl's bare error.
  const notLoaded = new RegExp(`::error::Totem's launchd job is not loaded\\. Load it by hand: launchctl bootstrap gui/${process.getuid()} ~/Library/LaunchAgents/com\\.example\\.totem\\.plist && launchctl kickstart gui/${process.getuid()}/com\\.example\\.totem`)
  assert.notEqual(r.status, 0, r.out)
  assert.match(r.out, notLoaded)
  assert.ok(!s.calls().some((l) => l.startsWith('kickstart')), s.calls().join('\n'))
  // The rollback of a run that moved nothing says the same.
  s.resetCalls()
  const back = s.run('Roll back', { BEFORE: 'abc123', DEFINITION: '', DEFINITION_BACKUP: '' })
  assert.notEqual(back.status, 0, back.out)
  assert.match(back.out, notLoaded)
  assert.ok(!s.calls().some((l) => l.startsWith('kickstart')), s.calls().join('\n'))
})

// Root reads a file whatever its mode, so the put-back would not fail.
test('a rollback whose put-back fails still loads the job, and says so', { skip: process.getuid?.() === 0 && 'root reads any file' }, (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  s.run('Service helpers')
  assert.equal(s.run('Restart once nothing is running').status, 0)
  const { file, backup } = s.outputs()
  chmodSync(backup, 0o000)
  s.resetCalls()
  let back
  try {
    back = s.run('Roll back', { BEFORE: 'abc123', DEFINITION: file, DEFINITION_BACKUP: backup })
  } finally {
    chmodSync(backup, 0o600)
  }
  assert.match(back.out, /::error::Could not put .* back over /)
  assert.ok(s.calls().some((l) => l.startsWith('bootstrap')), s.calls().join('\n'))
  assert.ok(existsSync(join(s.state, 'loaded')), 'the job is loaded')
})

test('macOS: a rollback whose bootout leaves the old job loaded fails the step', (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  s.run('Service helpers')
  assert.equal(s.run('Restart once nothing is running').status, 0)
  const { file, backup } = s.outputs()
  s.flag('bootout-sticks')
  const back = s.run('Roll back', { BEFORE: 'abc123', DEFINITION: file, DEFINITION_BACKUP: backup })
  assert.notEqual(back.status, 0, `the job still runs the moved plist, never a green rollback\n${back.out}`)
  assert.equal(readFileSync(s.file, 'utf8'), s.text, 'the original is back on disk')
  // The job still loaded is restarted on the old code, and the log says what to do.
  assert.ok(s.calls().includes(`kickstart -k gui/${process.getuid()}/com.example.totem`), s.calls().join('\n'))
  assert.match(back.out, new RegExp(`::error::The rollback could not reload ${s.file.replace(/[.]/g, '\\.')}; .*Reload it by hand: launchctl bootout gui/${process.getuid()}/com\\.example\\.totem`))
})

test('Linux: a rollback that cannot reload says how, after its own try', (t) => {
  const unit = readFileSync(join(REPO, 'assistant-bridge.service'), 'utf8').replace('--env-file=.env bridge.ts', '--env-file=.env bridge.mjs').replace('WorkingDirectory=%h/projects/totem', 'WorkingDirectory=__CHECKOUT__')
  const s = setUp(t, { os: 'Linux', definition: unit })
  s.run('Service helpers')
  assert.equal(s.run('Restart once nothing is running').status, 0)
  const { file, backup } = s.outputs()
  s.flag('systemctl-fails')
  const back = s.run('Roll back', { BEFORE: 'abc123', DEFINITION: file, DEFINITION_BACKUP: backup })
  assert.notEqual(back.status, 0, back.out)
  assert.match(back.out, /::error::The rollback could not reload .*Reload it by hand: systemctl --user daemon-reload && systemctl --user restart com\.example\.totem/)
})

test('macOS: a cancel between the bootout and the bootstrap loads the job again on the way out', async (t) => {
  const s = setUp(t, { os: 'Darwin', definition: PLIST })
  s.run('Service helpers')
  s.flag('bootstrap-hangs')
  const child = s.start('Restart once nothing is running')
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)))
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL') } catch {} })
  const deadline = Date.now() + 30_000
  while (!existsSync(join(s.state, 'hanging'))) {
    assert.ok(Date.now() < deadline, `the bootstrap never started\n${out}`)
    await new Promise((r) => setTimeout(r, 20))
  }
  assert.ok(!existsSync(join(s.state, 'loaded')), 'booted out, not yet back in')
  // The runner's cancel: a signal to the step's whole process group.
  process.kill(-child.pid, 'SIGTERM')
  assert.equal(await exited, 1, out)
  assert.ok(existsSync(join(s.state, 'loaded')), `the job is loaded again\n${s.calls().join('\n')}\n${out}`)
  assert.ok(s.calls().at(-1).startsWith('kickstart gui/'), s.calls().join('\n'))
})
