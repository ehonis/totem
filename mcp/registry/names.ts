// mcp/registry/names.ts — one tool, one name (docs/totem-mcp-server.md → Names).
//
// A tool is listed as `<app>__<verb>[_<object>]`. The names Totem's own tools had before
// (#550) are still accepted, never listed: `OLD_NAMES` below, exact strings only. Another
// server's tool loses a repeat of its server's id (`helpdesk__helpdesk_search_tickets` is
// `helpdesk__search_tickets`) and is cut if a CLI could not take its length.
//
// Whoever takes a name from outside turns it into the current one first, once (the gateway's
// `canonicalName`, `currentName` for /mcp), and hands on only that. Nothing after that edge
// knows an old name, so a place that forgot to ask refuses the call.
import { createHash } from 'node:crypto'
import { FAMILIES, gatewayToolName, toolNamed } from './index.ts'

/** The gateway's id in every CLI's config, and so the server part of `mcp__totem-gateway__<tool>`. */
export const GATEWAY_ID = 'totem-gateway'
const PREFIX = `mcp__${GATEWAY_ID}__`
// `mcp__totem-gateway__` and the name together stay under 64 characters.
const LONGEST = 63 - PREFIX.length

/** Each renamed tool: its old /mcp name, its old gateway name, its /mcp name now. */
export const OLD_NAMES = [
  ['totem_get_tasks', 'tasks__get_tasks', 'totem_tasks_list'],
  ['totem_get_projects', 'tasks__get_projects', 'totem_tasks_list_folders'],
  ['totem_create_task', 'tasks__create_task', 'totem_tasks_create'],
  ['totem_update_task', 'tasks__update_task', 'totem_tasks_update'],
  ['totem_link_t3_thread', 'tasks__link_t3_thread', 'totem_tasks_link_t3_thread'],
  ['totem_get_lists', 'lists__get_lists', 'totem_lists_list'],
  ['totem_create_list', 'lists__create_list', 'totem_lists_create'],
  ['totem_update_list', 'lists__update_list', 'totem_lists_update'],
  ['totem_delete_list', 'lists__delete_list', 'totem_lists_delete'],
  ['totem_add_list_items', 'lists__add_list_items', 'totem_lists_add_items'],
  ['totem_update_list_item', 'lists__update_list_item', 'totem_lists_update_item'],
  ['totem_delete_list_item', 'lists__delete_list_item', 'totem_lists_delete_item'],
  ['totem_link_list_todo', 'lists__link_list_todo', 'totem_lists_link_task'],
  ['totem_unlink_list_todo', 'lists__unlink_list_todo', 'totem_lists_unlink_task'],
  ['totem_threads_list', 'threads__list', 'totem_chats_list'],
  ['totem_threads_read', 'threads__read', 'totem_chats_read'],
  ['totem_threads_projects', 'threads__projects', 'totem_chats_list_projects'],
  ['totem_threads_create', 'threads__create', 'totem_chats_create'],
  ['totem_search_everything', 'search__everything', 'totem_search_find'],
  ['totem_usage_limit_report', 'usage__limit_report', 'totem_usage_get_limits'],
  ['totem_home_brown_noise', 'home__brown_noise', 'totem_home_play_noise'],
  ['totem_home_upsert_automation', 'home__upsert_automation', 'totem_home_save_automation'],
  ['totem_gmail_modify', 'gmail__modify', 'totem_gmail_update_labels'],
  ['totem_drive_sheet_info', 'drive__sheet_info', 'totem_drive_get_sheet'],
  ['totem_drive_sheet_read', 'drive__sheet_read', 'totem_drive_read_sheet'],
  ['totem_drive_sheet_write', 'drive__sheet_write', 'totem_drive_write_sheet'],
  ['totem_drive_sheet_append', 'drive__sheet_append', 'totem_drive_append_sheet'],
  ['totem_drive_sheet_clear', 'drive__sheet_clear', 'totem_drive_clear_sheet'],
  ['totem_drive_sheet_batch_update', 'drive__sheet_batch_update', 'totem_drive_batch_update_sheet'],
  ['totem_drive_doc_edit', 'drive__doc_edit', 'totem_drive_edit_doc'],
] as const

const onMcp = new Map<string, string>(OLD_NAMES.map(([old, , now]) => [old, now]))

/** A /mcp name as it is today, or null for something that is not a name. An unknown name comes back as it is. */
export const currentName = (name: unknown): string | null => (typeof name === 'string' ? onMcp.get(name) ?? name : null)

/** The gateway name of a /mcp tool (`totem_tasks_list` is `tasks__list`), or null when the gateway has none. */
export function gatewayNameOf(name: string) {
  const known = toolNamed(name)
  return known?.family.gateway ? `${known.family.id}__${gatewayToolName(known.family, name)}` : null
}

/** Totem's own gateway names that changed, old to current. `tasks__link_t3_thread` did not. */
export const OLD_GATEWAY_NAMES: ReadonlyMap<string, string> = new Map(
  OLD_NAMES.flatMap(([, old, now]) => { const current = gatewayNameOf(now); return old === current ? [] : [[old, current] as const] }),
)

/** An app of Totem's as it is called today, for a log that kept only the app: `threads` is `chats`. */
export const currentApp = (app: string) => oldApps.get(app) ?? app

/** The app a gateway name belongs to, and the tool's name in it. */
export function splitName(name: string) {
  const at = name.indexOf('__')
  return at > 0 ? { app: name.slice(0, at), tool: name.slice(at + 2) } : null
}

const oldApps = new Map([...OLD_GATEWAY_NAMES].map(([old, now]) => [splitName(old).app, splitName(now).app]))

const stutters = (id: string) => [...new Set([id, id.replaceAll('-', '_')])].flatMap((s) => [`${s}_`, `${s}-`])

/** Another server's tool name with every repeat of the server's id dropped from its front. */
function bare(id: string, name: string) {
  const again = stutters(id).find((s) => name.startsWith(s) && name.length > s.length)
  return again ? bare(id, name.slice(again.length)) : name
}

/** The name to list a tool under if nothing else has it. */
function shorter(id: string, name: string) {
  const own = bare(id, name)
  // Neither may look like another server's tool, or like nothing at all.
  return /^[A-Za-z0-9]/.test(own) && !own.includes('__') ? own : name
}

const room = (id: string) => Math.max(LONGEST - id.length - 2, 16)

/** A name too long for a CLI, cut, and told apart from others cut alike by a hash of the whole of it. */
const cut = (id: string, name: string) =>
  `${bare(id, name).replace(/_+/g, '_').slice(0, room(id) - 7).replace(/_$/, '')}_${createHash('sha256').update(name).digest('hex').slice(0, 6)}`

/**
 * What to call each tool of another server: the server's own name for it, to the one Totem
 * lists. A name the server really uses is never given to another of its tools, and no two
 * tools get the same one: where dropping the repeat would clash, both keep their names.
 */
export function listedNames(id: string, names: readonly string[]): Map<string, string> {
  const real = new Set(names)
  const wanted = new Map<string, number>()
  for (const name of real) wanted.set(shorter(id, name), (wanted.get(shorter(id, name)) ?? 0) + 1)
  const listed = new Map([...real].map((name) => {
    const short = shorter(id, name)
    return [name, short !== name && (real.has(short) || wanted.get(short) > 1) ? name : short]
  }))
  // The cut ones last: a cut name another tool already has would be that tool.
  const given = new Set([...real, ...listed.values()])
  for (const [name, long] of listed) {
    if (long.length <= room(id)) continue
    const trimmed = cut(id, name)
    if (given.has(trimmed)) listed.set(name, name)
    else { listed.set(name, trimmed); given.add(trimmed) }
  }
  return listed
}

/** What a server's tool (`desk__desk_close`) would be listed as if it were the only one there. */
export function listedAlone(own: string) {
  const { app, tool } = splitName(own)
  return `${app}__${listedNames(app, [tool]).get(tool)}`
}

/**
 * Every spelling one gateway tool may have been saved under: its old and current name for
 * Totem's own, and with or without the repeat for another server's. For what must never
 * miss (a switch that is off); what grants something asks the gateway instead (`rulesForRun`).
 */
function spellings(name: string): string[] {
  const parts = splitName(name)
  if (!parts) return [name]
  const own = OLD_GATEWAY_NAMES.get(name) ?? name
  const old = [...OLD_GATEWAY_NAMES].filter(([, now]) => now === own).map(([was]) => was)
  const { app, tool } = parts
  const raw = [tool, ...stutters(app).map((s) => s + bare(app, tool))]
  const all = raw.flatMap((t) => [t, shorter(app, t), ...(t.length > room(app) ? [cut(app, t)] : [])])
  return [...new Set([name, own, ...old, ...all.map((t) => `${app}__${t}`)])]
}

/** Whether two gateway names are known to be two different tools, rather than one tool's two spellings. */
export type Distinct = (a: string, b: string) => boolean

/** The spellings of `name`: only itself once one of them is known to be another tool. */
export const sameTool = (name: string, distinct: Distinct) => {
  const all = spellings(name)
  return all.some((s) => s !== name && distinct(name, s)) ? [name] : all
}

/** Gateway names taken from a list or log that may predate the rename, each to what it is listed as now. */
export function namesNow(names: readonly string[]): Map<string, string> {
  const byApp = Map.groupBy(new Set(names), (n) => splitName(n)?.app ?? '')
  return new Map([...byApp].flatMap(([app, list]) => {
    if (!app || ownApps.has(app)) return list.map((n) => [n, OLD_GATEWAY_NAMES.get(n) ?? n] as const)
    const listed = listedNames(app, list.map((n) => splitName(n).tool))
    return list.map((n) => [n, `${app}__${listed.get(splitName(n).tool)}`] as const)
  }))
}

/** What an "Always allow" or a switch needs of a connected gateway (mcp-gateway.ts). */
export type ToolNames = {
  /** The tool behind a listed name, spelled the way its server does; null when it is not listed. */
  ownName(listed: unknown): string | null
  /** What that tool is listed as now. */
  listedAs(own: string): string | null
}

/** Two listed names with different tools behind them. */
export const distinctIn = (gateway?: ToolNames | null): Distinct => (a, b) => {
  const [x, y] = [gateway?.ownName(a), gateway?.ownName(b)]
  return !!x && !!y && x !== y
}

const RULE = new RegExp(`^${PREFIX}([^()]+)(\\(.*\\))?$`, 's')

/**
 * A chat's "Always allow" rule as it is saved. Another server's tool is saved under the
 * server's own name for it, which only ever means that tool: what it is listed as can pass
 * to another one. Null when nothing can say which tool it was, and then nothing is saved.
 */
export function ruleToSave(rule: string, gateway: ToolNames | null, connected: ReadonlySet<string>) {
  const [, name, content = ''] = RULE.exec(rule) ?? []
  if (!name) return rule
  if (isOwn(name, connected)) return rule
  const own = gateway?.ownName(name)
  return own ? `${PREFIX}${own}${content}` : null
}

/** Saved "Always allow" rules, as rules for this run: each under the name its tool is listed as now, or left out. */
export function rulesForRun(rules: readonly string[], gateway: ToolNames | null, connected: ReadonlySet<string>): string[] {
  return rules.flatMap((rule) => {
    const [, name, content = ''] = RULE.exec(rule) ?? []
    if (!name) return [rule]
    // An own name whose app the owner replaced with a server of theirs is that server's.
    const own = isOwn(name, connected)
    const listed = own ? OLD_GATEWAY_NAMES.get(name) ?? name : gateway?.listedAs(name)
    return listed && (!own || isOwn(listed, connected)) ? [`${PREFIX}${listed}${content}`] : []
  })
}

/** The connected servers whose tools these rules name: the ones to ask before reading or saving them. */
export const appsInRules = (rules: readonly string[], connected: ReadonlySet<string>) =>
  new Set(rules.flatMap((rule) => { const app = splitName(RULE.exec(rule)?.[1] ?? '')?.app; return app && connected.has(app) ? [app] : [] }))

// `connected`: the ids of the owner's own servers, which win over an app of Totem's with the same id.
const ownApps = new Set([...FAMILIES.filter((f) => f.gateway).map((f) => f.id), ...[...OLD_GATEWAY_NAMES.keys()].map((n) => splitName(n).app), 'browser'])
const isOwn = (name: string, connected: ReadonlySet<string>) => {
  const app = splitName(name)?.app
  return !!app && ownApps.has(app) && !connected.has(app)
}

/**
 * Text written before the rename (a saved skill, a totem's prompt), naming tools as they are
 * listed now: Claude Code and Codex refuse a tool that is not in their list before Totem hears
 * of it. Whole names only, and what is stored stays as it was written. `more`: the old names of
 * the owner's connected servers.
 */
export function withCurrentNames(text: string, connected: ReadonlySet<string>, more: ReadonlyMap<string, string> = new Map()) {
  return text.replace(/[\w-]+/g, (word) => {
    const [prefix, name] = word.startsWith(PREFIX) ? [PREFIX, word.slice(PREFIX.length)] : ['', word]
    if (!prefix && onMcp.has(name)) return onMcp.get(name)
    const current = OLD_GATEWAY_NAMES.get(name)
    return prefix + (more.get(name) ?? (current && isOwn(name, connected) && isOwn(current, connected) ? current : name))
  })
}
