// chat/tools.ts — one readable name for a tool call, whichever CLI made it.
//
// The four CLIs spell the same call four ways: cursor nests it as
// `mcpToolCall.args.toolName`, claude as `mcp__totem-gateway__tasks__list`,
// codex as `{server, tool}`, opencode as `totem-gateway_tasks__list`. All of
// them, for a Totem app, end in the gateway's own `<app>__<tool>`. The chat shows
// "Looked up tasks" with the Tasks icon rather than any of those strings, so this
// file is where that translation lives — once, for every provider.

import { FIND_TOOLS, isStandIn, realCall } from '../mcp/registry/on-demand.ts'

const APP_LABELS = {
  tasks: 'Tasks', goals: 'Goals', lists: 'Lists', strava: 'Strava', plaud: 'Plaud', github: 'GitHub',
  'google-calendar': 'Calendar', calendar: 'Calendar', krakatoa: 'Krakatoa', vercel: 'Vercel', habits: 'Habits',
  'youtube-transcript': 'YouTube', notion: 'Notion', gmail: 'Gmail', drive: 'Drive', slack: 'Slack', linear: 'Linear',
  'computer-use': 'Computer', computer_use: 'Computer', browser: 'Browser', playwright: 'Browser', totems: 'Totems', chats: 'Chats',
}

const VERBS: [RegExp, string][] = [
  [/^(get|list|read|fetch|search|find|query|lookup|view|show|check|status)$/, 'Looked up'],
  [/^(create|add|new|insert|log|save|post|send|upload|start)$/, 'Added'],
  [/^(update|edit|set|patch|move|rename|modify|complete|close|reopen|respond|link|unlink|postpone)$/, 'Updated'],
  [/^(delete|remove|archive|purge|cancel)$/, 'Removed'],
  [/^(sync|refresh|import)$/, 'Synced'],
]

const OBJECT_FIXES = { 'free busy': 'availability', 'freebusy': 'availability', 'current time': 'the time', 'me': 'account' }

export const truncate = (s, n) => {
  const t = String(s ?? '')
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

export function appLabel(app) {
  if (!app) return ''
  return APP_LABELS[app] || app.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
}

/**
 * Split any provider's spelling into { server, app, tool }. `server` is the MCP
 * server the CLI connected to (usually `totem-gateway`); `app` is the Totem app
 * behind it when the tool came through the gateway.
 */
export function parseToolName(raw, serverHint = '') {
  let name = String(raw || '').trim()
  let server = String(serverHint || '').trim()
  const claude = /^mcp__([^_]+(?:[-_][^_]+)*?)__(.+)$/.exec(name)
  if (claude) { server = server || claude[1]; name = claude[2] }
  // A claude.ai connector (Microsoft 365, Notion…) is `claude_ai_<Name>`.
  server = server.replace(/^claude_ai_/, '')
  // opencode prefixes the server with a single underscore; cursor with a dash.
  for (const prefix of [`${server}-`, `${server}_`, 'totem-gateway-', 'totem-gateway_']) {
    if (prefix.length > 1 && name.startsWith(prefix)) { name = name.slice(prefix.length); break }
  }
  const gw = /^([a-z0-9][a-z0-9-]*)__(.+)$/i.exec(name)
  if (gw) return { server: server || 'totem-gateway', app: gw[1].toLowerCase(), tool: gw[2] }
  return { server, app: server && server !== 'totem-gateway' ? server.toLowerCase() : '', tool: name }
}

export function humanizeTool(tool) {
  const words = String(tool || '').replace(/([a-z])([A-Z])/g, '$1 $2').split(/[\s_\-]+/).filter(Boolean).map((w) => w.toLowerCase())
  if (!words.length) return 'Used a tool'
  const [first, ...rest] = words
  const verb = VERBS.find(([re]) => re.test(first))?.[1]
  let object = rest.join(' ')
  object = OBJECT_FIXES[object] || object
  if (verb && object) return `${verb} ${object}`
  if (verb) return verb
  const all = words.join(' ')
  return all.charAt(0).toUpperCase() + all.slice(1)
}

/** A tool named by its verb alone is about its app: `tasks__create` is "Added task". */
function toolTitle({ app, tool }) {
  const whole = ['tasks', 'lists', 'chats'].includes(app) && VERBS.some(([re]) => re.test(tool))
  return humanizeTool(whole ? `${tool}_${tool === 'list' ? app : app.slice(0, -1)}` : tool)
}

export function inputDetail(input) {
  if (!input || typeof input !== 'object') return typeof input === 'string' ? truncate(input, 300) : ''
  const pick = input.command || input.query || input.q || input.title || input.content || input.text || input.name ||
    input.summary || input.file_path || input.filePath || input.path || input.url || input.pattern || input.prompt ||
    input.description || input.id
  if (typeof pick === 'string' && pick.trim()) return truncate(pick.trim().replace(/\s+/g, ' '), 300)
  return ''
}

export function stringifyInput(input) {
  if (input == null) return ''
  if (typeof input === 'string') return truncate(input, 4000)
  try { return truncate(JSON.stringify(input, null, 2), 4000) } catch { return '' }
}

/** Flatten an MCP/tool result (string, content blocks, nested success) to text. */
export function resultText(result) {
  if (result == null) return ''
  if (typeof result === 'string') return truncate(result, 6000)
  if (Array.isArray(result)) {
    return truncate(result.map((c) => {
      if (typeof c === 'string') return c
      if (typeof c?.text === 'string') return c.text
      if (typeof c?.text?.text === 'string') return c.text.text
      if (c?.type === 'image') return '[image]'
      return ''
    }).filter(Boolean).join('\n'), 6000)
  }
  if (typeof result === 'object') {
    if (result.success !== undefined) return resultText(result.success)
    if (result.error !== undefined) return resultText(result.error)
    if (result.content !== undefined) return resultText(result.content)
    if (typeof result.stdout === 'string' || typeof result.stderr === 'string') {
      return truncate([result.stdout, result.stderr].filter(Boolean).join('\n').trim(), 6000)
    }
    try { return truncate(JSON.stringify(result, null, 2), 6000) } catch { return '' }
  }
  return truncate(String(result), 6000)
}

/** The card for an MCP call. */
// The browser's preview_* calls, said the way a person would: "Opened
// example.com", "Clicked Learn more". Whichever CLI made the call (totem-browser
// directly, or browser__preview_* through the gateway), the card reads the same.
const host = (u) => { try { return new URL(/^[a-z]+:\/\//i.test(u) ? u : `https://${u}`).host.replace(/^www\./, '') } catch { return String(u || '').slice(0, 60) } }
const target = (a) => {
  const m = /name=["']([^"']+)["']/.exec(a?.locator || '') || /^text=["']?([^"']+)["']?$/.exec(a?.locator || '')
  return m ? `“${m[1]}”` : a?.locator || a?.selector || (a?.x !== undefined ? `${a.x}, ${a.y}` : 'the page')
}
export function describeBrowserCall(tool, input) {
  let a = input
  if (typeof a === 'string') { try { a = JSON.parse(a) } catch { a = {} } }
  a = a || {}
  switch (tool) {
    case 'preview_open': return a.url ? `Opened ${host(a.url)}` : 'Opened the browser'
    case 'preview_navigate': return a.url || a.target?.url ? `Went to ${host(a.url || a.target.url)}` : a.target?.port ? `Went to localhost:${a.target.port}${a.target.path || ''}` : 'Navigated'
    case 'preview_snapshot': return 'Looked at the page'
    case 'preview_status': return 'Checked the browser'
    case 'preview_click': return `Clicked ${target(a)}`
    case 'preview_type': return `Typed into ${a.locator || a.selector ? target(a) : 'the page'}`
    case 'preview_press': return `Pressed ${[...(a.modifiers || []), a.key].filter(Boolean).join('+') || 'a key'}`
    case 'preview_scroll': return (a.deltaY || 0) < 0 ? 'Scrolled up' : 'Scrolled down'
    case 'preview_evaluate': return 'Ran JavaScript on the page'
    case 'preview_wait_for': return a.text ? `Waited for “${String(a.text).slice(0, 40)}”` : 'Waited for the page'
    case 'preview_resize': return a.mode === 'preset' ? `Resized to ${String(a.preset || '').replace(/-/g, ' ')}` : 'Resized the page'
    case 'preview_set_appearance': return `Switched to ${a.colorScheme || 'system'} mode`
    default: return null
  }
}

// html_preview / html_render (chat/visuals.ts): the card names the step, not
// the page's source, which is all its input is.
const VISUAL_CALL = /^(?:browser__)?html_(preview|render)$/
function describeVisualCall(tool, input) {
  const m = VISUAL_CALL.exec(tool)
  if (!m) return null
  let a = input
  if (typeof a === 'string') { try { a = JSON.parse(a) } catch { a = {} } }
  const title = typeof a?.title === 'string' ? a.title.trim().slice(0, 80) : ''
  return { kind: 'mcp', title: m[1] === 'preview' ? 'Checked the chart' : 'Showed a chart', detail: title, tool, input: '' }
}

export function describeMcpCall({ name, server, input }: { name?: string; server?: string; input?: any }) {
  let parsed = parseToolName(name, server)
  if (parsed.app && isStandIn(`__${parsed.tool}`)) {
    // The card is the tool that ran, as if it had been called by its own name.
    let real = null
    try { real = realCall(`${parsed.app}__${parsed.tool}`, input) } catch {}
    if (real) { parsed = { ...parsed, tool: real.name.slice(parsed.app.length + 2) || parsed.tool }; input = real.args }
    else if (parsed.tool === FIND_TOOLS) return { kind: 'mcp', title: 'Looked for a tool', detail: inputDetail(input), server: parsed.app, tool: parsed.tool, input: stringifyInput(input) }
  }
  const visual = describeVisualCall(parsed.tool, input)
  if (visual) return { ...visual, server: parsed.app || parsed.server || '' }
  const browser = /^preview_/.test(parsed.tool) ? describeBrowserCall(parsed.tool, input) : null
  return {
    kind: 'mcp',
    ...(browser ? { browser: true } : {}),
    title: browser || toolTitle(parsed),
    detail: inputDetail(input),
    server: parsed.app || parsed.server || '',
    tool: parsed.tool,
    input: stringifyInput(input),
  }
}

export function describeCommand(command, description) {
  return { kind: 'command', title: description ? truncate(description, 120) : 'Ran a command', detail: truncate(command || '', 400), input: truncate(command || '', 4000) }
}

export function genericToolDetail(input) {
  if (!input || typeof input !== 'object') return ''
  const d = input.command || input.file_path || input.filePath || input.path ||
    input.pattern || input.query || input.url || input.prompt || input.description
  return typeof d === 'string' ? truncate(d.trim(), 400) : ''
}

// Friendly titles for Claude Code's built-in tools (PascalCase). MCP tools arrive
// as mcp__<server>__<tool>; everything unmapped falls back to a humanized name.
const CLAUDE_TOOL_TITLES = {
  Read: 'Read a file',
  Edit: 'Edited a file',
  MultiEdit: 'Edited a file',
  Write: 'Wrote a file',
  Glob: 'Found files',
  Grep: 'Searched files',
  LS: 'Listed a folder',
  WebSearch: 'Searched the web',
  WebFetch: 'Opened a page',
  Task: 'Ran a sub-agent',
  Agent: 'Ran a sub-agent',
  TodoWrite: 'Updated the plan',
  NotebookEdit: 'Edited a notebook',
  ToolSearch: 'Looked for a tool',
  Skill: 'Used a skill',
}

/** A logo the CLI handed us, kept only if it is a plain https image URL. */
export function logoUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 2048) return ''
  try { return new URL(raw).protocol === 'https:' ? raw : '' } catch { return '' }
}

/**
 * Who a connector is and what it looks like, from the CLI's own display data:
 * Claude Code's `tool_use_meta` entry for the block, or a Codex `app_context`.
 * Totem's own gateway and browser keep the names and glyphs the chat gives them.
 */
export function connectorLook(tool, meta, server) {
  if (!meta || tool.kind !== 'mcp' || tool.browser || /^totem[-_]/.test(server || '')) return {}
  const name = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 80) : '')
  const app = name(meta.server_display_name ?? meta.app_name ?? meta.appName)
  const title = name(meta.display_name ?? meta.action_name ?? meta.actionName)
  const logo = logoUrl(meta.icon_url ?? meta.logo_url ?? meta.logoUrl)
  return { ...(title ? { title } : {}), ...(app ? { app } : {}), ...(logo ? { logo } : {}) }
}

/** `meta` is the block's entry in the assistant event's `tool_use_meta`, when Claude Code sent one. */
export function chatToolFromClaude(block, meta?) {
  const raw = block.name || 'tool'
  let tool
  if (raw === 'Bash') {
    tool = describeCommand(block.input?.command, block.input?.description)
    // Returns at once while the command keeps going (chat/cli-agents.ts reads it).
    if (block.input?.run_in_background === true) tool.background = true
  }
  else if (raw.startsWith('mcp__')) tool = describeMcpCall({ name: raw, input: block.input })
  else tool = { kind: raw, title: CLAUDE_TOOL_TITLES[raw] || humanizeTool(raw), detail: genericToolDetail(block.input), input: stringifyInput(block.input) }
  return { id: block.id, phase: 'start', ...tool, ...connectorLook(tool, meta, parseToolName(raw).server) }
}

const AGY_TOOL_TITLES = {
  view_file: 'Read a file',
  read_file: 'Read a file',
  replace_file_content: 'Edited a file',
  multi_replace_file_content: 'Edited a file',
  edit_file: 'Edited a file',
  write_to_file: 'Wrote a file',
  write_file: 'Wrote a file',
  find_by_name: 'Found files',
  grep_search: 'Searched files',
  list_dir: 'Listed a folder',
  search_web: 'Searched the web',
  read_url_content: 'Opened a page',
  invoke_subagent: 'Ran a sub-agent',
  define_subagent: 'Defined a sub-agent',
  run_workflow: 'Ran a workflow',
  notebook_edit: 'Edited a notebook',
  generate_image: 'Generated an image',
}

function agyToolDetail(params) {
  if (!params || typeof params !== 'object') return ''
  const pick = params.CommandLine || params.Path || params.AbsolutePath || params.TargetFile ||
    params.DirectoryPath || params.SearchPath || params.Query || params.Pattern || params.Url ||
    params.url || params.query || params.Role || params.Prompt || params.toolSummary
  if (typeof pick === 'string' && pick.trim()) return truncate(pick.trim().replace(/\s+/g, ' '), 400)
  return genericToolDetail(params)
}

/** The web chat card for an Antigravity (`agy`) `step_update` tool event. */
export function chatToolFromAntigravity(su, phase = 'start', idPrefix = 'agy') {
  const info = su?.tool_info || {}
  const raw = String(su?.tool_name || info.name || 'tool')
  const params = info.parameters || {}
  let tool
  if (raw === 'run_command') {
    tool = describeCommand(params.CommandLine || params.command || '', params.toolSummary || '')
  } else if (raw === 'call_mcp_tool') {
    tool = describeMcpCall({ name: params.ToolName || params.name || raw, server: params.ServerName || params.server || '', input: params.Arguments || params.arguments || params })
  } else if (raw.startsWith('mcp__')) {
    tool = describeMcpCall({ name: raw, input: params })
  } else {
    tool = { kind: raw, title: AGY_TOOL_TITLES[raw] || humanizeTool(raw), detail: agyToolDetail(params), input: stringifyInput(params) }
  }
  const hasError = Boolean(info.error) || su?.state === 'ERROR'
  const errText = info.error ? (typeof info.error === 'string' ? info.error : info.error.message || JSON.stringify(info.error)) : ''
  const endFields = phase === 'end'
    ? { status: hasError ? 'error' : 'done', ok: !hasError, output: resultText(hasError ? (errText || info.output) : info.output) }
    : {}
  return { id: `${idPrefix}-${su?.step_index ?? 0}`, phase, ...tool, ...endFields }
}
