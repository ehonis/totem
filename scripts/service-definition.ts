// Moves the service definition that starts this bridge (a launchd plist, a systemd
// --user unit) from the old bridge.mjs name to bridge.ts (#419).
//
// bridge.mjs was a link to bridge.ts until #420 deleted it, so a definition still on it
// starts nothing on a checkout from #420 on. The edit is checked:
// it changes one argument and refuses anything it does not recognise, rather than
// guessing (an install's definition is the owner's file). The original is copied
// outside LaunchAgents (launchd loads every plist there) and outside the checkout, so a
// rollback can put it back.
//
// Used by .github/workflows/deploy.yml (the CLI below), by scripts/service-entry-check.ts
// (the build's first step) and by the Deploy Totem job in
// bridge.ts (moveServiceForDeploy). Neither reloads anything here: launchd and systemd
// run the definition they loaded, so the caller reloads, and judges "already moved"
// from what is loaded (`launchctl print`, `systemctl show`), not from the file.
import { chmod, copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { isEntry } from './is-entry.ts'

export type DefinitionKind = 'launchd' | 'systemd'
export type MovePlan =
  | { status: 'moved', text: string, from: string, to: string }
  | { status: 'already', entry: string }
  | { status: 'refused', reason: string }

const OLD_ENTRY = 'bridge.mjs'
const NEW_ENTRY = 'bridge.ts'

const isOld = (arg: string) => arg === OLD_ENTRY || arg.endsWith(`/${OLD_ENTRY}`)
const isNew = (arg: string) => arg === NEW_ENTRY || arg.endsWith(`/${NEW_ENTRY}`)
const renamed = (arg: string) => `${arg.slice(0, -OLD_ENTRY.length)}${NEW_ENTRY}`

function choose(args: string[]): { status: 'old', index: number } | { status: 'already', entry: string } | { status: 'refused', reason: string } {
  const old = args.flatMap((a, i) => (isOld(a) ? [i] : []))
  const now = args.filter(isNew)
  if (old.length > 1) return { status: 'refused', reason: `it names ${OLD_ENTRY} ${old.length} times` }
  if (old.length === 1 && now.length) return { status: 'refused', reason: `it names both ${OLD_ENTRY} and ${NEW_ENTRY}` }
  if (old.length === 1) return { status: 'old', index: old[0] }
  if (now.length === 1) return { status: 'already', entry: now[0] }
  if (now.length > 1) return { status: 'refused', reason: `it names ${NEW_ENTRY} ${now.length} times` }
  return { status: 'refused', reason: `it names neither ${OLD_ENTRY} nor ${NEW_ENTRY}` }
}

/** The plist with ProgramArguments' bridge.mjs changed to bridge.ts, or why not. */
export function planLaunchdMove(text: string): MovePlan {
  const blocks = [...text.matchAll(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/g)]
  if (blocks.length !== 1) return { status: 'refused', reason: `it has ${blocks.length} ProgramArguments arrays, not one` }
  if ((text.match(/<key>ProgramArguments<\/key>/g) || []).length !== 1) return { status: 'refused', reason: 'its ProgramArguments is not a plain array' }
  if ((text.match(/<key>Program<\/key>/g) || []).length) return { status: 'refused', reason: 'it sets Program as well as ProgramArguments' }
  const block = blocks[0]
  const inner = block[1]
  // Only <string> elements, as launchd requires; anything else is not a shape this knows.
  if (inner.replace(/<string>[^<]*<\/string>/g, '').trim()) return { status: 'refused', reason: 'its ProgramArguments holds something other than strings' }
  const strings = [...inner.matchAll(/<string>([^<]*)<\/string>/g)]
  const pick = choose(strings.map((m) => m[1]))
  if (pick.status !== 'old') return pick
  const target = strings[pick.index]
  const start = block.index + block[0].indexOf(inner) + target.index
  const from = target[1]
  const to = renamed(from)
  const next = `${text.slice(0, start)}<string>${to}</string>${text.slice(start + target[0].length)}`
  return { status: 'moved', text: next, from, to }
}

/** The unit with ExecStart's bridge.mjs changed to bridge.ts, or why not. */
export function planSystemdMove(text: string): MovePlan {
  const lines = text.split('\n')
  const exec = lines.flatMap((line, i) => (/^\s*ExecStart\s*=/.test(line) ? [i] : []))
  if (exec.length !== 1) return { status: 'refused', reason: `it has ${exec.length} ExecStart lines, not one` }
  const line = lines[exec[0]]
  if (/\\\s*$/.test(line)) return { status: 'refused', reason: 'its ExecStart continues onto another line' }
  if (/["']/.test(line)) return { status: 'refused', reason: 'its ExecStart quotes an argument' }
  const [, head, value] = /^(\s*ExecStart\s*=)(.*)$/.exec(line)
  // Split keeping the whitespace, so the line is put back exactly but for one token.
  const parts = value.split(/(\s+)/)
  const isToken = (p: string) => p !== '' && !/^\s+$/.test(p)
  const tokens = parts.filter(isToken)
  const pick = choose(tokens)
  if (pick.status !== 'old') return pick
  const from = tokens[pick.index]
  const to = renamed(from)
  let seen = -1
  lines[exec[0]] = head + parts.map((p) => (isToken(p) && ++seen === pick.index ? to : p)).join('')
  return { status: 'moved', text: lines.join('\n'), from, to }
}

export function planMove(kind: DefinitionKind, text: string): MovePlan {
  return kind === 'launchd' ? planLaunchdMove(text) : planSystemdMove(text)
}

/** Where backups go: outside LaunchAgents, outside the checkout. */
export function defaultBackupDir(env: NodeJS.ProcessEnv = process.env) {
  const state = env.XDG_STATE_HOME || join(env.HOME || homedir(), '.local', 'state')
  return join(state, 'totem', 'service-backups')
}

export type MoveResult =
  | { status: 'moved', file: string, backup: string, from: string, to: string }
  | { status: 'already', file: string, entry: string }
  | { status: 'refused', file: string, reason: string }

/**
 * Checked edit of one definition file: backed up, then replaced atomically with the
 * same mode. `dropIns` are systemd drop-in files; one that names bridge.mjs would keep
 * running it whatever the unit says, so it refuses.
 */
export async function moveDefinitionFile(file: string, kind: DefinitionKind, { backupDir = defaultBackupDir(), dropIns = [] as string[], now = new Date(), checkout = '' } = {}): Promise<MoveResult> {
  let text: string
  try { text = await readFile(file, 'utf8') } catch (e) { return { status: 'refused', file, reason: `it could not be read (${e?.code || e})` } }
  for (const dropIn of dropIns) {
    let body = ''
    // One that cannot be read may set how it starts: refused, never skipped.
    try { body = await readFile(dropIn, 'utf8') } catch (e) { return { status: 'refused', file, reason: `the drop-in ${dropIn} could not be read (${e?.code || e})` } }
    if (body.includes(OLD_ENTRY) || /^\s*ExecStart\s*=/m.test(body)) return { status: 'refused', file, reason: `the drop-in ${dropIn} sets how it starts` }
  }
  const plan = planMove(kind, text)
  if (plan.status === 'refused') return { status: 'refused', file, reason: plan.reason }
  if (plan.status === 'already') return { status: 'already', file, entry: plan.entry }
  // A unit linked from the checkout would be edited in place, leaving the checkout
  // dirty and every later deploy refused. One already on bridge.ts (above) needs only
  // the reload.
  if (checkout) {
    const real = (p: string) => { try { return realpathSync(p) } catch { return resolve(p) } }
    const rel = relative(real(checkout), real(file))
    if (!rel.startsWith('..') && !isAbsolute(rel)) return { status: 'refused', file, reason: `it is ${rel} in the checkout, which an edit would leave changed` }
  }
  // Any failure from here leaves the definition as it was (the write is a rename, its
  // last step) and is a refusal, so a caller never mistakes it for "nothing to say".
  let backup = ''
  try {
    const { mode } = await stat(file)
    await mkdir(backupDir, { recursive: true, mode: 0o700 })
    backup = join(backupDir, `${basename(file)}.${now.toISOString().replace(/[:.]/g, '-')}.bak`)
    await copyFile(file, backup)
    await writeAtomic(file, plan.text, mode)
  } catch (e) {
    if (backup) await rm(backup, { force: true }).catch(() => {})
    return { status: 'refused', file, reason: `it could not be changed (${e?.code || e?.message || e}); it was left as it was` }
  }
  return { status: 'moved', file, backup, from: plan.from, to: plan.to }
}

/** Put a backup back over the definition, atomically. */
export async function restoreDefinitionFile(file: string, backup: string) {
  const text = await readFile(backup, 'utf8')
  let mode = 0o644
  try { ({ mode } = await stat(file)) } catch {}
  await writeAtomic(file, text, mode)
}

async function writeAtomic(file: string, text: string, mode: number) {
  const tmp = join(dirname(file), `.${basename(file)}.${process.pid}.tmp`)
  try {
    await writeFile(tmp, text, { mode: mode & 0o7777 })
    await chmod(tmp, mode & 0o7777)
    await rename(tmp, file)
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}

export type LoadedDefinition = { args: string[], workingDirectory: string, file: string, dropIns: string[] }

/** What `launchctl print <domain>/<label>` says launchd loaded. */
export function parseLaunchctlPrint(text: string): LoadedDefinition | null {
  const s = String(text || '')
  const args = /^\s*arguments = \{\n([\s\S]*?)^\s*\}/m.exec(s)
  if (!args) return null
  return {
    args: args[1].split('\n').map((l) => l.trim()).filter(Boolean),
    workingDirectory: /^\s*working directory = (.+)$/m.exec(s)?.[1].trim() || '',
    file: /^\s*path = (.+)$/m.exec(s)?.[1].trim() || '',
    dropIns: [],
  }
}

/** What `systemctl --user show --property=ExecStart,WorkingDirectory,FragmentPath,DropInPaths <unit>` says. */
export function parseSystemctlShow(text: string): LoadedDefinition | null {
  const props: Record<string, string> = {}
  for (const line of String(text || '').split('\n')) {
    const at = line.indexOf('=')
    if (at > 0 && !(line.slice(0, at) in props)) props[line.slice(0, at)] = line.slice(at + 1)
  }
  const argv = /argv\[\]=(.*?) ;/.exec(props.ExecStart || '')
  if (!argv) return null
  return {
    args: argv[1].trim().split(/\s+/).filter(Boolean),
    workingDirectory: (props.WorkingDirectory || '').replace(/^!/, ''),
    file: props.FragmentPath || '',
    dropIns: (props.DropInPaths || '').split(/\s+/).filter(Boolean),
  }
}

/**
 * What the service has loaded, when this process is its main process, else null. This
 * process being the service, an answer that does not parse is a failure (the caller
 * then judges by the file it was started with), never "not the service".
 */
export async function loadedDefinition(kind: 'launchd' | 'systemd', { isService, read }: { isService: () => Promise<boolean>, read: () => Promise<string> }): Promise<LoadedDefinition | null> {
  if (!(await isService())) return null
  const def = kind === 'launchd' ? parseLaunchctlPrint(await read()) : parseSystemctlShow(await read())
  if (!def) throw new Error('its definition did not parse')
  return def
}

/** The argument naming bridge.mjs or bridge.ts, or null. */
export function loadedEntry(def: LoadedDefinition | null): string | null {
  if (!def) return null
  const hits = def.args.filter((a) => isOld(a) || isNew(a))
  return hits.length === 1 ? hits[0] : null
}

/** The loaded entry as a path inside `checkout` (`bridge.mjs`), or null when it runs from elsewhere. */
export function entryInCheckout(def: LoadedDefinition | null, checkout: string): string | null {
  const entry = loadedEntry(def)
  if (!entry) return null
  const abs = isAbsolute(entry) ? entry : resolve(def.workingDirectory || '/', entry)
  const real = (p: string) => { try { return realpathSync(p) } catch { return p } }
  const rel = relative(real(checkout), join(real(dirname(abs)), basename(abs)))
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : null
}

/** The entry this process was started with (`process.argv[1]`) as a path in `checkout`, or null. */
export function startedEntry(argv1: string | undefined, checkout: string): string | null {
  if (!argv1) return null
  return entryInCheckout({ args: [resolve(argv1)], workingDirectory: '/', file: '', dropIns: [] }, checkout)
}

export type DeployDeps = {
  kind: DefinitionKind,
  /** The loaded definition, or null when this process is not the service's main process; throws when it is but the definition could not be read. */
  loaded: () => Promise<LoadedDefinition | null>,
  /** What this process was started with (`startedEntry`): the answer when the definition cannot be read. */
  started: string | null,
  checkout: string,
  exists: (path: string) => boolean,
  move: (file: string, dropIns: string[]) => Promise<MoveResult>,
  reload: () => Promise<void>,
  restore: (file: string, backup: string) => Promise<void>,
  log?: (line: string) => void,
}

/**
 * The Deploy Totem job's step before it pulls: what the service will run after the
 * restart (a path in the checkout, or null when that cannot be said), and a note for
 * the run's report. On systemd a unit still on bridge.mjs is moved to bridge.ts and
 * reloaded (daemon-reload restarts nothing; the job's own restart then starts
 * bridge.ts). On launchd nothing is changed: reloading a plist means booting the job
 * out, which would stop this process before it could load it again, so the deploy
 * workflow or the owner moves it.
 */
export async function moveServiceForDeploy(deps: DeployDeps): Promise<{ entry: string | null, note: string | null }> {
  let def: LoadedDefinition | null
  try { def = await deps.loaded() } catch (e) {
    // Fail closed: judged by the file this process runs, so the job still refuses a
    // pull that deletes it.
    return { entry: deps.started, note: `could not read how the service starts (${e?.message || e}); judged by ${deps.started || 'nothing'}, the file this process runs` }
  }
  if (!def) return { entry: null, note: null }
  const entry = entryInCheckout(def, deps.checkout)
  // This process is the service, but its definition names neither file in this
  // checkout or both: judged by the file this process runs, so the guard stays closed.
  if (!entry) return { entry: deps.started, note: `could not tell which file the service starts; judged by ${deps.started || 'nothing'}, the file this process runs` }
  if (deps.kind !== 'systemd' || entry !== OLD_ENTRY || !deps.exists(join(deps.checkout, NEW_ENTRY)) || !def.file) return { entry, note: null }
  let result: MoveResult
  try { result = await deps.move(def.file, def.dropIns) } catch (e) {
    return { entry, note: `left the service on ${OLD_ENTRY}: its definition could not be changed (${e?.message || e})` }
  }
  if (result.status === 'refused') return { entry, note: `left the service on ${OLD_ENTRY}: ${result.reason}` }
  if (result.status === 'already') {
    // The file says bridge.ts but systemd still runs bridge.mjs: it was never reloaded.
    try { await deps.reload() } catch (e) { return { entry, note: `the service file names ${NEW_ENTRY} but systemd could not reload it (${e?.message || e})` } }
    return { entry: NEW_ENTRY, note: `reloaded the service, whose file already named ${NEW_ENTRY}` }
  }
  try {
    await deps.reload()
  } catch (e) {
    let restored = ''
    try { await deps.restore(result.file, result.backup) } catch (r) { restored = `; putting the original back failed too (${r?.message || r}), it is ${result.backup}` }
    try { await deps.reload() } catch {}
    return { entry, note: `left the service on ${OLD_ENTRY}: systemd could not reload the moved unit (${e?.message || e})${restored}` }
  }
  deps.log?.(`moved ${result.file} to ${NEW_ENTRY}; the original is ${result.backup}`)
  return { entry: NEW_ENTRY, note: `moved the service to ${NEW_ENTRY} (the original is in ${dirname(result.backup)})` }
}

// CLI, for deploy.yml (which runs this from the tree it just pulled):
//   node scripts/service-definition.ts move --kind launchd|systemd --file <path> [--backup-dir <dir>] [--drop-ins "<paths>"] [--checkout <dir>]
//   node scripts/service-definition.ts loaded --kind launchd|systemd --checkout <dir>   (launchctl print / systemctl show on stdin)
// `move` prints one line of JSON (status, backup, reason) and exits 0 even when it refuses;
// `loaded` prints one line of JSON: the loaded entry as a path in the checkout (or ""),
// the definition file and any systemd drop-ins.
async function main(argv: string[]) {
  const [cmd, ...rest] = argv
  const opt = (name: string) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined }
  const kind = opt('kind')
  if (kind !== 'launchd' && kind !== 'systemd') throw new Error('--kind launchd|systemd is required')
  if (cmd === 'move') {
    const file = opt('file')
    if (!file) throw new Error('--file is required')
    const result = await moveDefinitionFile(file, kind, {
      backupDir: opt('backup-dir') || defaultBackupDir(),
      dropIns: (opt('drop-ins') || '').split(/\s+/).filter(Boolean),
      checkout: opt('checkout') || '',
    })
    process.stdout.write(`${JSON.stringify(result)}\n`)
    return
  }
  if (cmd === 'loaded') {
    const checkout = opt('checkout')
    if (!checkout) throw new Error('--checkout is required')
    const chunks: Buffer[] = []
    for await (const c of process.stdin) chunks.push(c as Buffer)
    const text = Buffer.concat(chunks).toString('utf8')
    const def = kind === 'launchd' ? parseLaunchctlPrint(text) : parseSystemctlShow(text)
    process.stdout.write(`${JSON.stringify({ entry: entryInCheckout(def, checkout) || '', file: def?.file || '', dropIns: (def?.dropIns || []).join(' ') })}\n`)
    return
  }
  throw new Error(`unknown command ${cmd || '(none)'}: move or loaded`)
}

if (isEntry(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(`service-definition: ${e?.message || e}`); process.exit(1) })
}
