// mcp/registry/index.ts — every tool Totem has, defined once.
//
// One file per family. What a client sees on /mcp, what the gateway serves and under
// which name, what a voice may use and what the action log records all come from the
// entries here (docs/totem-mcp-server.md → Adding a tool). How a tool runs is a handler
// the bridge binds to its name at boot (bind.ts).
import type { RunToolEntry, ToolEntry, ToolFamily, VoiceRule } from './tool.ts'
import { run } from './run.ts'
import { apple } from './apple.ts'
import { away } from './away.ts'
import { calendar } from './calendar.ts'
import { chats } from './chats.ts'
import { connections } from './connections.ts'
import { drive } from './drive.ts'
import { finance } from './finance.ts'
import { gmail } from './gmail.ts'
import { habits } from './habits.ts'
import { home } from './home.ts'
import { inbox } from './inbox.ts'
import { linkedin } from './linkedin.ts'
import { lists } from './lists.ts'
import { notes } from './notes.ts'
import { screen } from './screen.ts'
import { search } from './search.ts'
import { strava } from './strava.ts'
import { system } from './system.ts'
import { tasks } from './tasks.ts'
import { totems } from './totems.ts'
import { usage } from './usage.ts'
import { x } from './x.ts'

/** The gateway lists its apps in this order; the last ones are on /mcp only. */
export const FAMILIES: readonly ToolFamily[] = [
  tasks, lists, strava, finance, apple, screen, gmail, drive, search, chats, away, usage, home,
  linkedin, x, totems,
  calendar, habits, notes, connections, inbox, system,
]

const byName = new Map<string, { family: ToolFamily; tool: ToolEntry }>()
for (const family of FAMILIES) {
  for (const tool of family.tools) byName.set(tool.name, { family, tool })
}

/** The entry and family of a /mcp tool, by its current /mcp name (names.ts turns an old one into it). */
export const toolNamed = (name: string) => byName.get(name) ?? null

/** A tool's name inside its gateway app: totem_strava_get_gear is strava__get_gear there. */
export const gatewayToolName = (family: ToolFamily, name: string) => name.replace(/^totem_/, '').replace(new RegExp(`^${family.id}_`), '')

/** The built-in apps of the gateway, in the order it lists them. */
export const GATEWAY_FAMILIES = FAMILIES.filter((f) => f.gateway)

const byGatewayName = new Map<string, { voice?: VoiceRule }>([
  ...GATEWAY_FAMILIES.flatMap((f) => f.tools.map((t): [string, ToolEntry] => [`${f.id}__${gatewayToolName(f, t.name)}`, t])),
  ...run.tools.filter((t) => t.gateway !== false).map((t): [string, RunToolEntry] => [`${run.id}__${t.name}`, t]),
])

/** The entry behind a built-in gateway tool (`strava__get_gear`, `browser__ask_questions`). */
export const gatewayTool = (namespaced: string) => byGatewayName.get(namespaced) ?? null
