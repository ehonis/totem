// totems/core.ts — what makes a scheduled job a totem.
//
// A totem is a job (jobs/store.ts) that keeps living between runs: it has a
// memory file it maintains itself, a chat thread the owner talks to it in, and
// it decides on each run whether anything is worth a notification. Every job is
// a totem; the ones that run a code runner or a skill (the WHOOP sync, the daily
// brief) keep doing exactly what they did, and gain the chat and the history.
// An "agent totem" — an inline prompt, which is what the builder makes — gets
// the full treatment: memory, the notify protocol, and its runs posted to its
// chat.
//
// Pure functions only, so the rules are testable without spawning an agent:
//
//   totemRunPrompt   — one scheduled run's prompt.
//   parseRunReply    — the report, plus a NOTIFY decision or QUIET.
//   totemChatBlock   — what a chat with a totem knows about it.
//   builderPrompt    — the builder's brief: draft a totem and recommend models.
//   parseBuilderReply— the builder's JSON, validated against the live catalog.
//                     (totems/drafts.ts keeps an unfinished design between visits.)
//   costTier         — a model's rough price class, for "cheapest that works".
//   totemsRule / parseProposals — how any chat proposes a change to a totem.
//   totemsChatRule / totemAskPrompt — totems brought into a chat (group chats).

import { normalizeTrigger } from '../jobs/triggers.ts'
import { memoryEditable, memoryRef } from '../chat/memory-ref.ts'

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')

export const TASK_TYPES = ['watcher', 'researcher', 'analyst', 'writer', 'organiser', 'coach', 'coder', 'other']

// --- cost -------------------------------------------------------------------
// A rough price class from the model id, cheapest first. It does not need to be
// exact: it orders the builder's recommendations and catches an obviously
// expensive pick for a job that runs every 15 minutes.
//   1 — small/fast: Luna, Haiku, mini, nano, flash, Composer, free models
//   2 — standard: Sonnet, GPT-x, Gemini Pro, most others
//   3 — frontier: Opus, Sol, Max, Fable, o-series, "pro"/"ultra"
export function costTier(modelId = '', driver = '') {
  const id = String(modelId).toLowerCase()
  if (driver === 'opencode' && /free|:free|big-pickle|grok-code/.test(id)) return 1
  if (/(luna|haiku|mini|nano|flash|lite|small|composer|instant|spark)/.test(id)) return 1
  if (/(opus|sol\b|-sol|max\b|-max|fable|ultra|\bo\d|-pro\b|pro-|deep-?think|heavy)/.test(id)) return 3
  return 2
}

export const COST_LABEL = { 1: 'Low cost', 2: 'Medium cost', 3: 'High cost' }

// --- runs -------------------------------------------------------------------

const NOTIFY_RULES = `HOW TO END THIS RUN: finish your reply with exactly one of these as the last line:
NOTIFY: <title, under 60 characters> | <one or two sentences for the owner's phone>
QUIET
Use NOTIFY only when there is something the owner would want to be interrupted for right now (the thing you watch changed, a threshold was crossed, a deadline is close, you found what you were looking for). Use QUIET when nothing new happened, which is the normal case. Never notify twice about the same thing: your memory says what you already told him.`

/**
 * One run of an agent totem. `recentRuns` are the last few run records
 * (newest last); their previews are how the totem knows what it said lately.
 * A run its watch started carries `trigger: 'watch'` and the `event` it saw.
 *
 * The memory stays inline here and in totemAskPrompt, unlike in chats: a run is
 * a fresh session (never resumed), so it is sent once per run rather than once
 * per turn, and it is the run's state (what it saw last, what it already told
 * him), which every run needs to tell what changed and not notify twice.
 */
export function totemRunPrompt({ totem, memory = '', memoryPath = '', filesDir = '', recentRuns = [], browser = false, trigger = 'schedule', event = '', writing = '' }: {
  totem?: any, memory?: string, memoryPath?: string, filesDir?: string, recentRuns?: any[], browser?: boolean, trigger?: string, event?: string, writing?: string,
} = {}) {
  const wakes = totem.trigger ? `when something it watches changes (${totem.scheduleLabel})` : `on a schedule (${totem.scheduleLabel || 'on its schedule'})`
  const lines = [
    `You are "${totem.name}", one of the owner's totems: a standing agent that wakes ${wakes} to do one job for him, and remembers between runs.`,
    `YOUR JOB (written for you by the owner; follow it):\n${String(totem.prompt || totem.description || '').trim()}`,
  ]
  if (trigger === 'watch' && event) {
    lines.push(`WHAT WOKE YOU: your watch saw a change. This is why you are running now; act on it.\n${String(event).trim()}`)
  } else if (trigger === 'manual') {
    lines.push(totem.trigger
      ? 'WHAT WOKE YOU: the owner started this run by hand, not a change. Check the current state and do your job as if it had just changed.'
      : 'WHAT WOKE YOU: the owner started this run by hand.')
  }
  const mem = String(memory || '').trim()
  lines.push(
    `YOUR MEMORY (${memoryPath}):\n${mem || '(empty: this is your first run)'}\n` +
    'Keep that file current with your file tools before you finish: what you checked, the last values or state you saw (so the next run can tell what changed), what you already notified him about, and anything he told you in chat. Short dated bullets; rewrite rather than endlessly append.',
  )
  const history = recentRuns.filter((r) => r && r.status !== 'running').slice(-5)
  if (history.length) {
    lines.push(`YOUR LAST RUNS (oldest first):\n${history.map((r) => `- ${new Date(r.startedAt).toISOString()} ${r.status}${r.preview ? `: ${String(r.preview).replace(/\s+/g, ' ').slice(0, 240)}` : ''}${r.error ? ` (error: ${String(r.error).slice(0, 160)})` : ''}`).join('\n')}`)
  }
  lines.push(browser
    ? 'WEB: You may use the headless browser tools for pages that need JavaScript, as well as plain fetches and web search.'
    : 'WEB: Use web search and plain page fetches for anything online. There is no browser in this run.')
  lines.push(...totemReachLines(totem, filesDir))
  // The owner's writing skill (skills/writing.ts), for a run that drafts something to send.
  if (writing) lines.push(writing)
  lines.push('Work on your own: nobody is watching this run, so never ask a question. If you are blocked, say what is missing in the report and NOTIFY him once.')
  lines.push('Write a short report of what you did and found (a few lines, plain text), then the closing line.')
  lines.push(NOTIFY_RULES)
  return lines.join('\n\n')
}

/**
 * Where a totem's run may write, and what to say when its Access setting stops a
 * command. Nothing can approve a command in an unattended run, so a refusal is
 * final: the fix is the owner raising Access in the totem's settings, which the
 * agent cannot do itself.
 */
export function totemReachLines(totem, filesDir = '') {
  const out = []
  if (filesDir) out.push(`FILES: Save anything you make for him (a script, a report, a CSV) in ${filesDir} (create it if missing). He opens it from your chat's Files panel on any device; a file saved anywhere else is out of his reach.`)
  if (totem?.access !== 'full') {
    out.push('ACCESS: Commands and file writes outside your memory and files folder may be refused in this run, and nothing can approve them while it runs. '
      + 'If one your job needs is refused, do not retry it in other forms: say in the report which commands were refused and that he can allow them by setting Access to Full in your settings, and notify once.')
  }
  return out
}

/** Split a run's reply into the report and the notify decision. */
export function parseRunReply(text) {
  const raw = String(text || '').trim()
  const lines = raw.split('\n')
  let notify = null
  let quiet = false
  // The decision is the last non-empty line; tolerate Markdown around it.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].replace(/^[\s*_`>-]+|[\s*_`]+$/g, '')
    if (!line) continue
    const m = /^NOTIFY:\s*(.+)$/i.exec(line)
    if (m) {
      const [title, ...rest] = m[1].split('|')
      notify = { title: title.trim().slice(0, 80) || 'Totem update', body: rest.join('|').trim().slice(0, 400) }
      lines.splice(i, 1)
    } else if (/^QUIET\.?$/i.test(line)) {
      quiet = true
      lines.splice(i, 1)
    }
    break
  }
  return { report: lines.join('\n').trim(), notify, quiet }
}

// --- chat with a totem ----------------------------------------------------------

/**
 * What a chat with a totem knows about it. Sent on every turn of a resumed chat,
 * so the memory is named, not pasted (`memory` is memoryFileStats() from
 * chat/memory-ref.ts): the agent reads the file when the question turns on what
 * the totem has seen or been told. Runs and asks still get it inline (above).
 */
export function totemChatBlock({ totem, memory = null, recentRuns = [] }: { totem?: any, memory?: any, recentRuns?: any[] } = {}) {
  const runs = recentRuns.filter((r) => r && r.status !== 'running').slice(-5)
  return [
    `TOTEM: This chat is the owner talking to his totem "${totem.name}" (id ${totem.id}). You are that totem: answer as it, from what it knows.`,
    `Its job: ${String(totem.prompt || totem.description || '').trim() || '(no instructions yet)'}`,
    `Schedule: ${totem.scheduleLabel || 'not scheduled'}${totem.enabled ? '' : ' (paused)'}.`,
    memoryRef('Its memory', memory, 'what the totem has checked, seen, notified about or been told between runs'),
    runs.length ? `Its last runs:\n${runs.map((r) => `- ${new Date(r.startedAt).toISOString()} ${r.status}${r.preview ? `: ${String(r.preview).replace(/\s+/g, ' ').slice(0, 300)}` : ''}`).join('\n')}` : 'It has not run yet.',
    `When he tells you something to keep in mind (another item to watch, a preference, a correction), ${memoryEditable(memory) ? 'write it into that memory file with your file tools (read it first) and say so in a sentence' : 'say so in a sentence; this run cannot edit that file'}. To change the job itself or its schedule, propose it as described under TOTEMS below instead of only describing it.`,
  ].join('\n\n') + '\n\n'
}

// --- proposals from any chat ---------------------------------------------------

const PROPOSAL_FENCE = /```totem-proposal\s*\n([\s\S]*?)```/g

/**
 * The rule every web chat carries when the owner has totems: how to offer a
 * change. The bridge turns the fenced block into a card with Accept.
 */
export function totemsRule(totems) {
  const list = (totems || []).filter((t) => t && t.id).slice(0, 40)
  if (!list.length) return ''
  const rows = list.map((t) => `- ${t.id}: ${t.name}${t.description ? ` (${String(t.description).slice(0, 100)})` : ''}`).join('\n')
  return `TOTEMS: The owner has standing agents ("totems") that run on schedules:\n${rows}\n` +
    'When something in this chat belongs in one of them (he says to add to it, or mentions something a totem plainly should track), offer the change: put a block like this at the very end of your reply, one block per totem, and also say in a sentence what you are proposing:\n' +
    '```totem-proposal\n{"totemId": "<id from the list>", "summary": "<one line he will see on the card>", "memoryNote": "<a line to add to its memory, optional>", "instructions": "<the full new instructions, only if the job itself changes>"}\n```\n' +
    'Only propose; never claim the totem was changed. Do not propose anything he did not mention or clearly imply.'
}

/** Pull proposal blocks out of a reply. Returns the cleaned text and the proposals. */
export function parseProposals(text, knownIds = null) {
  const proposals = []
  const cleaned = String(text || '').replace(PROPOSAL_FENCE, (_, body) => {
    try {
      const p = JSON.parse(body.trim())
      const totemId = str(p.totemId, 64)
      if (!totemId || (knownIds && !knownIds.has(totemId))) return ''
      const out: { totemId: string, summary: string, memoryNote?: string, instructions?: string } = { totemId, summary: str(p.summary, 200).trim() || 'Update this totem' }
      const note = str(p.memoryNote, 1000).trim()
      const instructions = str(p.instructions, 8000).trim()
      if (note) out.memoryNote = note
      if (instructions) out.instructions = instructions
      if (out.memoryNote || out.instructions) proposals.push(out)
    } catch { /* a malformed block is dropped, not shown raw */ }
    return ''
  })
  return { text: cleaned.replace(/\n{3,}/g, '\n\n').trim(), proposals }
}

// --- totems in any chat ------------------------------------------------------------
// Any chat can bring totems in: the chat's agent (the host) finds them with
// totems__list and asks one with totems__ask, which runs that totem on its own
// account and model, with its memory and tools, and joins it to the chat. A chat
// with members is a group chat; its host coordinates them.

/** Only agent totems (an inline prompt) can be asked; a built-in or skill job has no voice. */
export const askableTotem = (job) => !!job && !job.runner && !job.skillId && !!String(job.prompt || '').trim()

export const MAX_CHAT_MEMBERS = 12

/** A chat's member list, cleaned: job ids, no repeats, capped. */
export function normalizeMembers(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const v of raw) {
    const id = typeof v === 'string' ? v.slice(0, 64) : ''
    if (/^[A-Za-z0-9_-]{1,64}$/.test(id) && !out.includes(id)) out.push(id)
  }
  return out.slice(0, MAX_CHAT_MEMBERS)
}

const oneLine = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n)

/**
 * What the host of a chat knows about totems. `members` are the totems already in
 * this chat (job records); `others` says how many more exist for totems__list to find.
 * Empty when there is nothing to say.
 */
export function totemsChatRule({ chatId, members = [], others = 0 }) {
  const parts = []
  const ask = `totems__ask {"chat": "${chatId}", "totem": "<id>", "message": "<what you need from it>"}`
  if (members.length) {
    const rows = members.map((t) => `- ${t.name} (id ${t.id})${t.description ? `: ${oneLine(t.description, 140)}` : ''}${t.enabled === false ? ' [paused, still answers]' : ''}`).join('\n')
    parts.push(
      `GROUP CHAT: these totems are in this chat with the owner:\n${rows}\n` +
      `You host it. When he addresses one of them by name or @name, or a request falls within one's job, ask it with ${ask} and let it answer from its own memory and tools. ` +
      'Ask several when the job needs them, and pass one\'s answer to the next so they build on each other. ' +
      'Each answer is shown in the chat under that totem\'s name, so never repeat it; add only what ties the answers together, what is still missing, or the result they produced together. ' +
      'When he talks to you or to nobody in particular, answer yourself.',
    )
  }
  if (others > 0) {
    parts.push(
      `${members.length ? 'OTHER TOTEMS' : 'TOTEMS'}: the owner has ${others} ${members.length ? 'more ' : ''}standing agent${others === 1 ? '' : 's'} (totems), each with its own job, memory and tools. ` +
      `totems__list finds them. When a request is plainly one a totem is for, or needs what one has seen, ask it with ${ask}; that also brings it into this chat. ` +
      'Do not bring totems in for things you can do directly.',
    )
  }
  if (!parts.length) return ''
  parts.push('An ask can take minutes. If totems__ask returns status "working", call totems__wait {"askId": "<its askId>"} until it answers.')
  return parts.join('\n\n')
}

/**
 * One totem answering in a chat it was brought into. `transcript` is the chat's
 * recent messages ([{role, content}], oldest first); `others` the names of the
 * other totems in it.
 */
export function totemAskPrompt({ totem, memory = '', memoryPath = '', filesDir = '', recentRuns = [], chatTitle = '', others = [], transcript = [], message = '', browser = false, writing = '' }) {
  const runs = recentRuns.filter((r) => r && r.status !== 'running').slice(-5)
  // A wake (chat/waits.ts) is Totem's message about a wait the chat set, not the owner's words.
  const convo = transcript.slice(-10).map((m) => `${m.role === 'user' ? (m.wake ? 'Totem (a wait the chat set; not the owner)' : 'Owner') : 'Host'}: ${String(m.content || '').trim().slice(0, 900)}`).filter((l) => !/:\s*$/.test(l))
  return [
    `You are "${totem.name}", one of the owner's totems: a standing agent with one job, your own memory, and your own tools. The owner's chat${chatTitle ? ` "${oneLine(chatTitle, 80)}"` : ''} has brought you in${others.length ? ` alongside ${others.join(', ')}` : ''}, and its host agent is asking you something.`,
    `YOUR JOB:\n${String(totem.prompt || totem.description || '').trim()}`,
    `YOUR MEMORY (${memoryPath}):\n${String(memory || '').trim() || '(empty)'}`,
    runs.length ? `YOUR LAST RUNS:\n${runs.map((r) => `- ${new Date(r.startedAt).toISOString()} ${r.status}${r.preview ? `: ${oneLine(r.preview, 300)}` : ''}`).join('\n')}` : 'You have not run on your schedule yet.',
    convo.length ? `THE CHAT SO FAR (oldest first):\n${convo.join('\n')}` : '',
    `THE HOST ASKS YOU:\n${String(message || '').trim()}`,
    browser ? 'WEB: You may use the browser tools, plain fetches and web search.' : 'WEB: Use web search and plain page fetches for anything online.',
    ...totemReachLines(totem, filesDir),
    writing,
    'Answer as yourself, in the first person, from what you know and what your tools can find now. Your answer is shown in the chat under your name, to the owner and the other totems, so write it for them: plain, short (a few short paragraphs or a list), Markdown allowed. ' +
    'Do the work rather than describing it. Never ask the host a question you could answer yourself; if something is missing, say what. ' +
    'If you learned something you will need on your next run, update your memory file before you finish. Do not end with NOTIFY or QUIET: this is a conversation, not a run.',
  ].filter(Boolean).join('\n\n')
}

/** Append a dated note to a memory file's text. */
export function appendMemoryNote(memory, note, date = new Date()) {
  const day = date.toISOString().slice(0, 10)
  const base = String(memory || '').trimEnd()
  const heading = '## From chat'
  const line = `- ${day}: ${String(note).replace(/\s+/g, ' ').trim()}`
  if (base.includes(heading)) return `${base.replace(heading, `${heading}\n${line}`)}\n`
  return `${base}${base ? '\n\n' : ''}${heading}\n${line}\n`
}

// --- the builder -----------------------------------------------------------------

/**
 * `catalog` is [{provider, driver, name, models: [{id, name}]}] for every enabled
 * account. The builder must pick models from it, so a recommendation can always run.
 *
 * The builder is a short conversation. The first turn designs from `description`;
 * later turns pass the `draft` as it stands now (with the owner's own edits), the
 * `conversation` so far ([{role: 'owner'|'builder', text}]) and his new `message`,
 * and the builder returns the whole draft again, revised.
 */
export function builderPrompt({ description, catalog = [], timezone = 'UTC', draft = null, conversation = [], message = '' }) {
  const accounts = catalog.map((a) => {
    const models = (a.models || []).slice(0, 25).map((m) => `${m.id}${m.name && m.name !== m.id ? ` (${m.name})` : ''} [cost ${costTier(m.id, a.driver)}]${m.note ? ` — ${m.note}` : ''}`)
    return `- account "${a.provider}" (${a.name}, ${a.driver}): ${models.length ? models.join(', ') : '(its default model only; use model "")'}`
  }).join('\n')
  const revising = !!(draft && String(message || '').trim())
  return `You design "totems": standing AI agents that wake on a schedule to do one job for the owner, keep their own memory between runs, and notify his phone only when something matters. ${revising ? 'You are designing one with him in a short conversation: he described it, you drafted it and may have asked questions, and he has now replied. Revise the draft to match what he said.' : 'He described the totem he wants below. Design it.'}

You may look around this machine read-only to ground the design (find a repository he names, check a path exists, read a config) but never change anything. Totem runs on this one machine: if the job touches other machines, use how he says they are reached (an ssh host alias, a URL) and ask when he has not said.

Choose:
- name: 2-4 words, Title Case.
- summary: one line under 90 characters saying what it does for him, in plain words ("Tells you when the jacket is back in stock").
- icon: one Tabler icon name (e.g. eye, chart-line, file-text, shopping-cart, bell, news, briefcase, heartbeat, search).
- taskType: one of ${TASK_TYPES.join(', ')}.
- instructions: the totem's standing brief in second person ("You watch…"), specific and complete: what to check, where, what counts as worth telling him, and what to keep in memory so the next run can tell what changed. 4-12 sentences.
- schedule: one of {"type":"interval","everyMinutes":N} (N ≥ 15), {"type":"daily","time":"HH:MM"}, {"type":"weekly","time":"HH:MM","days":[0-6, Sunday=0]}, {"type":"window","from":"HH:MM","to":"HH:MM","everyMinutes":N,"days":[...]}. Times are ${timezone}. Pick the least frequent schedule that still does the job: a stock watch every 30-60 minutes, a daily digest once a day.
- trigger: null, or a watch when the job is "when X changes, do Y" and X is one or more git branches or web pages. A watch is checked without AI every few minutes and wakes the totem only when something it watches changes, which is far cheaper than polling with a model. {"type":"watch","everyMinutes":N,"sources":[…]} where each source is {"kind":"git","repo":"<absolute checkout path or https/ssh remote URL>","ref":"<branch>"} (a local checkout watches its origin remote) or {"kind":"url","url":"https://…","contains":"<text whose appearance or disappearance matters, optional>"}. List every repo or page he named as its own source (up to 20) in one watch; never drop some to fit. N ≥ 1, or ≥ 5 when any source is a page. One check covers them all and a run is told which ones changed. With a trigger, schedule is ignored. Use the paths and URLs he gave; never invent one (leave trigger null and ask in questions instead). If he wants Totem itself redeployed when its main branch changes, do not design an agent for it: the built-in "Deploy Totem" totem does that (an agent restarting Totem would cut off its own run); say so in questions.
- browser: true only if the job needs pages that load with JavaScript (store pages, dashboards); plain fetches and web search cover most things.
- access: "full" only if the job must run shell commands that reach other machines (ssh), read system state beyond simple reads, or write files outside its memory and files folder; otherwise null. Full lets an unattended run do anything his account can, so never choose it for a job that only reads the web or Totem's own data.
- notify: "agent" (the totem decides when to notify; right for watchers), "always" (every run sends its report; right for digests), or "errors".
- recommendations: 2-4 model choices from the accounts below, cheapest first, that can do THIS job well. The goal is the lowest cost that still gets it right: a simple check or a short digest needs a small fast model; deep analysis or long writing needs a stronger one. For each: {"provider": account id, "model": model id exactly as listed (or "" for the account default), "effort": "low"|"medium"|"high"|"", "why": one short sentence}.
- questions: what you need him to answer to get the job right (at most 3, each one short and concrete, e.g. "Which machines have it checked out, and what ssh alias reaches each?"). Ask when the scope is genuinely unclear or a detail would otherwise be guessed (a path, a host, a threshold, what counts as worth telling him); fill in sensible defaults for the rest. Do not ask again what he already answered. [] when nothing is open.
- reply: one to three sentences to him, plain text: ${revising ? 'what you changed in response to his message' : 'what you designed'}, and, if you have questions, that the draft assumes defaults until he answers.

Accounts and models:
${accounts || '(none listed: use provider "default" and model "")'}

Reply with only a JSON object with exactly those keys, no prose and no code fence.

His description:
${String(description || '').slice(0, 4000)}${revising ? revisionContext({ draft, conversation, message }) : ''}`
}

// The draft is re-sent as JSON so his own edits (a renamed totem, rewritten
// instructions, a changed schedule) survive the revision.
function revisionContext({ draft, conversation, message }) {
  const { recommendations, questions, reply, ...design } = draft || {}
  const turns = (conversation || []).slice(-12).map((m) => `${m.role === 'owner' ? 'Owner' : 'You'}: ${String(m.text || '').slice(0, 2000)}${m.questions?.length ? `\n  (you asked: ${m.questions.join(' / ')})` : ''}`).join('\n')
  return `

The conversation so far:
${turns || '(none)'}

The draft as it stands now, including any edits he made himself (keep those unless his message changes them):
${JSON.stringify(design, null, 2).slice(0, 12000)}

His new message:
${String(message).slice(0, 4000)}`
}

function extractJson(text) {
  const raw = String(text || '').trim()
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/.exec(raw)
  const body = fenced ? fenced[1] : raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)
  return JSON.parse(body)
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

function cleanSchedule(s) {
  if (!s || typeof s !== 'object') return { type: 'daily', time: '09:00' }
  const every = Math.max(15, Math.min(24 * 60, Math.round(Number(s.everyMinutes) || 60)))
  const days = Array.isArray(s.days) ? [...new Set(s.days.map(Number).filter((d) => d >= 0 && d <= 6))] : undefined
  if (s.type === 'interval') return { type: 'interval', everyMinutes: every }
  if (s.type === 'weekly' && HHMM.test(s.time)) return { type: 'weekly', time: s.time, days: days?.length ? days : [1] }
  if (s.type === 'window' && HHMM.test(s.from) && HHMM.test(s.to)) return { type: 'window', from: s.from, to: s.to, everyMinutes: every, ...(days?.length ? { days } : {}) }
  return { type: 'daily', time: HHMM.test(s.time) ? s.time : '09:00' }
}

/**
 * The builder's reply, made safe to create: unknown accounts and models are
 * dropped, the schedule is clamped (never more often than every 15 minutes), and
 * recommendations are re-sorted cheapest first. A reply with no usable
 * recommendation gets one from the cheapest model in the catalog.
 */
export function parseBuilderReply(text, { catalog = [], description = '' } = {}) {
  const j = extractJson(text)
  const accounts = new Map(catalog.map((a) => [a.provider, a]))
  const recs = []
  for (const r of Array.isArray(j.recommendations) ? j.recommendations : []) {
    const account = accounts.get(r?.provider)
    if (!account) continue
    const model = str(r.model, 120)
    const listed = !model || !(account.models || []).length || account.models.some((m) => m.id === model)
    if (!listed) continue
    const label = model ? ((account.models || []).find((m) => m.id === model)?.name || model) : `${account.name} default`
    if (recs.some((x) => x.provider === account.provider && x.model === model)) continue
    recs.push({
      provider: account.provider, model, effort: ['low', 'medium', 'high'].includes(r.effort) ? r.effort : '',
      label, account: account.name, driver: account.driver, cost: costTier(model, account.driver), why: str(r.why, 240),
    })
  }
  if (!recs.length) {
    const cheapest = catalog.flatMap((a) => (a.models || []).map((m) => ({ a, m }))).sort((x, y) => costTier(x.m.id, x.a.driver) - costTier(y.m.id, y.a.driver))[0]
    if (cheapest) recs.push({ provider: cheapest.a.provider, model: cheapest.m.id, effort: 'low', label: cheapest.m.name || cheapest.m.id, account: cheapest.a.name, driver: cheapest.a.driver, cost: costTier(cheapest.m.id, cheapest.a.driver), why: 'The lowest-cost model available.' })
  }
  // Stable: the builder's own order breaks ties within a price class.
  recs.sort((a, b) => a.cost - b.cost)
  const notify = ['agent', 'always', 'errors'].includes(j.notify) ? j.notify : 'agent'
  return {
    name: str(j.name, 80).trim() || 'New Totem',
    summary: str(j.summary, 120).trim(),
    icon: /^[a-z0-9-]{1,40}$/.test(j.icon) ? j.icon : 'sparkles',
    taskType: TASK_TYPES.includes(j.taskType) ? j.taskType : 'other',
    instructions: str(j.instructions, 8000).trim() || String(description).trim(),
    schedule: cleanSchedule(j.schedule),
    trigger: normalizeTrigger(j.trigger),
    browser: j.browser === true,
    access: j.access === 'full' ? 'full' : null,
    notify,
    recommendations: recs.slice(0, 4),
    questions: (Array.isArray(j.questions) ? j.questions : []).map((q) => str(q, 300)).filter(Boolean).slice(0, 3),
    reply: str(j.reply, 1000).trim(),
  }
}
