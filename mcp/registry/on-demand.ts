// mcp/registry/on-demand.ts — an app whose tools are not listed one by one.
//
// A server like Resend has 149 tools, and an agent CLI puts at least every name in the
// prompt. On demand, the gateway lists two for it instead: `<app>__find_tools` searches the
// rest, and `<app>__call_tool` runs one. The second is only a spelling: whoever takes a call
// asks `realCall` first and judges, runs and counts the tool it names, never the wrapper
// (docs/totem-mcp-server.md → On demand).
//
// Everything a CLI itself checks goes by the listed name, so an app is on demand only in a
// Claude Code run whose rules Totem knows (providers/on-demand.ts). The bridge says so in
// ON_DEMAND_ENV, with the tools the owner switched off; a session without it gets the full list.

export const FIND_TOOLS = 'find_tools'
export const CALL_TOOL = 'call_tool'

export const ON_DEMAND_ENV = 'TOTEM_MCP_ON_DEMAND'

// What Claude Code calls itself when it connects. Another CLI started from inside its run
// inherits the environment but not the rules, so it gets the full list.
const CLIENT = 'claude-code'

/** What the bridge says about a run: the apps on demand, the tools switched off (by listed name). */
export type OnDemandRun = { apps: string[]; off: string[] }

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string')

/** The run the environment describes to this client, or null (the full list) when any of it is missing or odd. */
export function onDemandRun(raw: string | undefined, client: unknown): { apps: Set<string>; off: Set<string> } | null {
  let run: OnDemandRun
  try { run = JSON.parse(raw || 'null') } catch { return null }
  if (!run || !strings(run.apps) || !strings(run.off) || client !== CLIENT) return null
  return { apps: new Set(run.apps), off: new Set(run.off) }
}

/** A name's app and tool; empty for one that is not a name. */
export const parts = (name: unknown) => {
  const s = typeof name === 'string' ? name : ''
  const at = s.indexOf('__')
  return at > 0 ? { app: s.slice(0, at), tool: s.slice(at + 2) } : { app: '', tool: '' }
}

/** Whether a tool is one of the two stand-ins, for any app and however a CLI spells its name. */
export const isStandIn = (name: unknown) => typeof name === 'string' && new RegExp(`__(${FIND_TOOLS}|${CALL_TOOL})$`).test(name)

/**
 * The call behind `<app>__call_tool`: the tool's gateway name and its arguments, or null for
 * any other tool. It only ever names a tool of the same app. Throws, in words a model can act
 * on, when its arguments are not an object or something lies beside them.
 */
export function realCall(name: unknown, args: any): { name: string; args: Record<string, any> } | null {
  const { app, tool } = parts(name)
  if (tool !== CALL_TOOL) return null
  const stray = args && typeof args === 'object' ? Object.keys(args).filter((k) => k !== 'tool' && k !== 'arguments') : []
  if (stray.length) throw new Error(`${name}: nothing was run. It takes only "tool" and "arguments"; move ${stray.slice(0, 10).join(', ')} inside "arguments"`)
  const asked = typeof args?.tool === 'string' ? args.tool.trim().replace(/^mcp__totem-gateway__/, '') : ''
  let inner = args?.arguments ?? {}
  if (typeof inner === 'string') { try { inner = JSON.parse(inner || '{}') } catch { inner = null } }
  if (!inner || typeof inner !== 'object' || Array.isArray(inner)) throw new Error(`${name}: arguments must be an object with the tool's own arguments`)
  return { name: asked.startsWith(`${app}__`) ? asked : `${app}__${asked}`, args: inner }
}

/** The two tools listed for an app that has `count`. */
export function standIns(app: string, count: number) {
  return [
    {
      name: `${app}__${FIND_TOOLS}`,
      title: `Find ${app} tools`,
      description: `[${app}] Search ${app}'s ${count} tools, which are not in your list. Say what you want to do ("list domains"), or give a tool's name; each match comes with its arguments. Leave query out for every name. Then run one with ${app}__${CALL_TOOL}.`,
      inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'What the tool should do, or its name.' } }, additionalProperties: false },
      annotations: { title: `Find ${app} tools`, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    {
      name: `${app}__${CALL_TOOL}`,
      title: `Call a ${app} tool`,
      description: `[${app}] Run one of ${app}'s tools by the name ${app}__${FIND_TOOLS} gave. It is the same as calling that tool: the same limits hold, and a tool that is switched off stays off.`,
      inputSchema: {
        type: 'object',
        properties: {
          tool: { type: 'string', description: `The tool's name, like ${app}__….` },
          arguments: { type: 'object', description: 'The tool\'s own arguments, as its schema says.', additionalProperties: true },
        },
        required: ['tool'],
        additionalProperties: false,
      },
      // What it can reach may do anything, so a CLI that asks before a write asks for this.
      annotations: { title: `Call a ${app} tool`, readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
  ]
}

const MATCHES = 8
const words = (s: unknown) => String(s ?? '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
const brief = (s: unknown) => { const line = String(s ?? '').replace(/\s+/g, ' ').trim(); return line.length > 100 ? `${line.slice(0, 99)}…` : line }

/** What `<app>__find_tools` answers, over the app's listed descriptors. */
export function findTools(app: string, tools: any[], query: unknown) {
  const own = (t) => String(t.description ?? '').replace(`[${app}] `, '')
  const every = () => tools.map((t) => `${t.name}: ${brief(own(t))}`)
  const asked = typeof query === 'string' ? query.trim() : ''
  if (!asked) return { app, total: tools.length, tools: every() }
  const describe = (t) => ({ name: t.name, description: own(t), arguments: t.inputSchema ?? { type: 'object' }, ...(t.annotations?.readOnlyHint === true ? { readOnly: true } : {}) })
  const exact = tools.find((t) => t.name === asked || t.name === `${app}__${asked}`)
  if (exact) return { app, total: tools.length, matches: [describe(exact)] }
  // "a" and "up" say nothing beside a longer word, and are in most descriptions.
  const said = [...new Set(words(asked))]
  const wanted = said.some((w) => w.length > 2) ? said.filter((w) => w.length > 2) : said
  // A plural or an ending still counts, less than the word itself.
  const near = (w: string, among: string[]) => w.length > 2 && among.some((n) => n.length > 2 && (n.startsWith(w) || w.startsWith(n)))
  const score = (t) => {
    const [name, text] = [words(parts(t.name).tool), words(own(t))]
    return wanted.reduce((sum, w) => sum + (name.includes(w) ? 4 : near(w, name) ? 3 : text.includes(w) ? 1 : near(w, text) ? 0.75 : 0), 0) - name.length / 100
  }
  const ranked = tools.map((t) => ({ t, s: score(t) })).filter(({ s }) => s > 0).sort((a, b) => b.s - a.s)
  if (!ranked.length) return { app, total: tools.length, note: `nothing matched "${asked}"; every tool is listed`, tools: every() }
  return { app, total: tools.length, matches: ranked.slice(0, MATCHES).map(({ t }) => describe(t)), ...(ranked.length > MATCHES ? { more: ranked.slice(MATCHES, MATCHES * 4).map(({ t }) => t.name) } : {}) }
}

/** What the server's instructions add in a run with apps on demand. */
export const onDemandInstructions = (apps: Iterable<string>) => {
  const names = [...apps].join(', ')
  return names ? `Not every tool is in your list: for ${names}, look one up with <app>__${FIND_TOOLS} and run it with <app>__${CALL_TOOL}. Where text names one of their tools (like <app>__get_thing), run it that way too. wait_for takes the tool's own name.` : ''
}
