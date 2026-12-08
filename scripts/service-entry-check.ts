// The first step of `pnpm run build`: stops a Deploy Totem job from before #419
// restarting the service into bridge.mjs, which #420 deleted.
//
// That job (bridge.ts before #434) pulls, runs this tree's `pnpm run build`, and
// restarts the service only if the build succeeds. It has no look at what the
// service starts, so on an install whose unit or plist still names bridge.mjs it
// would fast-forward past #419 straight to a tree without that file and restart
// into nothing. The build is the one step of the new tree that old job runs, so
// the check sits here:
//
// - Only when this build runs inside the service itself (the service's main pid is
//   an ancestor of this process, as restartBridgeSoon checks), the definition it
//   loaded starts bridge.mjs from this checkout, and the checkout has no bridge.mjs.
//   Everywhere else (CI, Docker, a terminal, deploy.yml's runner, the current
//   Deploy Totem, which moves the unit before it pulls) it prints nothing and exits 0,
//   and so does a failed query for the service's pid.
// - The service, but its definition cannot be read: judged by the command line its
//   main process was started with (/proc on Linux, ps on macOS). When that cannot be
//   read either, the build fails: nothing then says the restart is safe.
// - systemd: the unit is moved to bridge.ts and reloaded (moveServiceForDeploy, as
//   the current Deploy Totem does), so the job's restart starts bridge.ts.
// - launchd: a plist cannot be reloaded from inside its own job, so the build fails
//   with the fix, the job stops before its restart, and the running bridge keeps
//   serving until the owner moves the plist.
//
//   node scripts/service-entry-check.ts
import { existsSync, readFileSync, readlinkSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { isEntry } from './is-entry.ts'
import { descendants } from './kill-tree.ts'
import { serviceTarget, pidCommand, parsePid, definitionCommand, serviceName } from './service-manager.ts'
import { entryInCheckout, loadedDefinition, moveDefinitionFile, moveServiceForDeploy, restoreDefinitionFile } from './service-definition.ts'
import type { LoadedDefinition } from './service-definition.ts'

const CHECKOUT = dirname(import.meta.dirname)
const OLD_ENTRY = 'bridge.mjs'

type Target = NonNullable<ReturnType<typeof serviceTarget>>
type Proc = { args: string[], cwd: string, line?: string }

export type CheckDeps = {
  checkout: string,
  target: Target | null,
  /** Runs a command and resolves its stdout; rejects when it fails. */
  run: (cmd: string, args: string[]) => Promise<string>,
  /** Whether `pid` is an ancestor of this process. */
  isAncestor: (pid: number) => boolean,
  /**
   * The arguments and working directory process `pid` was started with, or null when
   * they cannot be read. `line` is ps's whole command line where the arguments had to
   * be split from it (macOS), so a path with a space in it can still be matched.
   */
  processOf: (pid: number) => Promise<Proc | null>,
  exists: (path: string) => boolean,
  log: (line: string) => void,
}

/** `ok` with an optional note to print, or `refuse` with what the owner must do. */
export async function checkServiceEntry(deps: CheckDeps): Promise<{ ok: true, note: string | null } | { ok: false, reason: string }> {
  const { target, checkout } = deps
  if (!target || deps.exists(join(checkout, OLD_ENTRY))) return { ok: true, note: null }
  const kind = target.kind === 'launchd' ? 'launchd' : 'systemd'
  const [pidCmd, pidArgs] = pidCommand(target) as [string, string[]]
  const pid = parsePid(target, await deps.run(pidCmd, pidArgs).catch(() => ''))
  // Not the service (or its pid cannot be had): nothing here restarts it.
  if (!(pid > 0 && deps.isAncestor(pid))) return { ok: true, note: null }
  // What the service's main process was started with: the answer when its
  // definition cannot be read or names neither file. undefined is unknown.
  const started = startedByProcess(await deps.processOf(pid).catch(() => null), checkout)
  const name = serviceName(target)
  let def: LoadedDefinition | null = null
  let unreadable: string | null = null
  const result = await moveServiceForDeploy({
    kind,
    checkout,
    started: started ?? null,
    loaded: async () => {
      try {
        def = await loadedDefinition(kind, {
          isService: async () => true,
          read: () => { const [cmd, args] = definitionCommand(target) as [string, string[]]; return deps.run(cmd, args) },
        })
        return def
      } catch (e) { unreadable = String(e?.message || e); throw e }
    },
    exists: deps.exists,
    move: (file, dropIns) => moveDefinitionFile(file, 'systemd', { dropIns, checkout }),
    reload: async () => { await deps.run('systemctl', ['--user', 'daemon-reload']) },
    restore: restoreDefinitionFile,
    log: deps.log,
  })
  // Neither the definition nor the process says what the restart starts. This may be
  // another service (deploy.yml's runner is a launchd job too), so it is named as the
  // one this build runs under, not as Totem's.
  if (unreadable !== null && started === undefined) {
    return {
      ok: false,
      reason: `The service this build runs under (${name}) could not be read: not its definition (${unreadable}), and not its main process's command line. So a restart into the deleted ${OLD_ENTRY} (#420) cannot be ruled out. Check that it starts bridge.ts, then run pnpm run build in ${checkout} and restart it. The build stops here so the service is not restarted; the running bridge keeps serving until then.`,
    }
  }
  // moveServiceForDeploy's notes for these two cases speak for the process that runs
  // it; here that is the build, and the answer came from the service's main process.
  const byProcess = `judged by its main process's command line, which runs ${started}`
  const note = unreadable !== null
    ? `could not read how ${name} starts (${unreadable}); ${byProcess}`
    : def && !entryInCheckout(def, checkout) && started
      ? `${name}'s definition names neither ${OLD_ENTRY} nor bridge.ts in this checkout; ${byProcess}`
      : result.note
  // A note only for a unit this moved or reloaded, or judged by its process: another
  // service this build runs under says nothing.
  if (result.entry !== OLD_ENTRY) return { ok: true, note: result.entry ? note : null }
  const file = (def as LoadedDefinition | null)?.file || ''
  const how = target.kind === 'launchd'
    ? `Change ${OLD_ENTRY} to bridge.ts in ${file || '<the plist>'}, run pnpm run build in ${checkout}, then reload it: launchctl bootout ${target.domain}/${target.label}; launchctl bootstrap ${target.domain} ${file || '<the plist>'}.`
    : `Change ${OLD_ENTRY} to bridge.ts on the ExecStart line of ${file || 'its unit'}, then: cd ${checkout} && pnpm run build && systemctl --user daemon-reload && systemctl --user restart ${name}.`
  return {
    ok: false,
    reason: `${name} still starts ${OLD_ENTRY}, which this version of Totem no longer has (#420)`
      + `${note ? ` (${note})` : ''}. ${how} The build stops here so the service is not restarted into a missing file; the running bridge keeps serving until then.`,
  }
}

/**
 * The entry the service's main process runs, as a path in `checkout`: `bridge.mjs`,
 * `bridge.ts`, null for neither (it runs something else, or from another checkout),
 * or undefined when that cannot be told: the process unread, a relative entry with no
 * working directory, or arguments split from a line where a space in a path left a
 * fragment (`Apps/totem/bridge.mjs` from `/Users/owner/My Apps/totem/bridge.mjs`).
 */
export function startedByProcess(proc: Proc | null, checkout: string): string | null | undefined {
  if (!proc) return undefined
  const isEntryArg = (a: string) => /(^|\/)bridge\.(mjs|ts)$/.test(a)
  const inCheckout = (arg: string) => (!arg.startsWith('/') && !proc.cwd)
    ? undefined
    : entryInCheckout({ args: [arg], workingDirectory: proc.cwd, file: '', dropIns: [] }, checkout)
  if (proc.line) {
    // The arguments were split from ps's line at every space, so a path with a space
    // in it is in pieces: rejoin each entry with the pieces before it and look for
    // this checkout's entry among them.
    for (let i = 0; i < proc.args.length; i++) {
      if (!isEntryArg(proc.args[i])) continue
      for (let j = i; j >= 0; j--) {
        const hit = inCheckout(proc.args.slice(j, i + 1).join(' '))
        if (hit === 'bridge.mjs' || hit === 'bridge.ts') return hit
      }
    }
  }
  const entries = proc.args.filter(isEntryArg)
  if (entries.length !== 1) return null
  const entry = inCheckout(entries[0])
  // Anything but the two names is a path that came out wrong (the piece of a spaced
  // path, resolved): unknown.
  return entry === undefined || entry === null || entry === 'bridge.mjs' || entry === 'bridge.ts' ? entry : undefined
}

/** The arguments and working directory of process `pid`: /proc on Linux, ps and lsof on macOS. */
export async function processOf(pid: number, run: CheckDeps['run'], platform = process.platform): Promise<Proc | null> {
  if (platform === 'linux') {
    const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)
    let cwd = ''
    try { cwd = readlinkSync(`/proc/${pid}/cwd`) } catch {}
    return args.length ? { args, cwd } : null
  }
  // ps joins the arguments with spaces, so a path with a space in it splits into
  // fragments; the whole line goes along for startedByProcess to match instead.
  const line = (await run('ps', ['-o', 'args=', '-p', String(pid)])).trim()
  const args = line.split(/\s+/).filter(Boolean)
  const cwd = (await run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']).catch(() => '')).split('\n').find((l) => l.startsWith('n'))?.slice(1) || ''
  return args.length ? { args, cwd, line } : null
}

const runCommand = (cmd: string, args: string[]) => new Promise<string>((resolve, reject) => {
  execFile(cmd, args, { timeout: 10_000, encoding: 'utf8' }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))))
})

if (isEntry(import.meta.url)) {
  const result = await checkServiceEntry({
    checkout: CHECKOUT,
    target: serviceTarget(),
    run: runCommand,
    isAncestor: (pid) => pid !== process.pid && descendants(pid).includes(process.pid),
    processOf: (pid) => processOf(pid, runCommand),
    exists: existsSync,
    log: (line) => console.log(`service-entry-check: ${line}`),
  }).catch((e) => ({ ok: true as const, note: `skipped: ${e?.message || e}` }))
  if ('reason' in result) {
    console.error(`service-entry-check: ${result.reason}`)
    process.exit(1)
  }
  if (result.note) console.log(`service-entry-check: ${result.note}`)
}
