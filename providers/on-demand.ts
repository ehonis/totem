// providers/on-demand.ts — which connected apps a run may list on demand
// (mcp/registry/on-demand.ts has the two tools that stand in for one).
//
// Claude Code matches its own rules by the name in its list. With an app on demand, a deny rule
// on `resend__send-email` or a hook that watches it would see only `resend__call_tool`. So an
// app goes on demand only where nothing by name can be missed:
//   - a Claude Code run Totem starts, on this machine, on Full access. No permission is asked
//     there, so "Always allow" never comes up; what is switched off is handed to the gateway;
//   - with no launch argument but the few known to change no rule;
//   - for an app that no rule, hook, agent, skill or plugin of Claude's own config could tell
//     apart from its tools. What cannot be read or understood counts as one that does.
// Anything else gets the full list, and every other CLI always does.
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { ON_DEMAND_ENV, type OnDemandRun } from '../mcp/registry/on-demand.ts'

/** The apps that start on demand: big ones (Resend and Neon have well over a hundred tools each), wanted now and then. */
const BIG_APPS = new Set(['resend', 'neon', 'stripe'])

/** Whether a manifest server is listed on demand: the owner's choice, else what its size suggests. */
export const isOnDemand = (id: string, server: any): boolean =>
  typeof server?.onDemand === 'boolean' ? server.onDemand : BIG_APPS.has(id)

// ---- What Claude's own config says about tools by name ------------------------

/** One config file as it was found; `text` is null when it is there but could not be read. */
export type RuleFile = { path: string; text: string | null }

/** Text that may name an app and patterns with a wildcard, or why the file may judge any tool. */
type Found = { text: string; patterns: string[] } | { why: string }

const UNREAD = 'a file that cannot be read'
const HOOK = 'a hook that may watch its tools'
const ELSEWHERE = 'a plugin that keeps parts elsewhere'
const WORKTREE = 'a linked git worktree, whose main checkout has settings too'
const COMPUTED = 'managed settings that a program makes'
const NAMED = 'a rule or setting that may name its tools'

const isMap = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v)
const list = (v: any): any[] => (Array.isArray(v) ? v : v == null ? [] : [v])
/** Every value under one of `keys`, at any depth. */
const under = (v: any, keys: string[]): any[] =>
  v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [...(keys.includes(k) ? [x] : []), ...under(x, keys)]) : []

// The hook events that are not about a tool call, or whose matcher is about something else
// (code.claude.com/docs/en/hooks → Matcher patterns). Any other event counts as one on tools.
const OTHER_EVENTS = new Set(`SessionStart SessionEnd Setup Notification SubagentStart SubagentStop PreCompact PostCompact PreModelSwitch
  PostModelSwitch ConfigChange CwdChanged DirectoryAdded FileChanged Stop StopFailure Interrupt InstructionsLoaded UserPromptSubmit
  UserPromptExpansion PreSkillShellCommand Elicitation ElicitationResult TeammateIdle TaskCreated TaskCompleted WorktreeCreate
  WorktreeRemove MessageDisplay`.split(/\s+/))

/** Whether a matcher is only a list of names like `Edit|Write`, which no MCP tool has. A regular expression never is. */
const builtInOnly = (matcher: unknown) => typeof matcher === 'string' && matcher.split(/[|,]/).every((name) => /^\s*[A-Z][A-Za-z]*\s*$/.test(name))

/** Whether hooks may see an MCP tool's call: every one does unless it is plainly about something else. */
const mayWatch = (hooks: any) => hooks != null && (!isMap(hooks)
  || Object.entries(hooks).some(([event, groups]) => !OTHER_EVENTS.has(event) && (!Array.isArray(groups) || !groups.every((g) => builtInOnly(g?.matcher)))))

// A setting that brings plugins from folders not read here.
const movesPlugins = (env: any) => Object.keys(env ?? {}).some((k) => /^CLAUDE_CODE_PLUGIN_\w*DIRS?$/.test(k))

function settingsRules(json: any): Found {
  const permissions = json.permissions ?? {}
  // A Full-access run would ask after all.
  if (permissions.disableBypassPermissionsMode || json.disableBypassPermissionsMode) return { why: 'Full access being switched off' }
  if (mayWatch(json.hooks)) return { why: HOOK }
  if (movesPlugins(json.env)) return { why: ELSEWHERE }
  if (json.policyHelper) return { why: COMPUTED }
  return { text: JSON.stringify(json), patterns: [...list(permissions.deny), ...list(permissions.ask)].map((r) => String(r).replace(/\(.*$/s, '')) }
}

// An agent's, a skill's or a command's file: its front matter says which tools it has, and may hold hooks.
function frontMatterRules(text: string): Found {
  const front = /^\s*---[^\S\n]*\n([\s\S]*?)(?:\n---|$)/.exec(text)?.[1] ?? ''
  if (/^\s*(["']?hooks["']?\s*:|\{)/m.test(front)) return { why: HOOK }
  // The value ends at the next key: empty lines and comments, even at the margin, are inside it.
  const tools = [...front.matchAll(/^["']?(?:tools|disallowed-?tools)["']?[ \t]*:([^\n]*(?:\n(?:[ \t\r#-][^\n]*)?(?=\n|$))*)/gim)].map((m) => m[1]).join('\n')
  return { text: tools, patterns: tools.split(/[\s,"'[\]]+/).filter((t) => t.includes('*')) }
}

function rulesIn({ path, text }: RuleFile): Found {
  if (text === null) return { why: UNREAD }
  if (path.endsWith('.md')) return frontMatterRules(text)
  if (basename(path) === '.git') return { why: WORKTREE }
  if (!text.trim()) return { text: '', patterns: [] }
  let json: any
  try { json = JSON.parse(text) } catch { return { why: UNREAD } }
  if (!isMap(json)) return { why: UNREAD }
  const parts = ['agents', 'commands', 'skills']
  switch (basename(path)) {
    case 'installed_plugins.json': return under(json, ['hooks', ...parts]).length ? { why: ELSEWHERE } : { text: '', patterns: [] }
    case 'plugin.json': if (parts.some((k) => k in json)) return { why: ELSEWHERE }; break
    // Beside `hooks` it can name code that stands before every tool call.
    case 'hooks.json': if (Object.keys(json).some((k) => !['hooks', 'description'].includes(k))) return { why: HOOK }
  }
  return settingsRules(json)
}

/** Whether a pattern may match some of the app's tools and not others, or not the ones that stand in. */
function tellsApart(pattern: string, app: string, gateways: string[]) {
  const at = pattern.search(/[*?]/)
  if (at < 0) return false
  const [fixed, rest] = [pattern.slice(0, at), pattern.slice(at)]
  return gateways.map((g) => `mcp__${g}__${app}__`).some((s) => fixed.startsWith(s) || (s.startsWith(fixed) && !/^\*+$/.test(rest)))
}

/** Why each of `apps` must be listed in full, by what Claude's own config says; one that may go on demand is left out. */
export function keptInFull(apps: string[], files: RuleFile[], gateways: string[]): Map<string, string> {
  const kept = new Map<string, string>()
  for (const file of files) {
    const found = rulesIn(file)
    for (const app of apps) {
      const why = 'why' in found ? found.why
        : new RegExp(`(?<![A-Za-z0-9])${app}(?![A-Za-z0-9])`, 'i').test(found.text) || found.patterns.some((p) => tellsApart(p, app, gateways)) ? NAMED : ''
      if (why && !kept.has(app)) kept.set(app, `${why} (${file.path})`)
    }
  }
  return kept
}

// ---- Where that config is ------------------------------------------------------

const missing = (e: any) => ['ENOENT', 'ENOTDIR'].includes(e?.code)

async function read(path: string): Promise<RuleFile[]> {
  try { return [{ path, text: await readFile(path, 'utf8') }] }
  catch (e) { return missing(e) ? [] : [{ path, text: null }] }
}

/** How many entries of agent and command folders one run's check reads: far above any real setup, a moment's work. */
export const MOST_ENTRIES = 5000
type Walk = { seen: Set<string>; entries: number }

/** The Markdown files of a folder and what is under it, links to folders included; each folder once. Past the bound, `top` counts as unreadable. */
async function readMarkdown(dir: string, walk: Walk, top = dir): Promise<RuleFile[]> {
  const tooMany = () => walk.entries > MOST_ENTRIES
  try {
    if (tooMany()) return [{ path: top, text: null }]
    const real = await realpath(dir)
    if (walk.seen.has(real)) return []
    walk.seen.add(real)
    const found = await readdir(dir, { withFileTypes: true })
    walk.entries += found.length
    if (tooMany()) return [{ path: top, text: null }]
    return (await Promise.all(found.map((e) => (e.name.endsWith('.md') ? read(join(dir, e.name)) : e.isDirectory() || e.isSymbolicLink() ? readMarkdown(join(dir, e.name), walk, top) : [])))).flat()
  } catch (e) { return missing(e) ? [] : [{ path: dir, text: null }] }
}

/** The paths in a folder. One that cannot be listed stands for itself, so reading in it fails too. */
async function inside(dir: string): Promise<string[]> {
  try { return (await readdir(dir)).map((name) => join(dir, name)) }
  catch (e) { return missing(e) ? [] : [dir] }
}

const upFrom = (dir: string): string[] => (dirname(dir) === dir ? [dir] : [dir, ...upFrom(dirname(dir))])
const all = async <T>(work: Promise<T[]>[]): Promise<T[]> => (await Promise.all(work)).flat()

/** The macOS profile an organization's settings may come in, for the machine or one user. Only that it is there: a plist is not read. */
async function profiles(system: string): Promise<RuleFile[]> {
  const top = join(system, 'Library', 'Managed Preferences')
  const found = await all([top, ...await inside(top)].map((d) => read(join(d, 'com.anthropic.claudecode.plist'))))
  return found.map(({ path }) => ({ path, text: null }))
}

/** The managed settings of one folder: its file, and the drop-ins Claude Code reads, which are not hidden and end in .json. */
async function managedSettings(dir: string): Promise<RuleFile[]> {
  const dropIns = join(dir, 'managed-settings.d')
  const paths = (await inside(dropIns)).filter((p) => p === dropIns || /^[^.].*\.json$/i.test(basename(p)))
  return all([join(dir, 'managed-settings.json'), ...paths].map(read))
}

/** A linked worktree's `.git` is a file, and Claude Code then reads settings.local.json from the main checkout. */
const linkedWorktree = async (dir: string): Promise<RuleFile[]> =>
  (await stat(join(dir, '.git')).then((s) => s.isFile(), () => false)) ? [{ path: join(dir, '.git'), text: '' }] : []

async function claudeFiles(env: NodeJS.ProcessEnv, cwd: string, system: string): Promise<RuleFile[]> {
  const home = env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude')
  const managed = [join(system, 'etc', 'claude-code'), join(system, 'Library', 'Application Support', 'ClaudeCode')]
  const dirs = [...new Set([home, ...[...upFrom(cwd), ...managed].map((d) => join(d, '.claude'))])]
  // What claude.ai synced is a folder deeper, one for each account.
  const synced = async (kind: string) => all((await inside(join(home, kind, 'synced'))).map(inside))
  const skills = [...await all(dirs.map((d) => inside(join(d, 'skills')))), ...await synced('skills')]
  const manifest = (d: string) => join(d, '.claude-plugin', 'plugin.json')

  const record = await read(join(home, 'plugins', 'installed_plugins.json'))
  let installed: any[]
  try { installed = record.flatMap((r) => Object.values(JSON.parse(r.text).plugins).flat()).map((p: any) => p.installPath) }
  catch { installed = [null] }
  if (!installed.every((p) => typeof p === 'string')) return [{ path: record[0].path, text: null }]
  // A skill's folder can be a plugin too. Each brings hooks, agents, skills and commands of its own.
  const plugins = [...installed, ...await synced('plugins'), ...await all(skills.map(async (d) => ((await read(manifest(d))).length ? [d] : [])))]
  skills.push(...plugins, ...await all(plugins.map((d) => inside(join(d, 'skills')))))

  const walk: Walk = { seen: new Set(), entries: 0 }
  return [...record, ...await all([
    ...dirs.flatMap((d) => [read(join(d, 'settings.json')), read(join(d, 'settings.local.json'))]),
    read(join(home, 'remote-settings.json')),
    ...managed.map(managedSettings), profiles(system), ...upFrom(cwd).map(linkedWorktree),
    ...plugins.flatMap((d) => [read(manifest(d)), read(join(d, 'hooks', 'hooks.json'))]),
    ...[...dirs, ...plugins].flatMap((d) => [readMarkdown(join(d, 'agents'), walk), readMarkdown(join(d, 'commands'), walk)]),
    ...skills.map((d) => read(join(d, 'SKILL.md'))),
  ])]
}

// The launch arguments known to bring no rule, hook or tool: these alone, and these with a value.
const PLAIN_FLAGS = ['--verbose', '--chrome', '--no-chrome']
const VALUE_FLAGS = ['--model', '--fallback-model', '--effort']

/** The first launch argument that is not one of those, by its name alone. */
function oddArgument(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const [flag, ...value] = args[i].split('=')
    if (PLAIN_FLAGS.includes(args[i])) continue
    if (!VALUE_FLAGS.includes(flag) || (!value.length && (args[++i] ?? '-').startsWith('-'))) return /^--?[\w-]+/.exec(flag)?.[0] ?? 'a bare word'
  }
}

const told = new Set<string>()

/**
 * The environment that tells a Claude Code run's gateway which apps to list on demand; empty for
 * the full list. `servers`: the manifest's. `env`: the CLI's own. `off`: the run's deny rules, as
 * Claude Code spells them. `log` hears once why an app keeps its full list. `system`: where the
 * machine's managed settings are looked for, elsewhere only in tests.
 */
export async function onDemandEnv({ access, servers, launchArgs = [], env, cwd, off, gateways, log = () => {}, system = '/' }: {
  access: string | null; servers: Record<string, any>; launchArgs?: string[]
  env: NodeJS.ProcessEnv; cwd: string; off: string[]; gateways: string[]; log?: (line: string) => void; system?: string
}): Promise<Record<string, string>> {
  if (access !== 'full') return {}
  const wanted = Object.entries(servers).filter(([id, s]) => s?.enabled !== false && !s?.route && isOnDemand(id, s)).map(([id]) => id)
  if (!wanted.length) return {}
  const odd = oddArgument(launchArgs)
  const everyApp = odd ? `the launch argument ${odd}` : movesPlugins(env) ? `${ELSEWHERE} (CLAUDE_CODE_PLUGIN_… in its environment)` : ''
  const kept = everyApp ? new Map(wanted.map((app) => [app, everyApp])) : keptInFull(wanted, await claudeFiles(env, cwd, system), gateways)
  for (const why of new Set(kept.values())) {
    const line = `${wanted.filter((app) => kept.get(app) === why).join(', ')}: every tool is listed, because of ${why}`
    if (!told.has(line)) { told.add(line); log(line) }
  }
  const apps = wanted.filter((app) => !kept.has(app))
  if (!apps.length) return {}
  const listed = off.map((rule) => gateways.reduce((name, g) => name.replace(`mcp__${g}__`, ''), rule))
  const run: OnDemandRun = { apps, off: listed.filter((name) => apps.some((app) => name.startsWith(`${app}__`))) }
  return { [ON_DEMAND_ENV]: JSON.stringify(run) }
}
