// chat/store.ts — chat threads, one JSON file per thread.
//
// The bridge owns a thread's messages. A turn is a server-side run (chat/runs.ts)
// that appends the user message and the assistant reply itself, so closing the
// tab mid-answer — or sending a long task from the phone and locking it — loses
// nothing: the reply is written whether or not anyone is still watching.
//
// That is why a client PUT of an existing thread only merges *metadata* (title,
// kind, provider, model settings, pin). Before this, the browser was the writer:
// it PUT its whole local copy, the server normalised it down to {role, content},
// and the 30-second sync then replaced the browser's copy with that stripped
// version — tool rows and the chosen provider vanished from every thread.
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { normalizeAgent } from './subagents.ts'
import { normalizeMembers } from '../totems/core.ts'
import { logoUrl } from './tools.ts'
import { QUEUE_LIMIT } from './queue.ts'
import { normalizeSecretPart } from './secrets.ts'
import { APPROVAL_DECISIONS, APPROVAL_STATUSES } from './approvals.ts'
import { inboxMarker, normalizeInboxPart } from './inbox-outcome.ts'
import { validWakeMarker } from './waits.ts'
import { normalizeCompactionPart, normalizeContextUsage } from './context.ts'
import { plainRefs } from './refs.ts'
import { correctReplies } from './stats.ts'
import { MAX_TOOL_IMAGES } from './turn.ts'
import { VOICE_THREAD_ID } from './voice-chat.ts'

// `voice` is the one Voice chat, made only by the bridge (chat/voice-chat.ts).
const THREAD_KINDS = new Set(['regular', 'temporary', 'voice'])

export const validThreadId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0)

const MESSAGE_STATUSES = new Set(['streaming', 'done', 'error', 'stopped'])
const STAT_KEYS = ['ttftMs', 'input', 'cached', 'output', 'reasoning', 'apiMs', 'costUsd', 'costTotalUsd', 'apiTotalMs', 'tps', 'tools']
const TOOL_STATUSES = new Set(['running', 'done', 'error'])
const ATTACHMENT_KINDS = new Set(['image', 'file', 'text'])

export function normalizeAttachment(a) {
  if (!a || typeof a !== 'object' || !validThreadId(a.id)) return null
  const out: Record<string, any> = {
    id: a.id,
    name: str(a.name, 200) || 'file',
    mime: str(a.mime, 120) || 'application/octet-stream',
    size: num(a.size),
    kind: ATTACHMENT_KINDS.has(a.kind) ? a.kind : 'file',
  }
  // A pasted-text chip shows its first lines without fetching the file.
  if (a.preview) out.preview = str(a.preview, 400)
  return out
}

export function normalizePart(p, i = 0) {
  if (!p || typeof p !== 'object') return null
  // The context was compacted here (chat/context.ts): a divider in the reply.
  if (p.type === 'compaction') return normalizeCompactionPart(p)
  if (p.type === 'text') return typeof p.text === 'string' ? { type: 'text', text: p.text } : null
  if (p.type === 'image') return validThreadId(p.uploadId) ? { type: 'image', uploadId: p.uploadId, alt: str(p.alt, 200) } : null
  // A document the agent made this turn (a snapshot in uploads; `path` is where
  // the agent wrote it, for "it's saved at …").
  if (p.type === 'file') {
    if (!validThreadId(p.uploadId)) return null
    return { type: 'file', uploadId: p.uploadId, name: str(p.name, 200) || 'file', mime: str(p.mime, 120) || 'application/octet-stream', size: num(p.size), ...(p.path ? { path: str(p.path, 600) } : {}) }
  }
  // A chart the agent rendered inline (chat/visuals.ts); the page is the upload.
  if (p.type === 'visual') {
    if (!validThreadId(p.uploadId)) return null
    const height = Math.min(2000, Math.max(80, Math.round(num(p.height) || 320)))
    return { type: 'visual', id: str(p.id, 64) || p.uploadId, uploadId: p.uploadId, title: str(p.title, 200) || 'Chart', height }
  }
  // A change to a totem the agent proposed (totems/core.ts); the owner accepts or dismisses it.
  if (p.type === 'totem-proposal') {
    const totemId = str(p.totemId, 64)
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(totemId)) return null
    const out: Record<string, any> = { type: 'totem-proposal', id: str(p.id, 64) || `p${i}`, totemId, summary: str(p.summary, 200), status: ['pending', 'accepted', 'dismissed'].includes(p.status) ? p.status : 'pending' }
    if (p.memoryNote) out.memoryNote = str(p.memoryNote, 1000)
    if (p.instructions) out.instructions = str(p.instructions, 8000)
    if (p.totemName) out.totemName = str(p.totemName, 80)
    return out
  }
  // A pull request the change-totem flow opened (dev/change.ts → prCard).
  if (p.type === 'change-pr') {
    const url = str(p.url, 300)
    if (!/^https:\/\/[^\s/]+\/[^\s]+\/pull\/\d+$/.test(url)) return null
    const checks = p.checks && typeof p.checks === 'object' ? p.checks : {}
    return {
      type: 'change-pr', id: str(p.id, 64) || `c${i}`, url, number: num(p.number), title: str(p.title, 300), branch: str(p.branch, 200),
      head: str(p.head, 64), files: num(p.files),
      checks: { state: ['none', 'pending', 'success', 'failure'].includes(checks.state) ? checks.state : 'none', passed: num(checks.passed), failed: num(checks.failed), pending: num(checks.pending) },
      warnings: (Array.isArray(p.warnings) ? p.warnings : []).filter((w) => typeof w === 'string').map((w) => w.slice(0, 600)).slice(0, 5),
      createdAt: num(p.createdAt),
    }
  }
  // Questions the agent asked the owner (chat/questions.ts).
  if (p.type === 'questions') {
    const questions = (Array.isArray(p.questions) ? p.questions : []).map((q, j) => {
      if (!q || typeof q.question !== 'string' || !q.question.trim()) return null
      const options = (Array.isArray(q.options) ? q.options : [])
        .filter((o) => o && typeof o.label === 'string' && o.label.trim())
        .map((o) => ({ label: str(o.label, 200), ...(o.description ? { description: str(o.description, 1000) } : {}) }))
      return { id: str(q.id, 40) || `q${j + 1}`, header: str(q.header, 40) || `Question ${j + 1}`, question: str(q.question, 2000), options, ...(q.multiSelect === true ? { multiSelect: true } : {}) }
    }).filter(Boolean)
    if (!questions.length) return null
    const out: Record<string, any> = { type: 'questions', id: str(p.id, 64) || `q${i}`, questions, status: ['pending', 'answered', 'dismissed'].includes(p.status) ? p.status : 'pending', askedAt: num(p.askedAt) }
    if (p.answers && typeof p.answers === 'object') {
      const answers = {}
      for (const q of questions) {
        const list = Array.isArray(p.answers[q.id]) ? p.answers[q.id].filter((a) => typeof a === 'string').map((a) => a.slice(0, 8000)) : []
        if (list.length) answers[q.id] = list
      }
      out.answers = answers
    }
    // Uploads sent with an answer, by question id (chat/questions.ts).
    if (p.attachments && typeof p.attachments === 'object') {
      const attachments = {}
      for (const q of questions) {
        const list = (Array.isArray(p.attachments[q.id]) ? p.attachments[q.id] : [])
          .filter((a) => a && /^[A-Za-z0-9_-]{8,64}$/.test(a.id))
          .map((a) => ({ id: a.id, name: str(a.name, 200), mime: str(a.mime, 120), size: num(a.size) || 0, kind: ['image', 'text'].includes(a.kind) ? a.kind : 'file' }))
        if (list.length) attachments[q.id] = list
      }
      if (Object.keys(attachments).length) out.attachments = attachments
    }
    if (num(p.answeredAt)) out.answeredAt = num(p.answeredAt)
    return out
  }
  // A tool call waiting on the owner's approval, and what he decided (chat/approvals.ts).
  if (p.type === 'secret') return normalizeSecretPart(p)
  if (p.type === 'approval') {
    const id = str(p.id, 64)
    if (!id) return null
    const out: Record<string, any> = { type: 'approval', id, tool: str(p.tool, 200) || 'tool', title: str(p.title, 200) || 'Tool call', detail: str(p.detail, 600), status: APPROVAL_STATUSES.includes(p.status) ? p.status : 'expired', askedAt: num(p.askedAt) }
    for (const [key, max] of [['app', 80], ['reason', 1000], ['path', 600], ['input', 4000], ['toolUseId', 160], ['feedback', 8000]]) if (typeof p[key] === 'string' && p[key]) out[key] = str(p[key], max)
    if (logoUrl(p.logo)) out.logo = p.logo
    if (APPROVAL_DECISIONS.includes(p.decision)) out.decision = p.decision
    if (p.subagent === true) out.subagent = true
    if (p.once === true) out.once = true
    if (p.unsaved === true) out.unsaved = true
    if (num(p.decidedAt)) out.decidedAt = num(p.decidedAt)
    return out
  }
  // An inbox proposal this reply staged, and what the owner decided (chat/inbox-outcome.ts).
  if (p.type === 'inbox') return normalizeInboxPart(p)
  // Something the owner sent while the reply was running (chat/steer.ts).
  if (p.type === 'steer') {
    const attachments = (Array.isArray(p.attachments) ? p.attachments : []).map(normalizeAttachment).filter(Boolean).slice(0, 20)
    const text = typeof p.text === 'string' ? str(p.text, 20_000) : ''
    if (!text.trim() && !attachments.length) return null
    return { type: 'steer', id: str(p.id, 64) || `s${i}`, text, via: p.via === 'restart' ? 'restart' : 'live', createdAt: num(p.createdAt), ...(attachments.length ? { attachments } : {}) }
  }
  if (p.type !== 'tool') return null
  const out: Record<string, any> = {
    type: 'tool',
    id: str(p.id, 160) || `t${i}`,
    kind: str(p.kind, 80) || 'tool',
    title: str(p.title, 200) || 'Tool call',
    detail: str(p.detail, 600),
    status: TOOL_STATUSES.has(p.status) ? p.status : 'done',
  }
  if (p.server) out.server = str(p.server, 80)
  if (p.tool) out.tool = str(p.tool, 120)
  // A connector's own name and logo (chat/tools.ts connectorLook).
  if (p.app) out.app = str(p.app, 80)
  if (logoUrl(p.logo)) out.logo = p.logo
  if (p.input) out.input = str(p.input, 4000)
  if (p.output) out.output = str(p.output, 8000)
  if (num(p.startedAt)) out.startedAt = num(p.startedAt)
  if (num(p.endedAt)) out.endedAt = num(p.endedAt)
  // Pictures the call returned: the agent's looking, shown only when the card is opened.
  const images = (Array.isArray(p.images) ? p.images : []).filter((im) => validThreadId(im?.uploadId)).slice(0, MAX_TOOL_IMAGES).map((im) => ({ uploadId: im.uploadId }))
  if (images.length) out.images = images
  // The agent this call started, and what it did (chat/subagents.ts).
  const agent = normalizeAgent(p.agent)
  if (agent) out.agent = agent
  return out
}

// False when a list that may name uploads is there as something else. normalizeThread would
// drop it, and with it the only mention of those files.
function wholeLists(raw) {
  const ok = (list, each = (_: any) => true) => list == null || (Array.isArray(list) && list.every((x) => !x || each(x)))
  // A questions part keeps its files by question id; a steer part, in one list.
  const partFiles = (p) => (p.type === 'questions' ? Object.values(p.attachments || {}).every((list) => ok(list)) : p.type !== 'steer' || ok(p.attachments))
  return ok(raw.messages, (m) => ok(m.attachments) && ok(m.parts, (p) => ok(p.images) && partFiles(p)))
    && ok(raw.queue, (q) => ok(q.attachments))
}

// A message saved before ids existed gets one from its position, so it reads the
// same id every time (a random one would change on every list and break edits).
export function normalizeMessage(m, i = 0) {
  if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null
  const out: Record<string, any> = {
    id: validThreadId(m.id) ? m.id : `msg-${i}`,
    role: m.role,
    content: typeof m.content === 'string' ? m.content : '',
    createdAt: num(m.createdAt) || 0,
  }
  if (Array.isArray(m.attachments)) {
    const list = m.attachments.map(normalizeAttachment).filter(Boolean).slice(0, 20)
    if (list.length) out.attachments = list
  }
  if (Array.isArray(m.parts)) {
    const parts = m.parts.map((p, j) => normalizePart(p, j)).filter(Boolean)
    if (parts.length) out.parts = parts
  }
  if (m.role === 'assistant') {
    if (MESSAGE_STATUSES.has(m.status)) out.status = m.status
    if (m.error) out.error = str(m.error, 2000)
    if (m.provider) out.provider = str(m.provider, 80)
    // The other computer it ran on, and that computer's name then (docs/agent-hosts.md).
    if (HOST_RE.test(m.host || '')) {
      out.host = m.host
      if (m.hostName) out.hostName = str(m.hostName, 40)
    }
    if (m.model) out.model = str(m.model, 120)
    if (num(m.durationMs)) out.durationMs = num(m.durationMs)
    // Older replies: which lane the retired Auto/Instant/Thinking presets chose, so the reply can say so.
    if (m.route === 'instant' || m.route === 'thinking') out.route = m.route
    if (num(m.level)) out.level = Math.min(5, Math.round(num(m.level)))
    if (num(m.power)) out.power = Math.min(5, Math.round(num(m.power)))
    // The effort it ran at and what it cost (chat/stats.ts), for the reply's stats panel.
    if (m.effort) out.effort = str(m.effort, 20)
    if (m.stats && typeof m.stats === 'object') {
      const stats = {}
      for (const k of STAT_KEYS) if (typeof m.stats[k] === 'number' && Number.isFinite(m.stats[k]) && m.stats[k] >= 0) stats[k] = m.stats[k]
      if (Object.keys(stats).length) out.stats = stats
    }
    // How full the context window was after this reply's last request (chat/context.ts).
    const context = normalizeContextUsage(m.context)
    if (context) out.context = context
  }
  // `/compact`: a turn that compacts the session, drawn as a divider, never as a message.
  if (m.role === 'user' && m.command === 'compact') out.command = 'compact'
  // A totem's scheduled run, posted to its chat.
  if (m.run && typeof m.run === 'object') out.run = { trigger: str(m.run.trigger, 20), status: str(m.run.status, 20), notified: m.run.notified === true }
  if (m.mode && m.mode !== 'chat') out.mode = str(m.mode, 20)
  if (m.voice) out.voice = true
  // A voice hand-off (home/voice/): his words as Home Assistant heard them, and, on the
  // Voice chat's answer, the chat the hand-off started.
  if (m.role === 'user' && m.handoff === 'voice') out.handoff = 'voice'
  if (m.role === 'assistant' && validThreadId(m.handoffThreadId)) out.handoffThreadId = m.handoffThreadId
  // The owner's decision on, or reply about, an inbox proposal (chat/inbox-outcome.ts).
  const inbox = m.role === 'user' && inboxMarker(m.inbox)
  if (inbox) out.inbox = inbox
  // The message a finished wait posted to wake the chat (chat/waits.ts).
  const wake = m.role === 'user' && validWakeMarker(m.wake)
  if (wake) out.wake = wake
  return out
}

const LEGACY_PRESETS = new Set(['auto', 'instant', 'thinking'])

function normalizeModelSettings(settings) {
  if (!settings || typeof settings !== 'object') return null
  // Auto, Instant and Thinking are gone; a choice saved under one of them never
  // named the model, so drop it and let the chat fall back to the default.
  if (LEGACY_PRESETS.has(settings.preset)) return null
  const out = {}
  for (const key of ['modelId', 'speed', 'effort', 'context', 'access']) {
    if (typeof settings[key] === 'string' && settings[key].length <= 80) out[key] = settings[key]
  }
  return Object.keys(out).length ? out : null
}

// Messages waiting for the running reply to finish (chat/queue.ts). Written
// only by the bridge, never taken from a client's copy of the thread.
const HOST_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

function normalizeQueue(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const q of raw.slice(0, QUEUE_LIMIT)) {
    if (!q || typeof q !== 'object' || !validThreadId(q.id)) continue
    const attachments = (Array.isArray(q.attachments) ? q.attachments : []).map(normalizeAttachment).filter(Boolean).slice(0, 20)
    const text = str(q.text, 20_000)
    if (!text.trim() && !attachments.length) continue
    const item: Record<string, any> = { id: q.id, text, createdAt: num(q.createdAt) || Date.now() }
    if (attachments.length) item.attachments = attachments
    const provider = str(q.provider, 80)
    if (provider) item.provider = provider
    for (const key of ['model', 'effort']) if (str(q[key], 160)) item[key] = str(q[key], 160)
    const ms = normalizeModelSettings(q.modelSettings)
    if (ms) item.modelSettings = ms
    const inbox = inboxMarker(q.inbox)
    if (inbox) item.inbox = inbox
    // Where it runs (null: here), and whether the owner's gate let it in (docs/agent-hosts.md).
    if (q.host === null || HOST_RE.test(q.host || '')) item.host = q.host
    if (q.approved === true) item.approved = true
    out.push(item)
  }
  return out
}

// A provider's native session, and how many messages of the thread it has seen.
// `through` is what lets a thread move between providers: when Claude resumes a
// session that stopped at message 4 and Codex answered 5 and 6, those two are
// replayed as text before the new request instead of silently missing.
function normalizeSessions(raw) {
  if (!raw || typeof raw !== 'object') return null
  const out = {}
  for (const [provider, s] of Object.entries(raw as Record<string, any>)) {
    // `<account>@<computer>`: the same login's session on another computer (docs/agent-hosts.md).
    if (!/^[a-z0-9_-]{1,60}(@[a-z0-9][a-z0-9-]{0,63})?$/i.test(provider) || !s || typeof s.id !== 'string' || !/^[A-Za-z0-9._:-]{1,160}$/.test(s.id)) continue
    out[provider] = { id: s.id, through: Math.max(0, Math.floor(Number(s.through) || 0)) }
  }
  return Object.keys(out).length ? out : null
}

// Claude permission rules the owner allowed for the rest of a chat ("Always
// allow", chat/approvals.ts). Written only by the bridge, never by a client PUT.
function normalizeAllowedTools(raw) {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.filter((r) => typeof r === 'string' && /^[A-Za-z0-9_.:-]{1,200}(\(.{1,500}\))?$/s.test(r.trim())).map((r) => r.trim()))].slice(-200)
}

/** A task a chat can be linked to: a local task id, or a shared sheet row's id. */
export const validTaskRef = (id) => typeof id === 'string' && /^[A-Za-z0-9_:-]{1,160}$/.test(id)

const METADATA_KEYS = ['kind', 'title', 'icon', 'provider', 'modelSettings', 'pinned', 'expiresAt', 'projectId', 'totemId', 'members', 'projectContextOff', 'needsReply', 'keepUnread', 'settledOverride', 'settledAt', 'unsettledAt', 'snoozedUntil', 'snoozedAt', 'sourceKey', 'taskId']

function applyMetadata(thread, body, now) {
  // The Voice chat (chat/voice-chat.ts) stays the Voice chat: only the bridge makes one,
  // and nothing a client sends turns it into another kind or files it anywhere.
  const voice = thread.kind === 'voice'
  if (!voice && (body.kind === 'temporary' || body.kind === 'regular')) thread.kind = body.kind
  // The project this chat belongs to (chat/projects.ts); none = Home.
  if ('projectId' in body) {
    const p = str(body.projectId, 64)
    if (/^[A-Za-z0-9_-]{1,64}$/.test(p)) thread.projectId = p
    else delete thread.projectId
  }
  // The totem (a job id) whose chat this is; set once, when the thread is made.
  if ('totemId' in body) {
    const t = str(body.totemId, 64)
    if (/^[A-Za-z0-9_-]{1,64}$/.test(t)) thread.totemId = t
    else delete thread.totemId
  }
  // Totems brought into this chat (job ids), which makes it a group chat.
  // A totem's own chat is one-to-one and takes no members.
  if ('members' in body) {
    const members = normalizeMembers(body.members)
    if (members.length && !thread.totemId) thread.members = members
    else delete thread.members
  }
  if (voice) { delete thread.projectId; delete thread.totemId; delete thread.members }
  // A project, totem or group chat is always kept: temporary chats live outside them.
  if (thread.projectId || thread.totemId || thread.members) thread.kind = 'regular'
  if ('title' in body) {
    const title = str(body.title, 120).trim()
    if (title) thread.title = title
    else delete thread.title
  }
  // What an agent that made this chat (chats__create) called the thing it is
  // about, e.g. a ticket number, so making it again finds this one instead.
  if ('sourceKey' in body) {
    const key = str(body.sourceKey, 200).trim()
    if (key) thread.sourceKey = key
    else delete thread.sourceKey
  }
  // The owner's task this chat is working on (Chats panel → Tasks): a local
  // task's id, or a shared sheet row's ("sheet:<gid>:<row>:<hash>"). Many chats
  // may name one task; a chat names at most one.
  if ('taskId' in body) {
    const id = validTaskRef(body.taskId) ? body.taskId : ''
    if (id) thread.taskId = id
    else delete thread.taskId
  }
  // One of chat/thread-icons.ts's names, chosen by the title model.
  if ('icon' in body) {
    const icon = str(body.icon, 40)
    if (/^[a-z0-9-]{1,40}$/.test(icon)) thread.icon = icon
    else delete thread.icon
  }
  if ('provider' in body) {
    const p = str(body.provider, 80)
    if (p) thread.provider = p
    else delete thread.provider
  }
  if ('modelSettings' in body) {
    const ms = normalizeModelSettings(body.modelSettings)
    if (ms) thread.modelSettings = ms
    else delete thread.modelSettings
  }
  if ('pinned' in body) {
    if (body.pinned) thread.pinned = true
    else delete thread.pinned
  }
  // A project chat that reads none of the project's instructions, memory or
  // files, and adds nothing to them. Can be switched either way at any time.
  if ('projectContextOff' in body) {
    if (body.projectContextOff) thread.projectContextOff = true
    else delete thread.projectContextOff
  }
  // A finished reply the owner hasn't answered or marked read yet.
  if ('needsReply' in body) {
    if (body.needsReply) thread.needsReply = true
    else delete thread.needsReply
  }
  // Marked unread by hand, to come back to: opening the chat leaves it unread.
  // Means nothing on a chat that isn't unread, so it goes with needsReply.
  if ('keepUnread' in body) {
    if (body.keepUnread) thread.keepUnread = true
    else delete thread.keepUnread
  }
  if (!thread.needsReply) delete thread.keepUnread
  // Settled and snoozed, the way T3 Code parks threads (web/src/chat/settle.ts
  // reads them). `settledOverride` is the owner's word: 'settled' shelves the
  // chat, 'active' un-shelves it and keeps auto-settle off it until his next
  // message. The client sends every field a change touches, so an undo can put
  // back exactly what was there; nothing here has side effects.
  if ('settledOverride' in body) {
    if (body.settledOverride === 'settled' || body.settledOverride === 'active') thread.settledOverride = body.settledOverride
    else delete thread.settledOverride
  }
  for (const key of ['settledAt', 'unsettledAt', 'snoozedUntil', 'snoozedAt']) {
    if (!(key in body)) continue
    if (num(body[key])) thread[key] = num(body[key])
    else delete thread[key]
  }
  if (thread.settledOverride !== 'settled') delete thread.settledAt
  // The agent marked the request done (chat/done.ts). Written only by the
  // bridge: not in METADATA_KEYS, so a client PUT never sets it.
  if ('doneAt' in body) {
    if (num(body.doneAt)) thread.doneAt = num(body.doneAt)
    else delete thread.doneAt
  }
  // A snooze he set as he started the chat (`$snooze`): its own reply doesn't wake it
  // early. Written only by the bridge (not in METADATA_KEYS); a snooze a client sets
  // or clears afterwards is an ordinary one again.
  if ('snoozeHeld' in body) {
    if (body.snoozeHeld === true) thread.snoozeHeld = true
    else delete thread.snoozeHeld
  } else if ('snoozedUntil' in body) delete thread.snoozeHeld
  if (!thread.snoozedUntil) { delete thread.snoozedAt; delete thread.snoozeHeld }
  else if (!thread.snoozedAt) thread.snoozedAt = now
  if (thread.kind === 'temporary') thread.expiresAt = num(body.expiresAt) || thread.expiresAt || now
  else delete thread.expiresAt
}

/**
 * He wrote in the chat, by any way in: a message, a follow-up queued behind the
 * running reply, a steer into it, a voice turn, an answer to the agent's
 * questions, a reason for declining a tool call. A settled chat comes back to
 * the list, a snoozed one wakes with its timer gone, and either goes to the top
 * (`unsettledAt`). Taking it off the shelf by hand (settledOverride 'active')
 * lasts only until now, so auto-settle can have it again later, and what the
 * agent marked done (`doneAt`, chat/done.ts) is not done any more.
 * web/src/chat/settle.ts `ownerMessageChange` is the client's copy. Mutates `thread`.
 */
export function wakeOnOwnerMessage(thread, now = Date.now()) {
  if (thread.settledOverride === 'settled' || num(thread.snoozedUntil) > now) thread.unsettledAt = now
  delete thread.settledOverride
  delete thread.settledAt
  delete thread.snoozedUntil
  delete thread.snoozedAt
  delete thread.snoozeHeld
  delete thread.doneAt
}

// ---- Summaries and pages -------------------------------------------------
//
// A client lists chats from summaries and reads one chat a window at a time, the
// way T3 Code does: the list used to carry every message of every chat (tens of
// MB, re-sent every 30 s), which made the app slow to open and re-rendered every
// open reply on each poll.

// Parts a list needs from a chat it has not opened: what is waiting on the owner.
const SUMMARY_PART_TYPES = new Set(['inbox', 'questions', 'approval', 'secret'])
export const SUMMARY_TAIL = 3
export const SUMMARY_TEXT = 400

const pendingParts = (m) => (m.parts || []).filter((p) => SUMMARY_PART_TYPES.has(p.type) && p.status === 'pending')

function summaryMessage(m) {
  // A preview names an attached file by its name, never its totem-ref link (chat/refs.ts).
  const text = plainRefs(m.content)
  const out: Record<string, any> = { id: m.id, role: m.role, content: text.length > SUMMARY_TEXT ? `${text.slice(0, SUMMARY_TEXT)}…` : text, createdAt: m.createdAt }
  for (const k of ['status', 'error', 'provider', 'host', 'hostName', 'model', 'run', 'mode', 'voice', 'inbox', 'wake', 'command', 'handoff', 'handoffThreadId']) if (m[k] !== undefined) out[k] = m[k]
  if (m.attachments) out.attachments = m.attachments
  const parts = pendingParts(m)
  if (parts.length) out.parts = parts
  return out
}

/**
 * When the owner last wrote in the chat: his latest message, not a `/compact` the
 * bridge ran. Summaries and windows carry it (`lastOwnerAt`), since either can be cut
 * past that message; a finished task is measured against it (web/src/chat/settle.ts ownerAt).
 */
export function lastOwnerAt(messages = []) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'user' && m.command !== 'compact') return Number(m.createdAt) || 0
  }
  return 0
}

/**
 * A chat without its history: every field but `messages`, which keeps only the
 * last turn (from the last user message, at most SUMMARY_TAIL messages, text cut to
 * SUMMARY_TEXT), the parts still waiting on the owner (from any turn, an earlier
 * one as a stub with no text). `summary: true` tells a
 * client the messages are a preview, never to be shown as the chat.
 */
export function threadSummary(thread) {
  const { messages = [], ...rest } = thread
  const turnStart = (end) => {
    let at = end
    while (at > 0 && messages.length - at < SUMMARY_TAIL) {
      at--
      if (messages[at].role === 'user') break
    }
    return at
  }
  let from = turnStart(messages.length)
  // A compaction turn (`/compact`, chat/context.ts) previews nothing: the turn before it does.
  while (from > 0 && messages[from].command === 'compact' && messages.length - from < SUMMARY_TAIL) from = turnStart(from)
  // A card from an earlier turn can still wait on the owner (a reply leaves a
  // proposal open): it comes along as a stub, its parts and no text.
  const waiting = messages.slice(0, from).filter((m) => pendingParts(m).length)
    .map((m) => ({ id: m.id, role: m.role, content: '', createdAt: m.createdAt, parts: pendingParts(m) }))
  const out = { ...rest, summary: true, messageCount: messages.length, lastOwnerAt: lastOwnerAt(messages), messages: [...waiting, ...messages.slice(from).map(summaryMessage)] }
  const first = messages.find((m) => m.role === 'user')
  if (first && from > messages.indexOf(first)) out.firstUserText = plainRefs(first.content).replace(/\s+/g, ' ').trim().slice(0, 160)
  return out
}

export const PAGE_TURNS = 10
export const PAGE_MAX_MESSAGES = 80
export const PAGE_MAX_BYTES = 1_500_000

/**
 * The latest window of a chat's messages, or the window before `before` (a
 * message id): back to and including the `turns`-th user message, at most
 * `maxMessages` messages and about `maxBytes` of JSON, never fewer than one
 * message. `hasMore` says whether anything is older; `before` is the id to ask
 * for the next older page with.
 */
export function threadWindow(messages, { before, turns = PAGE_TURNS, maxMessages = PAGE_MAX_MESSAGES, maxBytes = PAGE_MAX_BYTES }: { before?: string | null; turns?: number; maxMessages?: number; maxBytes?: number } = {}) {
  let end = messages.length
  if (before) {
    const at = messages.findIndex((m) => m.id === before)
    end = at < 0 ? 0 : at
  }
  let start = end
  let users = 0
  let bytes = 0
  while (start > 0) {
    const m = messages[start - 1]
    const size = JSON.stringify(m).length
    if (start < end && (end - start >= maxMessages || bytes + size > maxBytes)) break
    start--
    bytes += size
    if (m.role === 'user' && ++users >= turns) break
  }
  const window = messages.slice(start, end)
  return { messages: window, hasMore: start > 0, before: start > 0 ? window[0]?.id || null : null }
}

export function createThreadStore({ dir, log = () => {}, onDelete = async () => {}, onSave = () => {} }: { dir?: string; log?: (...args: any[]) => void; onDelete?: (thread: any) => Promise<void>; onSave?: (id: string) => void } = {}) {
  if (!dir) throw new TypeError('createThreadStore requires dir')
  const file = (id) => join(dir, `${id}.json`)
  const isExpired = (t) => t?.kind === 'temporary' && num(t.expiresAt) > 0 && num(t.expiresAt) <= Date.now()

  // Per-thread write lock. A run persisting its partial reply and a client PATCH
  // renaming the thread both read-modify-write the same file.
  const locks = new Map()
  function withLock(id, fn) {
    const prev = locks.get(id) || Promise.resolve()
    const next = prev.then(fn, fn)
    const settled = next.catch(() => {})
    locks.set(id, settled)
    settled.then(() => { if (locks.get(id) === settled) locks.delete(id) })
    return next
  }

  const unreadable = (id, why) => Object.assign(new Error(`The file of chat ${id} could not be read, so it was left as it is: ${why}`), { code: 'CHAT_UNREADABLE' })

  // Null only when the chat has no file. One that is there but cannot be read (or is
  // damaged) throws, so nothing takes it for a new chat and writes over it.
  async function rawRead(id) {
    if (!validThreadId(id)) return null
    let raw
    try { raw = JSON.parse(await readFile(file(id), 'utf8')) } catch (e) {
      if (e?.code === 'ENOENT') return null
      throw unreadable(id, e?.message || e)
    }
    // One naming another chat is damaged too: acted on, it would change or delete that chat.
    if (raw?.id !== id || !wholeLists(raw)) throw unreadable(id, 'it does not hold this chat')
    return raw
  }

  // Summaries by file, kept while the file's mtime and size stay the same. Every
  // write here drops its entry too, so a write in the same tick is never missed.
  const summaryCache = new Map()

  function pinVoiceHandoffAccess(thread) {
    if (thread.origin === 'voice' && thread.modelSettings && thread.modelSettings.access !== 'full') {
      thread.modelSettings = { ...thread.modelSettings, access: 'full' }
    }
  }

  async function rawWrite(thread) {
    pinVoiceHandoffAccess(thread)
    summaryCache.delete(thread.id)
    await mkdir(dir, { recursive: true })
    const tmp = file(`${thread.id}.${randomUUID()}.tmp`)
    await writeFile(tmp, JSON.stringify(thread))
    await rename(tmp, file(thread.id))
    onSave(thread.id)
    return thread
  }

  // Old Claude replies carry their session's running total as their own cost. The file
  // keeps what it has; every reader outside this store sees the reply's own figures.
  const corrected = (thread) => ({ ...thread, messages: correctReplies(thread.messages) })

  function normalizeThread(raw, id) {
    const now = Date.now()
    const thread: Record<string, any> = {
      id,
      kind: THREAD_KINDS.has(raw?.kind) ? raw.kind : 'regular',
      messages: Array.isArray(raw?.messages) ? raw.messages.map((m, i) => normalizeMessage(m, i)).filter(Boolean) : [],
      createdAt: num(raw?.createdAt) || now,
      updatedAt: num(raw?.updatedAt) || now,
    }
    applyMetadata(thread, raw || {}, now)
    // A voice hand-off's chat (bridge.ts startChatTurn): set by the bridge, never by a
    // client (put drops it), and kept for the chat's life.
    if (raw?.origin === 'voice') thread.origin = 'voice'
    pinVoiceHandoffAccess(thread)
    // The computer its agent runs on (docs/agent-hosts.md): set by the bridge's turn, never by a client.
    if (HOST_RE.test(raw?.host || '')) thread.host = raw.host
    const sessions = normalizeSessions(raw?.sessions)
    if (sessions) thread.sessions = sessions
    const queue = normalizeQueue(raw?.queue)
    if (queue.length) {
      thread.queue = queue
      if (raw.queueHeld === true) thread.queueHeld = true
    }
    const allowed = normalizeAllowedTools(raw?.allowedTools)
    if (allowed.length) thread.allowedTools = allowed
    return thread
  }

  async function remove(id) {
    if (!validThreadId(id)) return
    // Under the chat's lock, so a write already in progress (a wake) lands before the delete,
    // never after it to bring the chat back. The cleanup runs after the lock is released.
    const existing = await withLock(id, async () => {
      const t = await rawRead(id).catch(() => null) // a damaged chat can still be deleted
      summaryCache.delete(id)
      try { await unlink(file(id)) } catch {}
      return t
    })
    if (existing) await onDelete(existing).catch((e) => log('chat: thread cleanup failed', e?.message || e))
  }

  /**
   * Every chat in full, newest first. A chat that cannot be read is left out, or fails
   * the list when `every` is set, for a caller that must not miss one. That caller also
   * gets the expired ones: it is deciding what to delete, so its read deletes nothing.
   */
  async function list({ every = false }: { every?: boolean } = {}) {
    let names = []
    try { names = await readdir(dir) } catch (e) {
      if (e?.code === 'ENOENT') return []
      throw e
    }
    const out = []
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const id = name.slice(0, -5)
      let t
      try { t = await rawRead(id) } catch (e) {
        if (every) throw e
        continue
      }
      if (!t) continue
      if (!every && isExpired(t)) { await remove(id); continue }
      out.push(corrected(normalizeThread(t, id)))
    }
    return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  /**
   * Every chat as a summary (threadSummary), newest first, re-read only where its
   * file changed. A folder that cannot be read fails the list rather than answer
   * none, and a chat whose file does not read is listed as `unreadable`, never left
   * out: clients drop the drafts of chats an answered list leaves out.
   */
  async function summaries() {
    let names = []
    try { names = await readdir(dir) } catch (e) {
      if (e?.code === 'ENOENT') return []
      throw e
    }
    const out = []
    const seen = new Set()
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const id = name.slice(0, -5)
      if (!validThreadId(id)) continue
      let st
      try { st = await stat(file(id)) } catch { continue }
      seen.add(id)
      const hit = summaryCache.get(id)
      let summary = hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size ? hit.summary : null
      if (!summary) {
        const t = await rawRead(id).catch(() => null)
        if (!t) {
          summaryCache.delete(id)
          out.push({ id, unreadable: true, title: 'Unreadable chat', kind: 'regular', summary: true, messageCount: 0, messages: [], createdAt: st.mtimeMs, updatedAt: st.mtimeMs })
          continue
        }
        summary = threadSummary(corrected(normalizeThread(t, id)))
        summaryCache.set(id, { mtimeMs: st.mtimeMs, size: st.size, summary })
      }
      if (isExpired(summary)) { await remove(id); continue }
      out.push(summary)
    }
    for (const id of summaryCache.keys()) if (!seen.has(id)) summaryCache.delete(id)
    return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  /**
   * One chat with a window of its messages (threadWindow) and `history:
   * { hasMore, before }`; every other field as `get` returns it.
   */
  async function page(id, opts: { before?: string | null; turns?: number; maxMessages?: number; maxBytes?: number } = {}): Promise<Record<string, any> | null> {
    const t = await get(id)
    if (!t) return null
    const { messages, hasMore, before } = threadWindow(t.messages, opts)
    return { ...t, messageCount: t.messages.length, lastOwnerAt: lastOwnerAt(t.messages), messages, history: { hasMore, before } }
  }

  async function get(id) {
    const t = await rawRead(id)
    if (!t) return null
    if (isExpired(t)) { await remove(id); return null }
    return corrected(normalizeThread(t, id))
  }

  /**
   * Client upsert. A thread the server has never seen is taken whole (the
   * one-time localStorage migration, a fresh empty chat); an existing one only has
   * its metadata merged, so a stale browser copy can never overwrite a reply the
   * server wrote after that copy was taken.
   */
  function put(id, body: Record<string, any> = {}) {
    if (!validThreadId(id)) throw new Error('bad thread id')
    return withLock(id, async () => {
      // The Voice chat's id is the voice lane's: a client cannot make it first (and plant
      // messages in it), nor write it under another spelling, which a case-insensitive
      // filesystem (APFS) reads as the same file (so asked before that file is read).
      const kept = () => Object.assign(new Error('the id voice is kept for the Voice chat'), { status: 403 })
      if (id !== VOICE_THREAD_ID && id.toLowerCase() === VOICE_THREAD_ID) throw kept()
      const existing = await rawRead(id)
      if (!existing && id === VOICE_THREAD_ID) throw kept()
      if (!existing) return rawWrite(normalizeThread({ ...body, ...(body.kind === 'voice' ? { kind: 'regular' } : {}), origin: null, sessions: null, queue: null, doneAt: null, host: null }, id))
      const thread = normalizeThread(existing, id)
      applyMetadata(thread, Object.fromEntries(METADATA_KEYS.filter((k) => k in body).map((k) => [k, body[k]])), Date.now())
      thread.updatedAt = Math.max(thread.updatedAt, num(body.updatedAt) || 0) || Date.now()
      return corrected(await rawWrite(thread))
    })
  }

  /** Server-side mutation: `fn(thread)` edits a normalised copy in place. */
  function update(id, fn, { create }: { create?: Record<string, any> } = {}) {
    if (!validThreadId(id)) throw new Error('bad thread id')
    return withLock(id, async () => {
      const existing = await rawRead(id)
      if (!existing && !create) throw Object.assign(new Error('thread not found'), { status: 404 })
      const thread = normalizeThread(existing || create, id)
      const out = await fn(thread)
      thread.messages = thread.messages.map((m, i) => normalizeMessage(m, i)).filter(Boolean)
      const sessions = normalizeSessions(thread.sessions)
      if (sessions) thread.sessions = sessions
      else delete thread.sessions
      const queue = normalizeQueue(thread.queue)
      if (queue.length) thread.queue = queue
      else delete thread.queue
      if (!queue.length || thread.queueHeld !== true) delete thread.queueHeld
      const allowed = normalizeAllowedTools(thread.allowedTools)
      if (allowed.length) thread.allowedTools = allowed
      else delete thread.allowedTools
      await rawWrite(thread)
      return out === undefined ? thread : out
    })
  }

  return { list, summaries, get, page, put, update, remove, file }
}
