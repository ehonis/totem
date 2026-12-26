import { createReadStream } from 'node:fs'
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { currentName, namesNow } from '../mcp/registry/names.ts'

export const toolUsageFile = (root: string, configured = process.env.TOOL_USAGE_LOG) =>
  resolve(root, configured || 'data/tool-usage.jsonl')
const sources = ['Gateway', 'Chat', 'Automation', 'Speaker', 'Tasks'] as const
export type ToolSource = typeof sources[number]
export type Event = { tool: string; source: ToolSource; ts: number; ms: number; ok: boolean }

// Unrecognised calls can contain arbitrary user input in place of a tool name.
const safeToolName = (name: unknown) => typeof name === 'string' && /^[\w.:-]{1,240}$/.test(name) ? name : 'unknown'

export function toolRecorder(file: string, onError: (error: unknown) => void) {
  let ready: Promise<unknown> | undefined
  const pending = new Set<Promise<void>>()
  function record(tool: string, source: ToolSource, startedAt: number, ok: boolean) {
    const ts = Date.now()
    const event: Event = { tool: safeToolName(tool), source, ts, ms: Math.max(0, ts - startedAt), ok }
    ready ??= mkdir(dirname(file), { recursive: true }).catch(error => { ready = undefined; throw error })
    const write = ready.then(() => appendFile(file, JSON.stringify(event) + '\n', { mode: 0o600 }))
      .catch(onError).finally(() => pending.delete(write))
    pending.add(write)
  }
  return { record, flush: () => Promise.all(pending) }
}

export type RecordTool = ReturnType<typeof toolRecorder>['record']

export function dayKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

export function usageDates(now: Date, days: number) {
  return Array.from({ length: days }, (_, i) =>
    dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1 + i)))
}

export async function readEvents(file: string, visit: (event: any) => void) {
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      let row
      try { row = JSON.parse(line) } catch { continue }
      if (row && Number.isFinite(row.ts)) visit(row)
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

/**
 * Every tool call in the two logs, once each, oldest log first: MCP calls from the
 * assistant's log, everything else from the tool log. Returns when the tool log began, and
 * `named`: what each tool is called now. A renamed tool of Totem's is visited under its
 * current name, so its calls count as one; another server's is logged as its server spells
 * it, which never changed (mcp-gateway.ts, ownName).
 */
export async function visitToolCalls(assistantFile: string, toolFile: string, now: number, visit: (event: Event, source: string) => void) {
  let expandedSince: number | null = null
  const seen = new Set<string>()
  const toolOf = (e: any) => {
    const tool = currentName(safeToolName(e.tool))
    seen.add(tool)
    return tool
  }
  await readEvents(assistantFile, e => {
    if (e.channel !== 'mcp' || !e.tool || e.tool === 'resources/read' || e.ts > now) return
    // A returned wrapper has its own downstream row. A thrown one never reached the gateway.
    if (e.tool === 'totem_call_connection' && e.ok !== false) return
    const source = e.client === 'totem-gateway' ? 'Gateway' : e.client === 'Totem speaker' ? 'Speaker' : 'MCP endpoint'
    visit({ ...e, tool: toolOf(e) }, source)
  })
  await readEvents(toolFile, e => {
    if (!e.tool || !sources.includes(e.source) || e.ts > now) return
    expandedSince = Math.min(expandedSince ?? e.ts, e.ts)
    visit({ ...e, tool: toolOf(e) }, e.source)
  })
  const listed = namesNow([...seen])
  return { expandedSince, named: (tool: string) => listed.get(tool) ?? tool }
}

/** Whether a call's time says how fast the tool is: the owner answers these himself. */
export const timedCall = (event: Event) => !['ask_questions', 'request_secret', 'preview_handoff'].includes(event.tool) && Number.isFinite(event.ms) && event.ms >= 0

export async function toolUsage(assistantFile: string, toolFile: string, range: number, now = new Date(), scope = 'all') {
  const days = [7, 30, 90].includes(range) ? range : 30
  const dates = usageDates(now, days)
  const indices = new Map(dates.map((d, i) => [d, i]))
  const stats = (name: string) => ({
    name, calls: 0, errors: 0, elapsed: 0, timed: 0,
    daily: dates.map(() => 0), failed: dates.map(() => 0),
    hours: Array<number>(24).fill(0), sources: {} as Record<string, number>,
  })
  const all = stats('All tools')
  const tools = new Map<string, typeof all>()
  let automationCalls = 0
  function add(event: Event, source: string) {
    const date = new Date(event.ts)
    const i = indices.get(dayKey(date))
    if (i === undefined) return
    const automated = source === 'Automation'
    if (automated) automationCalls++
    if ((scope === 'interactive' && automated) || (scope === 'automation' && !automated)) return
    const name = event.tool
    const tool = tools.get(name) ?? stats(name)
    tools.set(name, tool)
    for (const s of [all, tool]) {
      s.calls++
      s.daily[i]++
      s.hours[date.getHours()]++
      s.sources[source] = (s.sources[source] || 0) + 1
      if (event.ok === false) { s.errors++; s.failed[i]++ }
      if (timedCall(event)) { s.elapsed += event.ms; s.timed++ }
    }
  }
  const { expandedSince, named } = await visitToolCalls(assistantFile, toolFile, now.getTime(), add)
  return {
    dates, all, automationCalls, expandedSince: expandedSince === null ? null : dayKey(new Date(expandedSince)),
    tools: [...tools.values()].map((t) => ({ ...t, name: named(t.name) })).sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name)),
  }
}
