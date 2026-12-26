// chat/subagents.ts — the agents a chat's agent hands work to, and what they do.
//
// A reply's agent can start another agent in two ways:
//
//   • its own sub-agent: Claude Code's Agent/Task tool, Codex's collab tools. The
//     parent's stream carries the child's steps (Claude tags them with
//     `parent_tool_use_id`) or names the child's thread (Codex).
//   • another CLI from a shell: Claude running `codex exec "make an icon…"`. The
//     parent only sees one long command. The child writes its own session log as it
//     goes (Codex `~/.codex/sessions/…/rollout-*.jsonl`, Claude Code
//     `~/.claude/projects/<cwd>/<session>.jsonl`), so the bridge finds that file by
//     its start time and prompt and tails it.
//
// Either way the child's work folds into the tool card that started it, as
// `part.agent`: who it is, its status, and a capped list of steps (thinking, what
// it said, each tool call). The chat's Agents panel shows that list live.
//
// Pure parsing and folding live here with the watcher; bridge.ts wires them into
// each provider's streamer and the chat run.

import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { truncate, describeCommand, describeMcpCall, humanizeTool, resultText, chatToolFromClaude } from './tools.ts'
import { extractAgyPrompt, antigravityRecordSteps, antigravitySubagentNotices, createAntigravitySubagentWatch } from './subagents-antigravity.ts'

export { extractAgyPrompt, antigravityRecordSteps, antigravitySubagentNotices, createAntigravitySubagentWatch }

export const MAX_STEPS = 400
const STEP_TEXT = 4000
const STEP_INPUT = 2000
const STEP_OUTPUT = 3000
export const AGENT_PROMPT = 6000
export const AGENT_SUMMARY = 6000

export const AGENT_PROVIDERS = { codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity', cursor: 'Grok Build', opencode: 'OpenCode', gemini: 'Gemini' }
export const agentLabel = (provider) => AGENT_PROVIDERS[provider] || String(provider || 'Agent')

/** Claude Code's tools that start a sub-agent. */
export const isClaudeAgentTool = (name) => name === 'Agent' || name === 'Task'

// --- Spotting another agent CLI in a shell command ------------------------------

// The simple commands of a command line, split on unquoted `;`, `&`, `|`, `&&`,
// `||` and newlines, with `( … )`, `{ …; }` and `$( … )` opened up. Quotes are
// tracked so a prompt holding "; then" stays one piece, a redirection's `&`
// (`2>&1`, `&>`) is not a split, and a heredoc's body, a `# comment` and
// `$(( … ))` are never commands.
// `bg`: a lone `&` ends the list it is in (an and-or list, a pipeline, a group),
// so the shell runs it in the background and the command can finish long before
// it does, unless a later `wait` in the same shell holds it.
// `after`: the operator before it; `list`: which list it is in, for `||`.
// `heredoc`: the body of the first heredoc it reads.
function segments(command) {
  const out = []
  let cur = ''
  let quote = ''
  let after = ''
  let lists = 0
  let shells = 0
  // Each depth: where its current list began in `out`, which shell runs it
  // (`( … )` and `$( … )` are subshells, `{ …; }` is not), the bracket that
  // closes it, how many plain parens (`arr=(…)`, `>(…)`) are open in it, the
  // list a group after `||` is the fallback of, and for `$( … )` the word it sits in.
  const levels = [{ start: 0, shell: 0, list: 0, close: '', parens: 0, or: null, word: null }]
  const level = () => levels[levels.length - 1]
  const heredocs = []
  const push = (next) => {
    if (cur.trim()) {
      // A heredoc belongs to the command it was written in, pushed now.
      for (const h of heredocs) if (h.owner == null && h.level === level()) h.owner = out.length
      const { shell, list } = level()
      if (/^\s*((then|do|else|!)\s+)*wait(\s[^;&|]*)?$/.test(cur)) for (const seg of out) if (seg.shell === shell) seg.bg = false
      out.push({ text: cur, bg: false, after, shell, list, or: level().or })
    }
    cur = ''
    after = next
  }
  const endList = (op) => {
    push(op)
    if (op === '&') for (let k = level().start; k < out.length; k++) out[k].bg = true
    level().start = out.length
    level().list = ++lists
  }
  const open = (close, word = null) => {
    const or = !word && !cur.trim() && after === '||' ? out.at(-1)?.list ?? null : level().or
    if (word) { cur = ''; after = '' } else push('')
    levels.push({ start: out.length, shell: close === ')' ? ++shells : level().shell, list: ++lists, close, parens: 0, or, word })
  }
  // A command substitution's commands run first; the word it was in goes on.
  const close = () => {
    push('')
    const { word } = levels.pop()
    if (word) { cur = word.cur + '$()'; after = word.after }
  }
  const wordStart = () => !cur.trim() || KEYWORDS.has(cur.trim())
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (quote) {
      cur += c
      if (c === '\\' && quote === '"' && i + 1 < command.length) { cur += command[++i]; continue }
      if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue }
    if (c === '\\' && i + 1 < command.length) { cur += c + command[++i]; continue }
    if (c === '#' && (!cur || /\s$/.test(cur))) { const nl = command.indexOf('\n', i); i = (nl < 0 ? command.length : nl) - 1; continue }
    if (c === '<' && command[i + 1] === '<' && command[i + 2] !== '<') {
      const m = /^<<(-?)\s*\\?(['"]?)([A-Za-z_][\w-]*)\2/.exec(command.slice(i))
      if (m) { heredocs.push({ tag: m[3], strip: !!m[1], owner: null, level: level() }); cur += m[0]; i += m[0].length - 1; continue }
    }
    if (c === '\n' && heredocs.length) {
      // Each pending heredoc's body runs to its own terminator line.
      let at = i + 1
      const bodies = []
      endList('') // binds each heredoc to its command
      for (const h of heredocs.splice(0)) {
        const lines = []
        for (;;) {
          const nl = command.indexOf('\n', at)
          const line = command.slice(at, nl < 0 ? command.length : nl)
          at = nl < 0 ? command.length : nl + 1
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.tag) break
          lines.push(line)
          if (nl < 0) break
        }
        bodies.push({ h, body: lines.join('\n') })
      }
      for (const { h, body } of bodies) if (out[h.owner] && out[h.owner].heredoc == null) out[h.owner].heredoc = body
      i = at - 1
      continue
    }
    if (c === '$' && command[i + 1] === '(' && command[i + 2] === '(') {
      // `$(( … ))` is arithmetic, a word.
      let depth = 0
      let j = i + 1
      for (; j < command.length; j++) {
        if (command[j] === '(') depth++
        else if (command[j] === ')' && --depth === 0) break
      }
      cur += command.slice(i, j + 1)
      i = j
      continue
    }
    if (c === '$' && command[i + 1] === '{') { const close = command.indexOf('}', i); cur += command.slice(i, close < 0 ? undefined : close + 1); i = close < 0 ? command.length : close; continue }
    if (c === '$' && command[i + 1] === '(') { open(')', { cur, after }); i++; continue }
    if (c === '(' && wordStart()) { open(')'); continue }
    if (c === '(') { level().parens++; cur += c; continue }
    if (c === '{' && /\s/.test(command[i + 1] || '') && wordStart()) { open('}'); continue }
    if (c === ')' && level().parens) { level().parens--; cur += c; continue }
    if ((c === ')' || (c === '}' && wordStart())) && level().close === c) { close(); continue }
    if (c === '&' && (command[i - 1] === '>' || command[i - 1] === '<' || command[i + 1] === '>')) { cur += c; continue }
    // `a && b &` backgrounds both: an and-or operator does not end the list.
    if (c === '&' && command[i + 1] === '&') { push('&&'); i++; continue }
    if (c === '|' && command[i + 1] === '|') { push('||'); i++; continue }
    if (c === '|') { push('|'); if (command[i + 1] === '&') i++; continue }
    if (c === '&') { endList('&'); continue }
    if (c === ';' || c === '\n') { endList(''); continue }
    cur += c
  }
  endList('')
  return out
}

// Words of one segment with quotes removed ("a b" is one word). Adjacent pieces
// join into one word the way a shell joins them, so Codex's quoting of a prompt
// holding a quote or a `$` ("…Historical "'$199 pricing…') stays one argument.
function words(segment) {
  const out = []
  const re = /\$'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s'"$]+|\$)|(\s+)/g
  let text = ''
  let quoted = false
  let open = false
  // The text before the first shell expansion: "$(cat brief.txt)" or "$PROMPT"
  // hand the CLI something else, so only what comes before it is known.
  let prefix = null
  // A redirection (`> "out.txt"`, `2>&1`, `>"$D/x"`) and the word after a bare `>` name files.
  let redirect = false
  let target = false
  const end = () => {
    if (open) {
      out.push({ text, quoted, ...(prefix != null ? { prefix } : {}), ...(redirect || target ? { redirect: true } : {}) })
      target = redirect && /^\d*(>>?|>\||>&|<<?-?|&>>?|<>)$/.test(text)
    }
    text = ''; quoted = false; open = false; prefix = null; redirect = false
  }
  const dq = (t) => t.replace(/\\(["\\$`])/g, '$1')
  let m
  while ((m = re.exec(segment))) {
    if (m[5] != null) { end(); continue }
    // A here-string's text is the word after `<<<`.
    if (m[4] === '<<<' && !text) continue
    open = true
    if (m[1] != null) { text += m[1].replace(/\\n/g, '\n').replace(/\\(.)/g, '$1'); quoted = true }
    else if (m[2] != null) {
      const x = prefix == null && EXPANSION.exec(m[2])
      if (x) prefix = text + dq(m[2].slice(0, x.index + x[1].length))
      text += dq(m[2]); quoted = true
    }
    else if (m[3] != null) { text += m[3]; quoted = true }
    else {
      if (!text && /^\d*[<>]|^&>/.test(m[4])) redirect = true
      if (prefix == null && (m[4] === '$' || m[4].includes('`'))) prefix = text + m[4].replace(/`.*$/, '').replace(/^\$$/, '')
      text += m[4]
    }
  }
  end()
  return out
}

// An unescaped `$(`, `${`, `$NAME` or backtick: text the shell replaces.
const EXPANSION = /(^|[^\\])(\$[({A-Za-z_]|`)/

const WRAPPERS = new Set(['sudo', 'nohup', 'env', 'time', 'exec', 'command', 'timeout', 'gtimeout', 'npx', 'bunx', 'pnpx', 'stdbuf', 'setsid'])
// Words before a command (`then codex exec …`, `if codex exec …`, `time ( … )`).
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', 'time', '!'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish'])
const base = (w) => w.replace(/^.*\//, '')

// `heredoc`: the body of the heredoc this command reads (`codex exec - <<'EOF' … EOF`), if any.
function cliIn(segment, heredoc, depth) {
  const ws = words(segment)
  let i = 0
  // Skip env assignments and wrappers (`timeout 600`, `npx -y`, `env FOO=1`).
  while (i < ws.length) {
    const w = ws[i].text
    if (!ws[i].quoted && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || KEYWORDS.has(w))) { i++; continue }
    if (WRAPPERS.has(base(w))) {
      i++
      while (i < ws.length && (/^-/.test(ws[i].text) || /^\d+[smhd]?$/.test(ws[i].text))) i++
      continue
    }
    break
  }
  if (i >= ws.length) return []
  const head = base(ws[i].text)
  const rest = ws.slice(i + 1)
  // `zsh -lc '<command>'`: what the shell runs is the command.
  if (SHELLS.has(head) && depth < 2) {
    const at = rest.findIndex((w) => /^-[a-z]*c[a-z]*$/.test(w.text))
    if (at >= 0 && rest[at + 1]) return detectAgentClis(rest[at + 1].text, depth + 1)
    return []
  }
  const flags = rest.map((w) => w.text)
  let provider = ''
  if (/^(codex|@openai\/codex)$/.test(head) && rest.some((w) => !w.quoted && (w.text === 'exec' || w.text === 'e'))) provider = 'codex'
  else if (head === 'claude' && flags.some((f) => f === '-p' || f === '--print')) provider = 'claude'
  else if (head === 'agy' && flags.some((f) => f === '-p' || f === '--print' || f === '--prompt' || AGY_PRINT_EQ.test(f))) provider = 'antigravity'
  else if (head === 'cursor-agent' || (head === 'cursor' && flags[0] === 'agent')) provider = 'cursor'
  else if (head === 'opencode' && flags[0] === 'run') provider = 'opencode'
  else if (head === 'gemini' && flags.some((f) => f === '-p' || f === '--prompt')) provider = 'gemini'
  if (!provider) return []
  // The prompt: the longest quoted argument (or `agy --print=...`), else the heredoc it reads.
  // Codex quotes every argument, so a flag is never the prompt.
  const model = modelFlag(provider, flags)
  const threadId = provider === 'antigravity' ? agyConversationFlag(flags) : ''
  const valueOf = (i) => {
    if (i <= 0) return false
    const prev = rest[i - 1].text
    if (provider === 'antigravity' && AGY_BOOL_FLAGS.has(prev)) return false
    return VALUE_FLAGS.has(prev) || (provider === 'codex' && prev === '-p')
  }
  const candidates = rest.flatMap((w, i) => {
    if (provider === 'antigravity') {
      const eq = AGY_PRINT_EQ.exec(w.text)
      if (eq) {
        const val = eq[1]
        if (!val) return []
        const eqPrefix = w.prefix != null ? (AGY_PRINT_EQ.exec(w.prefix)?.[1] ?? '') : undefined
        return [{ text: val, quoted: true, ...(eqPrefix !== undefined ? { prefix: eqPrefix } : {}) }]
      }
    }
    return w.quoted && !w.redirect && !/^-/.test(w.text) && !valueOf(i) ? [w] : []
  })
  const longest = candidates.sort((a, b) => b.text.length - a.text.length)[0]
  const quoted = longest?.text || ''
  let prompt = (quoted.length >= 12 ? quoted : heredoc || quoted).trim()
  // `codex exec "$(cat brief.txt)"`: no log holds the expression, so only the
  // text before it is searched for (none here: the log is found by its start
  // time), and the real prompt is read from the log (createCliAgentWatch, chat/cli-agents.ts).
  let source = ''
  if (prompt && prompt === quoted.trim() && longest.prefix != null) {
    prompt = longest.prefix.trim()
    if (prompt.length < 12) {
      source = promptSource(quoted)
      prompt = ''
    }
  }
  // `claude -p --no-session-persistence` writes no session log to tail.
  const noLog = provider === 'claude' && flags.includes('--no-session-persistence')
  return [{ provider, prompt: truncate(prompt, AGENT_PROMPT), ...(model ? { model } : {}), ...(threadId ? { threadId } : {}), ...(source ? { source } : {}), ...(noLog ? { noLog } : {}) }]
}

const AGY_PRINT_EQ = /^(?:-p|--print|--prompt)=([\s\S]*)$/
// Boolean flags in `agy` that take a value in other CLIs (Codex `-c`/`-i`/`--sandbox`).
const AGY_BOOL_FLAGS = new Set(['-c', '-i', '--sandbox'])

function agyConversationFlag(flags) {
  for (let i = 0; i < flags.length; i++) {
    const f = flags[i]
    const eq = /^(?:-r|--resume|--conversation)=(.+)$/.exec(f)
    if (eq) return eq[1].trim()
    if ((f === '-r' || f === '--resume' || f === '--conversation') && flags[i + 1] && !/^-/.test(flags[i + 1])) return flags[i + 1].trim()
  }
  return ''
}

// Flags whose next word is their value, never the prompt (Codex's `-p` is its profile).
const VALUE_FLAGS = new Set([
  '-m', '--model', '-c', '--config', '--profile', '-C', '--cd', '-s', '--sandbox',
  '-a', '--ask-for-approval', '-i', '--image', '-o', '--output-last-message', '--output-schema',
  '--add-dir', '--allowedTools', '--allowed-tools', '--disallowedTools', '--disallowed-tools',
  '--permission-mode', '--append-system-prompt', '--system-prompt', '--settings', '--mcp-config',
  '--effort', '--print-timeout', '--output-format', '--input-format', '--mode',
  '--conversation', '-r', '--resume', '--log-file', '--json-schema', '--project', '--agent',
])

// The model a command picks: `-m X`, `--model X`, `--model=X`, or Codex's
// `-c model=X`. Empty when it takes the CLI's default.
function modelFlag(provider, flags) {
  for (let i = 0; i < flags.length; i++) {
    const f = flags[i]
    const eq = /^--model=(.+)$/.exec(f)
    if (eq) return eq[1].trim()
    if ((f === '-m' || f === '--model') && flags[i + 1] && !/^-/.test(flags[i + 1])) return flags[i + 1].trim()
    if (provider === 'codex' && (f === '-c' || f === '--config') && flags[i + 1]) {
      const kv = /^model\s*=\s*["']?([^"']+?)["']?\s*$/.exec(flags[i + 1])
      if (kv) return kv[1]
    }
  }
  return ''
}

// What a prompt read from elsewhere is called on the card: `brief.txt` for
// "$(cat brief.txt)" or "$(< brief.txt)", else nothing.
function promptSource(expr) {
  const m = /^\$\(\s*(?:cat\s+|<\s*)(['"]?)([^\s'"()|;&<>]+)\1\s*\)$/.exec(expr.trim())
  return m ? m[2].replace(/^.*\//, '') : ''
}

/**
 * The agent CLI a shell command starts, if it starts one: `{ provider, prompt }`
 * or null. Only the forms that run a prompt count (`codex exec`, `claude -p`,
 * `agy -p`, `cursor-agent`, `opencode run`, `gemini -p`); `codex login` does not.
 */
export function detectAgentCli(command, depth = 0) {
  return detectAgentClis(command, depth)[0] || null
}

/**
 * Every agent CLI a shell command starts, in order. `bg`: the shell runs it in
 * the background (`codex exec … &`, `( agy -p … & )`, `a | tee x &`), so it
 * outlives the command, unless a later `wait` in the same shell holds it. A CLI
 * after `||` is a fallback that may never run, so it counts only when nothing
 * before it in its list did.
 */
export function detectAgentClis(command, depth = 0) {
  const text = String(command || '')
  if (!/\b(codex|claude|agy|cursor-agent|cursor|opencode|gemini)\b/.test(text)) return []
  const out = []
  const listsWithCli = new Set()
  for (const seg of segments(text)) {
    // A fallback after `||`, or inside a group that is one, runs only if the CLI before it failed.
    if (listsWithCli.has(seg.or) || (seg.after === '||' && listsWithCli.has(seg.list))) continue
    for (const { bg: innerBg, ...hit } of cliIn(seg.text, seg.heredoc || '', depth)) {
      listsWithCli.add(seg.list)
      out.push(seg.bg || innerBg ? { ...hit, bg: true } : hit)
    }
  }
  return out
}

// --- Steps from session logs and streams ----------------------------------------

const clipStep = (s) => {
  const out = { ...s }
  if (out.text) out.text = truncate(out.text, STEP_TEXT)
  if (out.input) out.input = truncate(out.input, STEP_INPUT)
  if (out.output) out.output = truncate(out.output, STEP_OUTPUT)
  if (out.detail) out.detail = truncate(out.detail, 400)
  return out
}

const toolStep = (id, card, extra = {}) => clipStep({
  id, kind: 'tool', title: card.title, ...(card.detail ? { detail: card.detail } : {}),
  ...(card.kind ? { tool: card.kind } : {}), ...(card.server ? { server: card.server } : {}),
  ...(card.input ? { input: card.input } : {}), ...extra,
})

export const textOf = (content) => (Array.isArray(content)
  ? content.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('')
  : String(content || ''))

/**
 * One Claude Code record (a stream-json event or a line of its session file:
 * the two share a shape) as agent steps and facts. `at` stamps new steps.
 */
export function claudeRecordSteps(record, at = Date.now()) {
  const steps = []
  const patch: Record<string, any> = {}
  const msg = record?.message
  if (record?.type === 'assistant' && Array.isArray(msg?.content)) {
    if (msg.model && !/^<synthetic>$/.test(msg.model)) patch.model = msg.model
    msg.content.forEach((b, i) => {
      const key = `${record.uuid || msg.id || 'm'}:${i}`
      if (b?.type === 'thinking' && String(b.thinking || '').trim()) steps.push(clipStep({ id: key, kind: 'thinking', text: b.thinking.trim(), at }))
      else if (b?.type === 'text' && String(b.text || '').trim()) steps.push(clipStep({ id: key, kind: 'text', text: b.text.trim(), at }))
      else if (b?.type === 'tool_use' && b.id) steps.push(toolStep(b.id, chatToolFromClaude(b), { status: 'running', at }))
    })
  } else if (record?.type === 'user' && Array.isArray(msg?.content)) {
    for (const b of msg.content) {
      if (b?.type !== 'tool_result' || !b.tool_use_id) continue
      steps.push(clipStep({ id: b.tool_use_id, kind: 'tool', status: b.is_error ? 'error' : 'done', output: resultText(b.content), endedAt: at }))
    }
  }
  return { steps, patch }
}

const commandText = (c) => (Array.isArray(c) ? c[c.length - 1] : String(c || ''))
const changedFiles = (changes) => (Array.isArray(changes) ? changes.map((c) => c?.path).filter(Boolean) : Object.keys(changes || {}))

function codexItemStep(item, at) {
  const id = item.id || ''
  const failed = item.status === 'failed' || item.error != null || (item.exit_code != null && item.exit_code !== 0)
  const status = failed ? 'error' : 'done'
  switch (item.type) {
    case 'AgentMessage': {
      const text = textOf(item.content).trim()
      return text ? clipStep({ id, kind: 'text', text, at }) : null
    }
    case 'Reasoning': {
      const text = [...(item.summary_text || []), ...(item.raw_content || [])].map((t) => (typeof t === 'string' ? t : t?.text || '')).join('\n\n').trim()
      return text ? clipStep({ id, kind: 'thinking', text, at }) : null
    }
    case 'CommandExecution':
      return toolStep(id, describeCommand(commandText(item.command), ''), { status, output: item.aggregated_output || [item.stdout, item.stderr].filter(Boolean).join('\n'), at, endedAt: at })
    case 'McpToolCall':
      return toolStep(id, describeMcpCall({ name: item.tool, server: item.server, input: item.arguments }), { status, output: resultText(item.result ?? item.error), at, endedAt: at })
    case 'FileChange': {
      const files = changedFiles(item.changes)
      return toolStep(id, { kind: 'edit', title: files.length > 1 ? `Edited ${files.length} files` : 'Edited a file', detail: files.join(', ') }, { status, at, endedAt: at })
    }
    case 'ImageView':
      return toolStep(id, { kind: 'view_image', title: 'Looked at an image', detail: String(item.path || '').replace(/^file:\/\//, '') }, { status, at, endedAt: at })
    case 'Extension':
      if (/image_gen/.test(item.kind || '')) return toolStep(id, { kind: 'image_generation', title: 'Made an image', detail: item.revisedPrompt || item.prompt || '' }, { status, output: item.savedPath || item.path || '', at, endedAt: at })
      if (/search/.test(item.kind || '')) return toolStep(id, { kind: 'web_search', title: 'Searched the web', detail: item.query || item.action?.query || '' }, { status, at, endedAt: at })
      return toolStep(id, { kind: 'tool', title: humanizeTool(String(item.kind || 'extension').split('.').pop()) }, { status, at, endedAt: at })
    case 'UserMessage':
    case 'ContextCompaction':
      return null
    default:
      return item.type ? toolStep(id, { kind: 'tool', title: humanizeTool(item.type) }, { status, at, endedAt: at }) : null
  }
}

/**
 * One line of a Codex rollout file as agent steps and facts. Newer Codex writes
 * every step as `event_msg/item_completed`; older builds wrote `agent_message`,
 * `exec_command_end` and the like, which share ids with the new form (`exec-…`),
 * so a file holding both folds each step once.
 */
export function codexRolloutSteps(record, at = Date.now()) {
  const steps = []
  const patch: Record<string, any> = {}
  const p = record?.payload || {}
  if (record?.type === 'turn_context' && p.model) patch.model = p.model
  if (record?.type === 'event_msg') {
    switch (p.type) {
      case 'item_completed': { const s = p.item && codexItemStep(p.item, at); if (s) steps.push(s); break }
      case 'agent_message': if (String(p.message || '').trim()) steps.push(clipStep({ id: `msg:${hashText(p.message)}`, kind: 'text', text: p.message.trim(), at })); break
      case 'agent_reasoning': if (String(p.text || '').trim()) steps.push(clipStep({ id: `rs:${hashText(p.text)}`, kind: 'thinking', text: p.text.trim(), at })); break
      case 'exec_command_end': steps.push(toolStep(p.call_id || '', describeCommand(commandText(p.command), ''), { status: p.exit_code ? 'error' : 'done', output: p.aggregated_output || p.stdout || '', at, endedAt: at })); break
      case 'mcp_tool_call_end': {
        const inv = p.invocation || {}
        steps.push(toolStep(p.call_id || '', describeMcpCall({ name: inv.tool, server: inv.server, input: inv.arguments }), { status: p.result?.Err ? 'error' : 'done', output: resultText(p.result?.Ok ?? p.result?.Err ?? p.result), at, endedAt: at }))
        break
      }
      case 'patch_apply_end': {
        const files = changedFiles(p.changes)
        steps.push(toolStep(p.call_id || '', { kind: 'edit', title: files.length > 1 ? `Edited ${files.length} files` : 'Edited a file', detail: files.join(', ') }, { status: p.success === false ? 'error' : 'done', at, endedAt: at }))
        break
      }
      case 'web_search_end': steps.push(toolStep(p.call_id || '', { kind: 'web_search', title: 'Searched the web', detail: p.query || '' }, { status: 'done', at, endedAt: at })); break
      case 'sub_agent_activity': if (p.kind === 'started') steps.push(toolStep(p.event_id || `sa:${p.agent_thread_id}`, { kind: 'agent', title: 'Started a sub-agent', detail: String(p.agent_path || '').split('/').pop() }, { status: 'done', at })); break
      case 'token_count': { const n = p.info?.total_token_usage?.total_tokens; if (Number.isFinite(n)) patch.tokens = n; break }
      case 'task_complete': if (String(p.last_agent_message || '').trim()) patch.summary = truncate(p.last_agent_message.trim(), AGENT_SUMMARY); break
      default: break
    }
  }
  return { steps, patch }
}

// Old-form messages carry no id; their text is their identity, so the same
// message written twice (event and item) folds once.
function hashText(s) {
  let h = 0
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0
  return (h >>> 0).toString(36)
}

// --- Folding into the tool card ---------------------------------------------------

const AGENT_STATUSES = new Set(['running', 'done', 'error', 'stopped'])
const PATCH_KEYS = ['provider', 'via', 'name', 'title', 'prompt', 'model', 'status', 'progress', 'summary', 'tokens', 'toolUses', 'log', 'startedAt', 'endedAt']

/**
 * Fold one `agent` event ({ toolId, agent: patch, step }) into a tool part.
 * Returns a new agent object; the part is not mutated. The browser's twin is
 * web/src/chat/reduce.ts › foldAgent; keep the two in step.
 */
export function foldAgent(current, event) {
  const next = { status: 'running', steps: [], ...(current || {}) }
  const patch = event?.agent || {}
  for (const k of PATCH_KEYS) if (patch[k] !== undefined && patch[k] !== null && patch[k] !== '') next[k] = patch[k]
  if (next.prompt) next.prompt = truncate(next.prompt, AGENT_PROMPT)
  if (next.summary) next.summary = truncate(next.summary, AGENT_SUMMARY)
  const step = event?.step
  if (step?.id || step?.kind) {
    const steps = next.steps.slice()
    const at = step.id ? steps.findIndex((s) => s.id === step.id) : -1
    if (at >= 0) steps[at] = { ...steps[at], ...step }
    else if (step.kind) steps.push({ ...step, id: step.id || `s${steps.length}` })
    if (steps.length > MAX_STEPS) {
      next.dropped = (next.dropped || 0) + steps.length - MAX_STEPS
      steps.splice(0, steps.length - MAX_STEPS)
    }
    next.steps = steps
  }
  return next
}

/** A stored `part.agent`, cleaned (chat/store.ts › normalizePart). */
export function normalizeAgent(a) {
  // Every real agent is named its provider when it starts; one without was
  // never an agent (a background Bash command's task events, before the fix).
  if (!a || typeof a !== 'object' || !a.provider) return null
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '')
  const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0)
  const out: Record<string, any> = { provider: str(a.provider, 40), status: AGENT_STATUSES.has(a.status) ? a.status : 'done' }
  for (const [k, n] of [['via', 20], ['name', 80], ['title', 300], ['prompt', AGENT_PROMPT], ['model', 120], ['progress', 300], ['summary', AGENT_SUMMARY], ['log', 20]]) {
    const v = str(a[k], n)
    if (v) out[k] = v
  }
  for (const k of ['tokens', 'toolUses', 'startedAt', 'endedAt', 'dropped']) if (num(a[k])) out[k] = num(a[k])
  out.steps = (Array.isArray(a.steps) ? a.steps : []).slice(-MAX_STEPS).map((s, i) => {
    if (!s || typeof s !== 'object' || !['thinking', 'text', 'tool'].includes(s.kind)) return null
    const step: Record<string, any> = { id: str(s.id, 160) || `s${i}`, kind: s.kind }
    for (const [k, n] of [['text', STEP_TEXT], ['title', 200], ['detail', 400], ['tool', 80], ['server', 80], ['input', STEP_INPUT], ['output', STEP_OUTPUT]]) {
      const v = str(s[k], n)
      if (v) step[k] = v
    }
    if (['running', 'done', 'error'].includes(s.status)) step.status = s.status
    if (num(s.at)) step.at = num(s.at)
    if (num(s.endedAt)) step.endedAt = num(s.endedAt)
    return step
  }).filter(Boolean)
  return out
}

// --- The brief form, for the phone --------------------------------------------------
//
// A sub-agent's log is most of a chat that used them (555 KB of a 667 KB window,
// four agents' steps), and every step is its own event on the run's stream. T3 Code
// keeps a child's work in the child's own thread and the parent's feed holds one
// row per agent: status, title, what it is doing, what it handed back. A client
// that asks for `agents=brief` gets that: each agent without its steps, with how
// many there were and its latest one in a line, and the log itself read on demand
// (GET /api/threads/<id>/agents/<tool id>).

const BRIEF_PROMPT = 300
const firstOf = (s) => String(s || '').split('\n').map((l) => l.trim()).find(Boolean) || ''

/** What an agent is doing now, in one line (the app's AgentsPanel used to work this out from the steps). */
export function agentNow(a) {
  const steps = Array.isArray(a?.steps) ? a.steps : []
  const last = steps[steps.length - 1]
  if (last?.kind === 'tool') return truncate([last.title, last.detail].filter(Boolean).join(' · '), 200)
  if (last?.kind === 'thinking') return 'Thinking'
  if (last?.kind === 'text') return truncate(firstOf(last.text), 200)
  return truncate(String(a?.progress || ''), 200)
}

/** The few facts of an agent's log a row needs, worked out where the steps are. */
export function agentBrief(a) {
  const steps = Array.isArray(a?.steps) ? a.steps : []
  const lastAt = steps.reduce((n, s) => Math.max(n, s.endedAt || 0, s.at || 0), 0)
  return { stepCount: steps.length + (a?.dropped || 0), now: agentNow(a), ...(lastAt ? { lastAt } : {}) }
}

/** An agent without its steps, for a row. A part already brief is left alone. */
export function briefAgent(a) {
  if (!a || typeof a !== 'object' || a.brief) return a
  const { steps: _steps, prompt, ...rest } = a
  return { ...rest, ...(prompt ? { prompt: truncate(prompt, BRIEF_PROMPT) } : {}), ...agentBrief(a), brief: true }
}

/** A message with every agent in it brief. The same object when it has none. */
export function briefMessage(m) {
  if (!m || !Array.isArray(m.parts) || !m.parts.some((p) => p?.agent)) return m
  return { ...m, parts: m.parts.map((p) => (p?.agent ? { ...p, agent: briefAgent(p.agent) } : p)) }
}

/**
 * A run's event as a brief viewer sees it. An agent's event loses its step and carries
 * the row's facts as the reply holds them now (`agentOf(toolId)`, the running reply's
 * agent); the reply's first and final messages lose their agents' steps. Anything else
 * passes as it is.
 */
export function briefEvent(event, agentOf: (toolId: string) => any = () => null) {
  if (event?.type === 'agent') {
    const { step: _step, agent, ...rest } = event
    const current = agentOf(event.toolId)
    return { ...rest, agent: { ...(agent || {}), ...(current ? agentBrief(current) : {}) } }
  }
  if (event?.type === 'done' && event.message) return { ...event, message: briefMessage(event.message) }
  if (event?.type === 'start' && event.assistantMessage) return { ...event, assistantMessage: briefMessage(event.assistantMessage) }
  return event
}

/**
 * The replayed events a brief viewer can skip: an agent's step (an event with a step
 * and nothing else) that a later event of the same agent makes old, since each brief
 * event carries the row's facts as they are now. A re-attach to a reply whose agents
 * took a thousand steps then sends a few events per agent, not every step.
 */
export function supersededSteps(events, since = 0) {
  const out = new Set<number>()
  const lastStep = new Map() // tool id -> seq of its latest step-only event
  for (const e of events) {
    if (!(e?.seq > since) || e.type !== 'agent' || !e.toolId) continue
    const prev = lastStep.get(e.toolId)
    if (prev !== undefined) out.add(prev)
    const stepOnly = !!e.step && !Object.keys(e.agent || {}).length
    lastStep.set(e.toolId, stepOnly ? e.seq : undefined)
  }
  return out
}

/** One agent of a stored or live chat, by the id of the tool card that started it. */
export function findAgent(messages, toolId) {
  for (const m of messages || []) {
    for (const p of m?.parts || []) if (p?.type === 'tool' && p.id === toolId && p.agent) return { messageId: m.id, part: p }
  }
  return null
}

// --- Tailing another CLI's session log -------------------------------------------

const POLL_MS = 900
const HEAD_BYTES = 512 * 1024
const CLOCK_SLACK_MS = 5000

const needleOf = (prompt) => String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, 80)
const squash = (s) => String(s || '').replace(/\s+/g, ' ')

function dateDirs(root, at) {
  const out = new Set()
  for (const t of [at, at - 86_400_000]) {
    const d = new Date(t)
    const local = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')]
    const utc = [d.getUTCFullYear(), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')]
    out.add(join(root, ...local.map(String)))
    out.add(join(root, ...utc.map(String)))
  }
  return [...out]
}

// A Codex thread's rollout file anywhere under sessions/YYYY/MM/DD, newest day first.
async function findRollout(root, threadId) {
  const names = async (dir) => { try { return (await readdir(dir)).filter((n) => /^\d+$/.test(n)).sort().reverse() } catch { return [] } }
  for (const y of await names(root)) {
    for (const mo of await names(join(root, y))) {
      for (const d of await names(join(root, y, mo))) {
        const dir = join(root, y, mo, d)
        let files = []
        try { files = await readdir(dir) } catch { continue }
        const hit = files.find((f) => f.endsWith(`${threadId}.jsonl`))
        if (hit) return join(dir, hit)
      }
    }
  }
  return ''
}

async function listJsonl(dir) {
  try { return (await readdir(dir)).filter((f) => f.endsWith('.jsonl')).map((f) => join(dir, f)) } catch { return [] }
}

async function readSlice(path, from, max) {
  let fh
  try {
    fh = await open(path, 'r')
    const buf = Buffer.alloc(max)
    const { bytesRead } = await fh.read(buf, 0, max, from)
    return buf.subarray(0, bytesRead)
  } catch { return null } finally { await fh?.close().catch(() => {}) }
}

const parseLines = (text) => text.split('\n').map((l) => { try { return l.trim() ? JSON.parse(l) : null } catch { return null } }).filter(Boolean)

// Does a session file belong to this delegation? `null` = can't tell yet.
function codexMatch(records, { needle, startedAt, threadId }) {
  const meta = records.find((r) => r.type === 'session_meta')?.payload
  if (!meta) return null
  if (threadId) return meta.id === threadId || meta.session_id === threadId
  const t = Date.parse(meta.timestamp || '')
  if (Number.isFinite(t) && t < startedAt - CLOCK_SLACK_MS) return false
  if (!needle) return meta.originator === 'codex_exec' || meta.source === 'exec'
  // The prompt itself is the `user_message` event (or UserMessage item); the
  // user-role messages before it are AGENTS.md and environment context.
  const asked = records.filter((r) => r.type === 'event_msg' && (r.payload?.type === 'user_message' || r.payload?.item?.type === 'UserMessage'))
    .map((r) => squash(r.payload.message ?? textOf(r.payload.item?.content)))
  if (asked.some((s) => s.includes(needle))) return true
  if (asked.length) return false
  const said = records.filter((r) => r.type === 'response_item' && r.payload?.role === 'user').map((r) => squash(textOf(r.payload.content)))
  return said.some((s) => s.includes(needle)) ? true : null
}

function claudeMatch(records, { needle, startedAt }) {
  const first = records.find((r) => r.type === 'user' && r.message)
  if (!first) return null
  const t = Date.parse(first.timestamp || '')
  if (Number.isFinite(t) && t < startedAt - CLOCK_SLACK_MS) return false
  if (first.isSidechain) return false
  if (!needle) return true
  return squash(typeof first.message.content === 'string' ? first.message.content : textOf(first.message.content)).includes(needle)
}

function antigravityMatch(records, { needle, startedAt, knownFile }) {
  if (knownFile) return true
  const first = records.find((r) => r.type === 'USER_INPUT' && r.content)
  if (!first) {
    // A subagent started via `invoke_subagent` begins with SYSTEM_MESSAGE, never USER_INPUT.
    if (records.some((r) => r.type === 'SYSTEM_MESSAGE')) return false
    return null
  }
  const t = Date.parse(first.created_at || '')
  if (Number.isFinite(t) && t < startedAt - CLOCK_SLACK_MS) return false
  if (!needle) return true
  return squash(extractAgyPrompt(first.content)).includes(needle)
}

// Session logs a watcher or active native chat in this process owns, with how many hold each.
const claims = new Map()
function claim(path, by) {
  const n = (claims.get(path) || 0) + by
  if (n > 0) claims.set(path, n)
  else claims.delete(path)
}

// Session logs owned by native chat turns (never claimed by a promptless CLI watcher).
const nativeLogs = new Set()

/**
 * Record a session log as owned by a native chat turn so a concurrent or shortly
 * following promptless CLI delegation (`agy -p "$(cat brief.txt)"`) never attaches to it.
 */
export function markNativeSessionLog(path) {
  if (!path) return
  nativeLogs.delete(path)
  nativeLogs.add(path)
  if (nativeLogs.size > 500) nativeLogs.delete(nativeLogs.values().next().value)
}

/** Where a CLI keeps its session logs, given the environment the child ran in. */
export function sessionRoots(provider, env = process.env) {
  if (provider === 'codex') return [join(env.CODEX_HOME || join(homedir(), '.codex'), 'sessions')]
  if (provider === 'claude') return [join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')]
  if (provider === 'antigravity') return [join(env.HOME || homedir(), '.gemini', 'antigravity-cli', 'brain')]
  return []
}

/**
 * Find and tail the session log of an agent started at `startedAt` with
 * `prompt` (or, for a Codex/Antigravity sub-agent, known by `threadId` or `logPath`).
 * Each new record is parsed into steps for `onStep` and facts for `onPatch`, and
 * handed raw to `onRecord`; `fromEnd` skips what the file already held when it was
 * found. `stop()` reads what is left and stops; it resolves to whether a log was ever found.
 */
export function watchSessionLog({ provider, prompt = '', threadId = '', logPath = '', startedAt = Date.now(), sinceAt = 0, env = process.env, onStep, onPatch, onRecord, fromEnd = false, log = () => {} }: Record<string, any>) {
  const roots = sessionRoots(provider, env)
  const parse = provider === 'codex' ? codexRolloutSteps : provider === 'antigravity' ? antigravityRecordSteps : claudeRecordSteps
  const match = provider === 'codex' ? codexMatch : provider === 'antigravity' ? antigravityMatch : claudeMatch
  const knownFile = Boolean(threadId || logPath)
  const needle = needleOf(prompt)
  const rejected = new Set()
  let file = ''
  let offset = 0
  let partial = ''
  let stopped = false
  let timer = null
  let busy = Promise.resolve()
  let deepSearched = false
  // On an explicit Antigravity CLI resume with a known prompt, wait for that turn's
  // USER_INPUT record so a prior turn written in the same second is never mixed in.
  let waitPrompt = Boolean(provider === 'antigravity' && threadId && needle && sinceAt)

  const emitRecords = (records) => {
    for (const r of records) {
      if (sinceAt) {
        const recAt = Date.parse(r?.created_at || r?.timestamp || '')
        if (Number.isFinite(recAt) && recAt < sinceAt) continue
      }
      if (waitPrompt) {
        if (r?.type === 'USER_INPUT' && squash(extractAgyPrompt(r.content)).includes(needle)) waitPrompt = false
        else continue
      }
      // The raw record too, for a reader of its own (the chat's context meter, chat/context.ts).
      if (onRecord) { try { onRecord(r) } catch (e) { log('session log record handler failed', e?.message || e) } }
      if (!onStep && !onPatch) continue
      const { steps, patch } = parse(r)
      if (Object.keys(patch).length) onPatch?.(patch)
      for (const s of steps) onStep?.(s)
    }
  }

  async function candidates() {
    if (logPath) return [logPath]
    if (provider === 'codex') {
      const files = (await Promise.all(roots.flatMap((r) => dateDirs(r, startedAt)).map(listJsonl))).flat()
      if (!threadId) return files
      const mine = files.filter((f) => f.endsWith(`${threadId}.jsonl`))
      // A resumed thread keeps writing the file it began in, which may be weeks old.
      // Searched once: a file that is not there now only ever appears under today.
      if (mine.length || deepSearched) return mine
      deepSearched = true
      return (await Promise.all(roots.map((r) => findRollout(r, threadId)))).filter(Boolean)
    }
    if (provider === 'antigravity') {
      if (threadId) return roots.map((r) => join(r, threadId, '.system_generated', 'logs', 'transcript.jsonl'))
      const out = []
      for (const root of roots) {
        let dirs = []
        try { dirs = await readdir(root) } catch { continue }
        for (const d of dirs) {
          const dir = join(root, d)
          const s = await stat(dir).catch(() => null)
          if (s?.isDirectory() && s.mtimeMs >= startedAt - CLOCK_SLACK_MS) {
            out.push(join(dir, '.system_generated', 'logs', 'transcript.jsonl'))
          }
        }
      }
      return out
    }
    // Claude: a project folder gains a file when a session starts in it.
    const out = []
    for (const root of roots) {
      let dirs = []
      try { dirs = await readdir(root) } catch { continue }
      for (const d of dirs) {
        const dir = join(root, d)
        const s = await stat(dir).catch(() => null)
        if (s?.isDirectory() && s.mtimeMs >= startedAt - CLOCK_SLACK_MS) out.push(...await listJsonl(dir))
      }
    }
    return out
  }

  async function find() {
    const files = []
    for (const path of await candidates()) {
      if (rejected.has(path)) continue
      // Another watcher's or native chat's log: never claim it for a CLI delegation.
      if (!knownFile && (claims.has(path) || nativeLogs.has(path))) continue
      const s = await stat(path).catch(() => null)
      // A known log path or newly created conversation dir may not have written its file yet.
      if (!s) continue
      const born = s.birthtimeMs || s.ctimeMs || 0
      if (!knownFile && born < startedAt - CLOCK_SLACK_MS) { rejected.add(path); continue }
      files.push({ path, s, born })
    }
    // Without a prompt to match, the first log begun once the command started is
    // the one it began.
    const early = (f) => (f.born < startedAt - 1000 ? 1 : 0)
    files.sort((a, b) => early(a) - early(b) || a.born - b.born)
    for (const { path, s } of files) {
      const head = s.size ? await readSlice(path, 0, Math.min(HEAD_BYTES, s.size)) : Buffer.alloc(0)
      if (!head) continue
      const verdict = match(parseLines(head.toString('utf8')), { needle, startedAt, threadId, knownFile })
      if (verdict === false) { rejected.add(path); continue }
      // Checked again with no await before the claim: another watcher may have taken it meanwhile.
      if (verdict === true && !(!knownFile && (claims.has(path) || nativeLogs.has(path)))) { claim(path, 1); return path }
    }
    return ''
  }

  async function tail() {
    for (;;) {
      const chunk = await readSlice(file, offset, 1024 * 1024)
      if (!chunk?.length) return
      offset += chunk.length
      const text = partial + chunk.toString('utf8')
      const cut = text.lastIndexOf('\n')
      partial = cut < 0 ? text : text.slice(cut + 1)
      if (cut >= 0) emitRecords(parseLines(text.slice(0, cut)))
      if (chunk.length < 1024 * 1024) return
    }
  }

  const tick = () => {
    busy = busy.then(async () => {
      if (!file) {
        file = await find()
        // A resumed session's file holds every earlier turn: only what comes now is wanted.
        if (file && fromEnd) {
          // From the start of the line being written, if the end falls mid-line.
          const size = (await stat(file).catch(() => null))?.size || 0
          const end = size ? await readSlice(file, Math.max(0, size - 65536), Math.min(size, 65536)) : null
          const cut = end ? end.lastIndexOf(10) : -1
          offset = cut >= 0 ? size - end.length + cut + 1 : size
        }
        if (file) { onPatch?.({ log: 'live' }); log(`subagent: tailing ${provider} log ${file}`) }
      }
      if (file) await tail()
    }).catch((e) => log('subagent log read failed', e?.message || e))
    return busy
  }

  const loop = () => { if (stopped) return; tick().finally(() => { if (!stopped) timer = setTimeout(loop, POLL_MS) }) }
  loop()

  return {
    flush: tick,
    async stop() {
      stopped = true
      clearTimeout(timer)
      await busy
      // One last look: the child writes its final lines as it exits.
      await tick()
      if (partial.trim()) { emitRecords(parseLines(partial)); partial = '' }
      if (!file) onPatch?.({ log: 'none' })
      else claim(file, -1)
      return !!file
    },
    get file() { return file },
  }
}
