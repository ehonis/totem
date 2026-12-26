// mcp/registry/bind.ts — tying each registry entry to the code that runs it.
//
// A handler is bound to its tool by name. A tool nobody handles, a handler for a tool
// nobody defined and a tool bound twice all stop the boot, so the registry and the code
// cannot drift apart.
import { FAMILIES } from './index.ts'
import type { ToolEntry, ToolFamily } from './tool.ts'

export type Handler = (args: any, session?: any) => any
export type HandlerFor = { name: string; handler: Handler }

const lateFamilies: { family: ToolFamily; attached: boolean }[] = []

const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const

/** What is wrong with an entry, or nothing. */
export function entryProblems({ name, title, annotations: hints, outputSchema: output, voice }: ToolEntry) {
  const problems: string[] = []
  const wrong = (is: boolean, what: string) => { if (is) problems.push(`${name}: ${what}`) }
  wrong(!title, 'no title')
  for (const hint of HINTS) wrong(typeof hints?.[hint] !== 'boolean', `${hint} must be an explicit boolean`)
  // A tool that changes nothing cannot destroy anything, and doing it twice is the same.
  wrong(hints?.readOnlyHint && hints.destructiveHint, 'readOnlyHint and destructiveHint cannot both be true')
  wrong(hints?.readOnlyHint && !hints.idempotentHint, 'a read-only tool is idempotent by definition')
  // Declaring an output schema obliges the server to conform to it, and every result
  // carries fetchedAt (mcpResult).
  wrong(output?.type !== 'object' || !output.properties?.fetchedAt || !output.required?.includes('fetchedAt'), 'outputSchema must be an object schema that requires fetchedAt')
  wrong(!!voice?.speaker && !hints?.readOnlyHint, 'the speaker only reads')
  return problems
}

/**
 * The tools /mcp serves, in the order of the handlers: each entry with its handler and
 * family. Give it every handler, those of switched-off families too.
 */
export function bindTools(handlers: readonly HandlerFor[], families: readonly ToolFamily[] = FAMILIES) {
  const entries = new Map(families.flatMap((family) => family.tools.map((tool) => [tool.name, { ...tool, family: family.id }])))
  const problems = [...entries.values()].flatMap(entryProblems)
  const bound = new Set<string>()
  const tools = handlers.flatMap(({ name, handler }) => {
    const entry = entries.get(name)
    if (!entry) problems.push(`${name}: a handler, but no entry`)
    if (bound.has(name)) problems.push(`${name}: two handlers`)
    bound.add(name)
    return entry ? [{ ...entry, handler }] : []
  })
  for (const name of entries.keys()) if (!bound.has(name)) problems.push(`${name}: an entry, but no handler`)
  if (problems.length) throw new Error(`the MCP tool registry is wrong:\n  - ${problems.join('\n  - ')}`)
  return tools
}

/** Throws while a family's service has not been handed to its tools. */
export function requireAttached() {
  const waiting = lateFamilies.filter((f) => !f.attached).map((f) => f.family.id)
  if (waiting.length) throw new Error(`MCP tools with nothing to run them: ${waiting.join(', ')}`)
}

/**
 * Handlers for a family whose service is built after the tools are listed: the place they
 * take now, and `attach` for when the service exists. `context` turns the MCP session into
 * what that service is told about the caller.
 */
export function lateTools(family: ToolFamily, context: (session: any) => any = (session) => session) {
  const names = family.tools.map((t) => t.name)
  const state = { family, attached: false }
  lateFamilies.push(state)
  let handlers: Record<string, Handler> = {}
  const tools: HandlerFor[] = names.map((name) => ({
    name,
    handler: async (args, session) => {
      if (!state.attached) throw new Error(`the ${family.id} tools are not ready yet`)
      return handlers[name](args, context(session))
    },
  }))
  return {
    tools,
    /** One tool of the family, for a family that is not listed in one run. */
    tool(name: string) {
      const found = tools.find((t) => t.name === name)
      if (!found) throw new Error(`the ${family.id} family has no tool ${name}`)
      return found
    },
    attach(built: Record<string, Handler>) {
      const missing = names.filter((n) => typeof built[n] !== 'function')
      const extra = Object.keys(built).filter((n) => !names.includes(n))
      if (missing.length || extra.length) {
        throw new Error(`the ${family.id} tools do not match the registry:${missing.map((n) => ` no handler for ${n};`).join('')}${extra.map((n) => ` no entry for ${n};`).join('')}`)
      }
      handlers = built
      state.attached = true
    },
  }
}
