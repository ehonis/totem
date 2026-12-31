// The chat's state, outside React so the app sidebar (recent chats) and the
// chat view read the same threads off one fetch. useSyncExternalStore-shaped:
// `subscribe` + `getState`, with `useChat()` as the hook.
//
// The bridge owns messages. This module renders them optimistically while a
// turn is starting, then replaces its guesses with what the bridge says
// (`start` carries the real ids, `done` the settled reply). localStorage is
// only an instant-paint cache.
import { useSyncExternalStore } from 'react'
import { isCompactionTurn } from './context'
import { getThreadSummaries, getThreadPage, putThread, deleteThread as apiDeleteThread, getChatModels, setProviderConfig, AuthError, ApiError, api, authHeaders } from '../api'
import { pushError, pushToast } from '../toast'
import { announceTasks, onTasksChanged } from '../todos/bus'
import { hostById } from '../hosts/store'
import { WAKE_FRESH } from '../wake'
import { applyEvent } from './reduce'
import {
  sendChat, attachRun, stopChat, steerChat, decideApproval, changeQueue, waitAction, getRuns, getCapabilities, probeCapabilities, listProjects, getProject, createProjectApi, patchProjectApi, projectFaviconApi,
  archiveProjectApi, restoreProjectApi, putProjectMemory, addProjectFilesApi, removeProjectFilesApi, moveProjectMemoryApi, moveProjectFilesApi, type SendArgs, type StreamHandle,
} from './api'
import type { QueueAction } from './api'
import { defaultSettingsFor, fromPreset, normalizeModelSettings, parseModelSpec, visibleModels, wireModel } from './models'
import type { ApprovalDecision, Attachment, BrowserFrame, BrowserHandoff, ChatCapabilities, ChatMessage, ChatThread, ModelRow, ModelSettings, Project, ProviderRow, QueuedMessage, StreamEvent } from './types'
import type { RawInput } from './browserInput'
import type { SnoozePresetSetting } from '../snooze/presets'
import { isLoaded, mergeEarlier, mergeLatest, mergeSummary, PAGE_TURNS, summarize, type ThreadPage } from './history'
import { placedAt, wokeAt, settledAt, createShelfSync, beforeSettle, settleChange, unsettleChange, snoozeChange, wakeChange, ownerMessageChange, wakeDescription, type SettleFields } from './settle'
import { attentionOf } from './attention'
import { plainRefs } from './refs'

// Every chat's summary, plus the loaded windows of the chats opened last
// (history.ts). chat_threads_v2 held the 60 newest chats whole and is dropped.
const CACHE_KEY = 'chat_threads_v3'
const OLD_CACHE_KEY = 'chat_threads_v2'
/** Chats whose loaded window the cache keeps; the rest are kept as summaries. */
const CACHE_WINDOWS = 12
/** About what the cache may take of localStorage's ~5 MB. */
const CACHE_BYTES = 2_500_000
const OUTBOX_KEY = 'chat_outbox_v1' // see "outbox" below; up here because the initial state reads it
const LEGACY_KEY = 'chat_threads_v1'
const MIGRATED = 'chat_threads_migrated_v1'

export interface RunState {
  /** Where the run's stream has got to, for attaching again: bookkeeping, set in place (noteSeq), never read in render. */
  seq: number
  activity: string
  startedAt: number
  handle: StreamHandle | null
  /** A local turn cannot take follow-ups until the bridge confirms its start. */
  starting?: boolean
  cancelPendingSend?: () => void
}

/** Reading a chat's window from the bridge: its latest, or an earlier page. */
export interface ThreadLoad {
  latest?: 'loading' | 'error'
  earlier?: 'loading' | 'error'
  error?: string
}

export interface ChatState {
  threads: ChatThread[]
  loaded: boolean
  /** Chats whose messages are being read, or failed to be (history.ts). */
  loads: Record<string, ThreadLoad>
  runs: Record<string, RunState>
  providers: ProviderRow[]
  defaultProvider: string
  defaultModel: string | null
  models: Record<string, ModelRow[]>
  caps: ChatCapabilities | null
  /** The open chat, or null for a new one. Lives here so the app sidebar can highlight it. */
  activeId: string | null
  /** The open chat when he opened it from the Settled shelf: it stays settled while open (settle.ts keptOpenId). */
  openedSettled: string | null
  /** The file open in the canvas panel beside the chat. */
  artifact: Artifact | null
  /** Settings → Chat (chat titles, auto-settle). */
  prefs: ChatPrefs
  /** Chats whose title is being rewritten right now (they shimmer). */
  retitling: Record<string, boolean>
  /** Each chat's browser, as last seen (live while its run is going). */
  browser: Record<string, BrowserFrame & { live: boolean; runStart?: number; previewHidden?: boolean }>
  /** The browser panel is open beside the active chat. */
  browserOpen: boolean
  /** Chats whose agent has handed the browser to the owner and is waiting. */
  handoffs: Record<string, BrowserHandoff>
  /** The Agents panel (AgentsPanel.tsx) is open beside the active chat. */
  agentsOpen: boolean
  /** The sub-agent it has open: the id of the tool card that started it. */
  agentFocus: string | null
  /** The Files panel (FilesPanel.tsx) is open beside the active chat. */
  filesOpen: boolean
  /** Each chat's saved files, as last listed. */
  files: Record<string, ChatFiles>
  /** Chat projects, without their files and memory. */
  projects: Project[]
  /** Projects fetched on their own (files and memory included), by id. */
  projectDetail: Record<string, Project>
  /** The project the chats panel is showing, or null for Home. */
  projectId: string | null
  /** A new chat being started from a task (Chats panel → Tasks): its first send links it. */
  draftTaskId: string | null
}

export interface ChatPrefs {
  /** Who writes chat titles; `off` keeps the first-line title. */
  titles: { provider: string; model: string; effort: string; off: boolean }
  /** Days without activity before a chat settles on its own; 0 never. */
  autoSettleDays: number
  /** Every chat's agent may find totems and bring them in (totems__*). Default on. */
  totemsInChat?: boolean
  /** What sending does while a reply runs: wait its turn or steer the reply. Ctrl/⌘ does the other. */
  followUp?: 'queue' | 'steer'
  /** Claude's auto-compact window: '' for Claude's default, else 100,000–1,000,000 (chat/context.ts). */
  autoCompactWindow?: string
  /** What an idle Claude chat of 200k tokens or more does when its prompt cache goes cold (T3's Compact idle threads). */
  compactIdle?: 'onReturn' | 'beforeCacheExpires' | 'off'
  /** Settings → Chat › Snooze options; null or missing is the defaults (snooze/presets.ts). */
  snoozePresets?: SnoozePresetSetting[] | null
  /** Settings → Chat › Writing skill: the agent skill (its slug) every draft for the owner to send follows; '' for none. */
  writingSkill?: string
}

// A file the bridge sent here to be shown (chat/files.ts, chatFileRedirect).
// Read at load: the router drops query params it does not know.
let pendingFile = new URLSearchParams(window.location.search).get('file')
export function takePendingFile() { const f = pendingFile; pendingFile = null; return f }

export interface Artifact {
  uploadId: string; name: string; mime: string; url?: string; size?: number; path?: string
  /** Why it could not be opened, said in the canvas instead of the file. */
  error?: string
  /** A page Totem serves inline under its own sandbox (a chart): framed by URL, never as srcdoc. */
  frame?: boolean
}

export interface FileEntry { path: string; rel: string; name: string; dir: boolean; size?: number; mtime?: number; mime?: string }
export interface ChatFiles { root: string; entries: FileEntry[]; truncated: boolean }

// Chats opened, last first: whose windows the cache keeps. Declared before the
// state, whose first read of the cache sets it.
let opened: string[] = []

let state: ChatState = {
  threads: readCache(),
  loaded: false,
  loads: {},
  runs: {},
  providers: [],
  defaultProvider: 'cursor',
  defaultModel: null,
  models: {},
  caps: null,
  activeId: new URLSearchParams(window.location.search).get('thread'),
  openedSettled: null,
  artifact: null,
  browser: {},
  browserOpen: false,
  handoffs: {},
  agentsOpen: false,
  agentFocus: null,
  filesOpen: false,
  files: {},
  retitling: {},
  projects: [],
  projectDetail: {},
  projectId: new URLSearchParams(window.location.search).get('project'),
  draftTaskId: null,
  prefs: { titles: { provider: '', model: '', effort: '', off: false }, autoSettleDays: 3 },
}

const subs = new Set<() => void>()
let onAuthError: () => void = () => {}

function set(patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) {
  const next = typeof patch === 'function' ? patch(state) : patch
  // Nothing that changes nothing: no new state, no notification, no cache write.
  let changed = false
  for (const k in next) if (!Object.is(next[k as keyof ChatState], state[k as keyof ChatState])) { changed = true; break }
  if (!changed) return
  const threadsMoved = !!next.threads && next.threads !== state.threads
  state = { ...state, ...next }
  if (threadsMoved) scheduleCache()
  if (heldFor) notifySoon(heldFor === 'other')
  else notifyNow()
}

// A run's events (20–50 a second per reply) change the state at once but tell the
// subscribers later: every useChat selector runs on each notification, and each changed
// one renders. The open chat's own reply is told once a frame, so it streams as smoothly
// as before; another chat's events at most every OTHER_RUN_MS, which is all its row in
// the chats panel and Running chats need (a reply elsewhere used to redraw the whole
// panel 30 times a second while he typed). Events that end a reply or wait on the owner
// (URGENT_EVENTS), and anything that is not a run's event, notify at once and take any
// pending notification with them. While the page is hidden there are no frames, so every
// held notification waits on the OTHER_RUN_MS timer, and showing the page flushes it.
export const OTHER_RUN_MS = 250
const FRAME_FALLBACK_MS = 100
let heldFor: 'open' | 'other' | null = null
let notifyPending = false
let notifyFrame = 0
let notifyTimer: ReturnType<typeof setTimeout> | null = null
let notifyAt = 0
function notifyNow() {
  notifyPending = false
  if (notifyFrame) { cancelAnimationFrame(notifyFrame); notifyFrame = 0 }
  if (notifyTimer) { clearTimeout(notifyTimer); notifyTimer = null }
  subs.forEach((fn) => fn())
}
const flushNotify = () => { if (notifyPending) notifyNow() }
function notifySoon(other: boolean) {
  const byFrame = !other && document.visibilityState !== 'hidden' && typeof requestAnimationFrame === 'function'
  const due = Date.now() + (byFrame ? FRAME_FALLBACK_MS : OTHER_RUN_MS)
  // One pending notification, at its soonest: a frame's beats a pending timer.
  if (notifyPending && (notifyFrame || notifyAt <= due)) return
  notifyPending = true
  if (notifyTimer) clearTimeout(notifyTimer)
  notifyAt = due
  notifyTimer = setTimeout(() => { notifyTimer = null; flushNotify() }, due - Date.now())
  if (byFrame) notifyFrame = requestAnimationFrame(() => { notifyFrame = 0; flushNotify() })
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flushNotify() })

/** Apply `fn` (a run's event for `threadId`) with its notifications held back (above). */
function holdNotifications(threadId: string, fn: () => void) {
  if (heldFor) { fn(); return }
  heldFor = threadId === state.activeId ? 'open' : 'other'
  try { fn() } finally { heldFor = null }
}

export const getState = () => state
export function subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn) } }
export function useChat<T>(select: (s: ChatState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state), () => select(state))
}

// --- outbox ----------------------------------------------------------------
// A message is only safe once the bridge has it (its `start` event). Until then
// it lives here too, in localStorage, so a dropped connection on a plane can't
// lose what he typed: a server sync keeps it, a reload keeps it, and the chat
// shows it as "Not sent" with Retry. Cleared the moment `start` arrives.
interface OutboxEntry { args: SendArgs; message: ChatMessage; thread: Omit<ChatThread, 'messages'>; at: number; previousUserId?: string; stopped?: boolean }
function readOutbox(): Record<string, OutboxEntry> {
  try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || '{}') || {} } catch { return {} }
}
function writeOutbox(o: Record<string, OutboxEntry>) {
  try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(o)) } catch {}
}
function outboxPut(threadId: string, entry: OutboxEntry) { const o = readOutbox(); o[threadId] = entry; writeOutbox(o) }
function outboxDrop(threadId: string) { const o = readOutbox(); if (o[threadId]) { delete o[threadId]; writeOutbox(o) } }
export const hasUnsent = (threadId: string) => !!readOutbox()[threadId]

/** The bridge's text is the sent text; a summary's preview is cut at a length and ends in an ellipsis. */
function sameText(remote: string, sent: string, preview: boolean) {
  if (remote === sent) return true
  return preview && remote.endsWith('…') && remote.length > 1 && sent.startsWith(remote.slice(0, -1))
}

/** Put unsent messages back onto the server's copy of their chats (or the chat itself, if the server never saw it). */
function withOutbox(threads: ChatThread[], sending: Set<string> = new Set(), summaries?: ChatThread[]): ChatThread[] {
  const box = readOutbox()
  const out = threads.slice()
  for (const [id, e] of Object.entries(box)) {
    if (sending.has(id)) continue // on its way right now; the run owns it
    const unsent: ChatMessage = { ...e.message, unsent: true, sendError: e.message.sendError || 'Not sent' }
    const i = out.findIndex((t) => t.id === id)
    if (i < 0) { out.push({ ...e.thread, messages: [unsent] } as ChatThread); continue }
    const t = out[i]
    // A loaded window keeps its local messages on refresh. Only the incoming
    // summary can confirm delivery before the full page arrives.
    const remote = summaries?.find((r) => r.id === id) ?? t
    const lastUser = [...remote.messages].reverse().find((m) => m.role === 'user')
    const recent = !!lastUser && !lastUser.unsent && lastUser.id !== e.message.id
      && lastUser.id !== e.previousUserId && (lastUser.createdAt || 0) >= e.at - 60_000
    // Previews show filenames, so two different uploads can have identical text.
    const ids = (e.args.attachments || []).slice(0, 20) // startChatTurn keeps the first 20 uploads
    const sameUploads = (files: Attachment[] = []) => files.length === ids.length && files.every((file, i) => file.id === ids[i])
    const text = e.message.content.trim()
    const sent = remote.summary ? plainRefs(text) : text
    const received = recent && sameUploads(lastUser.attachments) && sameText(lastUser.content, sent, !!remote.summary)
    const queued = (remote.queue || []).some((q) => !q.id.startsWith('local-') && !e.thread.queue?.some((old) => old.id === q.id)
      && (q.createdAt || 0) >= e.at - 60_000 && q.text === text && sameUploads(q.attachments))
    const compacting = !!e.args.compactFirst && recent && isCompactionTurn(lastUser)
    if (!e.stopped && (received || compacting || queued)) {
      outboxDrop(id)
      if (t.messages.some((m) => m.id === e.message.id)) {
        const messages = t.messages.filter((m) => m.id !== e.message.id)
        if (received && !messages.some((m) => m.id === lastUser.id)) {
          messages.push({ ...e.message, id: lastUser.id, createdAt: lastUser.createdAt, sendError: undefined })
        }
        out[i] = { ...t, messages }
      }
      continue
    }
    if (!t.messages.some((m) => m.id === e.message.id)) out[i] = { ...t, messages: [...t.messages.filter((m) => !m.unsent), unsent] }
  }
  return out
}

// --- cache -----------------------------------------------------------------

function noteOpened(id: string) { opened = [id, ...opened.filter((x) => x !== id)].slice(0, 50) }

function readCache(): ChatThread[] {
  try { localStorage.removeItem(OLD_CACHE_KEY) } catch {}
  try {
    const v = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null')
    if (v && Array.isArray(v.threads)) {
      if (Array.isArray(v.opened)) opened = v.opened.filter((x: unknown) => typeof x === 'string')
      return withOutbox(v.threads)
    }
  } catch {}
  return withOutbox([])
}

/** What the cache holds: every chat, the last-opened CACHE_WINDOWS with their windows, within CACHE_BYTES. */
export function cachePayload(threads: ChatThread[], openedIds: string[], { windows = CACHE_WINDOWS, bytes = CACHE_BYTES } = {}) {
  const keep = new Set(openedIds.slice(0, windows))
  // Each chat measured once, both ways; then the windows opened longest ago go back to
  // summaries until it fits. The same text JSON.stringify({ v, opened, threads }) gives.
  const head = `{"v":3,"opened":${JSON.stringify(openedIds)},"threads":[`
  const kept = threads.map((t) => keep.has(t.id) && isLoaded(t))
  const parts = threads.map((t, i) => JSON.stringify(kept[i] || !isLoaded(t) ? t : summarize(t)))
  let size = head.length + 2 + Math.max(0, parts.length - 1) + parts.reduce((n, p) => n + p.length, 0)
  const byId = new Map(threads.map((t, i) => [t.id, i]))
  for (const id of [...keep].reverse()) {
    if (size <= bytes) break
    const i = byId.get(id)
    if (i === undefined || !kept[i]) continue
    const small = JSON.stringify(summarize(threads[i]))
    size += small.length - parts[i].length
    parts[i] = small
    kept[i] = false
  }
  return size <= bytes ? `${head}${parts.join(',')}]}` : null
}

// The cache is for paint, so it is written when it is cheap: two seconds after a change,
// at most every fifteen while a reply streams (each write is up to 2.5 MB, on this
// thread), in idle time, and at once when the page is hidden or closed. Nothing is
// written when the list and the chats opened are what the last write had.
const CACHE_DELAY = 2_000
const CACHE_DELAY_STREAMING = 15_000
let cacheTimer: ReturnType<typeof setTimeout> | null = null
let cacheIdle: number | null = null
let cacheDirty = false
let cachedThreads: ChatThread[] | null = null
let cachedOpened = ''

function scheduleCache() {
  cacheDirty = true
  if (cacheTimer || cacheIdle !== null) return
  cacheTimer = setTimeout(() => {
    cacheTimer = null
    const idle = (window as { requestIdleCallback?: (fn: () => void, o?: { timeout: number }) => number }).requestIdleCallback
    if (idle) cacheIdle = idle(() => { cacheIdle = null; writeCache() }, { timeout: 2_000 })
    else writeCache()
  }, Object.keys(state.runs).length ? CACHE_DELAY_STREAMING : CACHE_DELAY)
}

/** Write the cache now if anything changed since it was last written. */
export function writeCache() {
  if (cacheTimer) { clearTimeout(cacheTimer); cacheTimer = null }
  if (cacheIdle !== null) { (window as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(cacheIdle); cacheIdle = null }
  if (!cacheDirty) return
  cacheDirty = false
  const openedNow = opened.join('\n')
  if (state.threads === cachedThreads && openedNow === cachedOpened) return
  try {
    const json = cachePayload(state.threads, opened)
    cachedThreads = state.threads
    cachedOpened = openedNow
    if (json) localStorage.setItem(CACHE_KEY, json)
  } catch {}
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', writeCache)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') writeCache() })
}

const now = () => Date.now()
export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`)

const isExpired = (t: ChatThread) => t.kind === 'temporary' && Number(t.expiresAt || 0) > 0 && Number(t.expiresAt) <= now()

// In the panel's order (settle.ts placedAt), never by `updatedAt`: every streamed reply bumps that,
// so lists drawn in the store's order (running chats, a task's chats) reshuffled as replies ran.
function sortThreads(list: ChatThread[]) {
  const at = now()
  return list.filter((t) => !isExpired(t)).sort((a, b) => placedAt(b, at) - placedAt(a, at) || a.id.localeCompare(b.id))
}

/** `next`, or `prev` itself when it holds the same threads in the same order: nothing to redraw. */
function sameList<T>(prev: T[], next: T[]): T[] {
  if (prev.length !== next.length) return next
  for (let i = 0; i < next.length; i++) if (prev[i] !== next[i]) return next
  return prev
}

/** `next`, or `prev` itself when it holds the same entries. */
function sameRecord<T>(prev: Record<string, T>, next: Record<string, T>): Record<string, T> {
  const keys = Object.keys(next)
  if (keys.length !== Object.keys(prev).length) return next
  for (const k of keys) if (!(k in prev) || prev[k] !== next[k]) return next
  return prev
}

function patchThread(id: string, fn: (t: ChatThread) => ChatThread) {
  set((s) => ({ threads: s.threads.map((t) => (t.id === id ? fn(t) : t)) }))
}

function upsertThread(thread: ChatThread) {
  set((s) => {
    const rest = s.threads.filter((t) => t.id !== thread.id)
    return { threads: sortThreads([thread, ...rest]) }
  })
}

function fail(e: any) {
  if (e instanceof AuthError) { onAuthError(); return true }
  return false
}

// --- providers & models -----------------------------------------------------

export function providerById(id: string) {
  return state.providers.find((p) => p.id === id)
}

export async function loadProviders() {
  try {
    const info: any = await getChatModels()
    const defaultProvider = info.defaultProvider || info.provider || 'cursor'
    set((s) => ({
      providers: info.providers || [],
      defaultProvider,
      defaultModel: info.defaultModel || null,
      models: info.provider ? { ...s.models, [info.provider]: info.models || [] } : s.models,
    }))
  } catch (e) { fail(e) }
}

const modelFetches = new Map<string, Promise<void>>()
export function ensureModels(providerId: string, { force = false } = {}) {
  const p = providerById(providerId)
  if (!p?.supportsModelPicker) return
  if (!force && (state.models[providerId] || modelFetches.has(providerId))) return
  const job = getChatModels(providerId)
    .then((info: any) => set((s) => ({ models: { ...s.models, [providerId]: info.models || [] } })))
    .catch((e) => { fail(e) })
    .finally(() => modelFetches.delete(providerId))
  modelFetches.set(providerId, job)
}

/**
 * Star or unstar a model. Favourites are the Providers tab's curated list
 * (`models[provider]` in provider-config.json), saved per provider, so the
 * picker and Settings → Providers always agree.
 */
export function toggleFavorite(providerId: string, modelId: string) {
  const list = state.models[providerId]
  if (!list) return
  const next = list.map((m) => (m.id === modelId ? { ...m, favorite: !m.favorite } : m))
  set((s) => ({ models: { ...s.models, [providerId]: next } }))
  setProviderConfig({ models: { [providerId]: next.map((m) => ({ id: m.id, hidden: !!m.hidden, favorite: !!m.favorite })) } })
    .catch((e) => { if (!fail(e)) { pushError(`Couldn't save the favourite: ${e.message}`); set((s) => ({ models: { ...s.models, [providerId]: list } })) } })
}

// Saves begun so far. A read (a wake's, a load's) that a save began after may answer with the
// list from before it, after the save's own answer: it is dropped rather than put back.
let prefsSaves = 0

export async function loadPrefs() {
  const began = prefsSaves
  try {
    const { settings } = await api<{ settings: ChatPrefs }>('/api/chat/settings')
    if (began === prefsSaves) set({ prefs: settings })
  } catch (e) { fail(e) }
}

export async function savePrefs(patch: Partial<ChatPrefs>) {
  prefsSaves += 1
  const { settings } = await api<{ settings: ChatPrefs }>('/api/chat/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) })
  set({ prefs: settings })
  return settings
}

export async function loadCapabilities({ probe = false } = {}) {
  try { set({ caps: await (probe ? probeCapabilities() : getCapabilities()) }) }
  catch (e) { if (!fail(e) && probe) pushError((e as Error).message) }
}

/**
 * The account and model a new chat in this project or folder starts on: the
 * folder's own default, else its parent project's; null when neither has one
 * (the default in Settings → Providers). An account that is no longer listed is
 * passed over. projectModelDefault in chat/projects.ts is the bridge's twin.
 */
function projectDefault(projectId?: string | null): { provider: string; modelSettings?: Partial<ModelSettings> } | null {
  const own = projectById(projectId)
  if (!own) return null
  for (const p of [own, own.parentId ? projectById(own.parentId) : undefined]) {
    if (p?.provider && providerById(p.provider)) return { provider: p.provider, modelSettings: p.modelSettings }
  }
  return null
}

/**
 * The provider + settings a chat should use, resolving defaults. Most specific
 * first: the chat's own choice, then (for a new chat) the model picked in its
 * draft, then its folder's default, its project's, and Settings → Providers. `draft`
 * is only read for a new chat (`thread` null): an existing chat's model is its
 * own, never one picked somewhere else.
 */
export function threadChoice(thread: ChatThread | null, draft: { provider?: string; modelSettings?: Partial<ModelSettings>; projectId?: string | null } = {}) {
  // A chat's account is whichever answered it first (stored on the thread);
  // older chats fall back to the last reply's account.
  const lastReply = thread ? [...thread.messages].reverse().find((m) => m.role === 'assistant' && m.provider)?.provider : undefined
  const stored = thread?.provider || lastReply
  const picked = !thread && draft.provider && providerById(draft.provider) ? draft.provider : undefined
  const home = projectDefault(thread ? thread.projectId : draft.projectId)
  const provider = stored && providerById(stored) ? stored : picked || home?.provider || state.defaultProvider
  const row = providerById(provider)
  // Settings saved under the retired Auto/Instant/Thinking presets never named
  // the model, so they count as unset.
  const saved = thread ? thread.modelSettings : picked === provider ? draft.modelSettings : undefined
  const own = saved && !fromPreset(saved) ? saved : null
  // A chat that never saved settings (one started through the API, an older
  // chat, or one that ran on a preset) carries on with the model that last
  // answered it, not the defaults a brand-new chat would get: reopening it must
  // not quietly switch models.
  const lastModel = thread && !own
    ? [...thread.messages].reverse().find((m) => m.role === 'assistant' && m.provider === provider && m.model)?.model
    : undefined
  // Then the folder's or project's model, when the chat is on that account.
  const inherited = home && home.provider === provider && home.modelSettings && !fromPreset(home.modelSettings) ? home.modelSettings : null
  // A brand-new chat outside any project starts on the default account's default model.
  let settings = normalizeModelSettings(
    own || (lastModel ? parseModelSpec(lastModel) : null) || inherited || defaultSettingsFor(row, state.defaultProvider, state.defaultModel),
  )
  if (row?.supportsModelPicker && !settings.modelId) {
    const first = visibleModels(state.models[provider])[0]?.id
    if (first) settings = { ...settings, modelId: first }
  }
  return { provider, row, settings }
}

/** A model picked in a new chat's composer, for the place it was picked in (`key`). */
export interface DraftPick { key: string; provider: string; modelSettings: ModelSettings }

/**
 * What a composer passes threadChoice. A new chat gets the model picked for it
 * in this place (Home, a project or a folder; `key`) and the project it starts
 * in. An open chat gets nothing: its model is its own, never a pick made elsewhere.
 */
export function draftFor(pick: DraftPick | null, key: string, { open, projectId }: { open: boolean; projectId?: string }): { provider?: string; modelSettings?: ModelSettings; projectId?: string } {
  if (open) return {}
  return { ...(pick?.key === key ? { provider: pick.provider, modelSettings: pick.modelSettings } : {}), projectId }
}

// --- threads ----------------------------------------------------------------

export function setActive(id: string | null) {
  // "New chat" again on a task's draft starts a plain one.
  if (state.activeId === id) { if (!id && state.draftTaskId) set({ draftTaskId: null }); return }
  // Opening a chat that woke from a snooze is seeing it: the "Woke" mark goes.
  const opened = id ? state.threads.find((x) => x.id === id) : null
  if (opened && wokeAt(opened, now())) wakeThread(opened.id)
  // The panel follows the chat: opening a project's chat shows that project.
  const t = id ? state.threads.find((x) => x.id === id) : null
  const scope = t ? (t.projectId && state.projects.some((p) => p.id === t.projectId) ? t.projectId : null) : state.projectId
  const openedSettled = t && settledAt(t, now(), state.prefs.autoSettleDays ?? 3, !!state.runs[t.id], false, !!attentionOf(t, state.handoffs[t.id])) ? t.id : null
  // A chat waiting on him in its browser opens with the panel showing (onHandoff).
  const handing = !!(id && state.handoffs[id] && state.browser[id])
  if (handing) browserDismissed.delete(id!)
  set({ activeId: id, openedSettled, artifact: null, browserOpen: handing, agentsOpen: false, filesOpen: false, agentFocus: null, projectId: scope, draftTaskId: null })
  if (id && (!state.browser[id] || state.handoffs[id])) loadBrowser(id)
  if (id) openThread(id)
}

// --- a chat's messages, a window at a time (history.ts) -----------------------

function setLoad(id: string, patch: ThreadLoad | null) {
  set((s) => {
    const loads = { ...s.loads }
    if (patch === null) delete loads[id]
    else loads[id] = { ...(loads[id] || {}), ...patch }
    return { loads }
  })
}

// --- what stays in memory ---------------------------------------------------
// A window open for days would otherwise hold every chat ever opened, whole, and a
// browser frame (a JPEG as base64) for each. The chats opened last keep theirs; the
// rest go back to the summary the list gives, and opening one reads its window again,
// as for a chat not opened before. Never the open chat, a running one, one waiting on
// the owner (a question, an approval, a card, the browser) or one with an unsent message.

/** Chats whose windows (and browser frames) stay in memory: the ones opened last. */
export const KEEP_WINDOWS = 15

function keptChats(s: ChatState): Set<string> {
  const keep = new Set(opened.slice(0, KEEP_WINDOWS))
  if (s.activeId) keep.add(s.activeId)
  for (const id of Object.keys(s.runs)) keep.add(id)
  for (const id of Object.keys(s.handoffs)) keep.add(id)
  return keep
}

/**
 * A loaded chat whose window must stay: kept (opened last, open, running, a handoff), a read
 * of it out, something waiting on the owner, or an unsent message (in the outbox, or only on
 * screen when the outbox could not be written: a full localStorage). A chat with messages
 * queued is not pinned: the next one's run reads the window before attaching (attachLoaded).
 */
function pinnedWindow(t: ChatThread, keep: Set<string>, outbox: () => Record<string, OutboxEntry>): boolean {
  return keep.has(t.id) || latestReads.has(t.id) || earlierReads.has(t.id) || !!attentionOf(t)
    || t.messages.some((m) => m.unsent) || !!outbox()[t.id]
}

/** `threads` with the windows of chats not kept put back to summaries; the same array when none is. */
function evictWindows(threads: ChatThread[], s: ChatState): ChatThread[] {
  const keep = keptChats(s)
  let box: Record<string, OutboxEntry> | null = null
  const outbox = () => (box ??= readOutbox())
  let out: ChatThread[] | null = null
  threads.forEach((t, i) => {
    if (!isLoaded(t) || pinnedWindow(t, keep, outbox)) return
    out ??= threads.slice()
    out[i] = summarize(t)
  })
  return out ?? threads
}

/** Browser frames of chats not kept, dropped; the same record when none is. A chat opened again reads its frame (loadBrowser). */
function evictFrames(s: ChatState): ChatState['browser'] {
  const keep = keptChats(s)
  // Running chats are in `keep`; a frame still marked live whose stream closed without an `end` goes too.
  const gone = Object.keys(s.browser).filter((id) => !keep.has(id))
  if (!gone.length) return s.browser
  const browser = { ...s.browser }
  for (const id of gone) delete browser[id]
  return browser
}

function evict() {
  set((s) => ({ threads: evictWindows(s.threads, s), browser: evictFrames(s) }))
}

/** Opening a chat: read its latest window, even with one cached (it shows meanwhile). */
export function openThread(id: string): Promise<void> {
  noteOpened(id)
  evict()
  // A chat started here a moment ago: its run owns it, and its end reads it.
  if (state.runs[id] && isLoaded(state.threads.find((t) => t.id === id))) return Promise.resolve()
  return loadLatest(id)
}

const latestReads = new Map<string, Promise<void>>()

/**
 * Read a chat's latest window and merge it (mergeLatest). One read per chat at
 * a time. While the chat's run is live its events own the messages, so a loaded
 * chat waits for the run's end; a summary is still filled in (a reload mid-reply).
 */
export function loadLatest(id: string, { fresh = false } = {}): Promise<void> {
  const inflight = latestReads.get(id)
  // A read that went out before the run ended lacks its turn: read again after it.
  if (inflight) return fresh ? inflight.then(() => loadLatest(id)) : inflight
  const shown = state.threads.find((t) => t.id === id)
  if (!isLoaded(shown)) setLoad(id, { latest: 'loading', error: undefined })
  const shelf = shelfSync.read()
  const job = (async () => {
    try {
      const page = await getThreadPage(id, { turns: PAGE_TURNS }) as ThreadPage
      const local = state.threads.find((t) => t.id === id)
      // The run's `end` reads it again.
      if (state.runs[id] && isLoaded(local)) { setLoad(id, { latest: undefined }); return }
      set((s) => {
        const existing = s.threads.find((t) => t.id === id)
        const merged = mergeLatest(existing, shelf.merge(existing, page))
        const rest = s.threads.filter((t) => t.id !== id)
        const loads = { ...s.loads }
        if (loads[id]) loads[id] = { ...loads[id], latest: undefined, error: undefined }
        return { threads: sortThreads(withOutbox([merged, ...rest], new Set(Object.keys(s.runs)))), loads }
      })
    } catch (e: any) {
      if (fail(e)) return
      setLoad(id, { latest: 'error', error: e?.status === 404 ? 'This chat is gone.' : networkText(e) })
    } finally {
      shelf.finish()
      latestReads.delete(id)
    }
  })()
  latestReads.set(id, job)
  return job
}

const earlierReads = new Map<string, Promise<boolean>>()
/** Read the page before the earliest loaded message (mergeEarlier). True when one arrived. */
export function loadEarlier(id: string): Promise<boolean> {
  const inflight = earlierReads.get(id)
  if (inflight) return inflight
  const t = state.threads.find((x) => x.id === id)
  if (!isLoaded(t) || !t.history?.hasMore) return Promise.resolve(false)
  // A chat started here before its window arrived knows there is more, but not from where.
  if (!t.history.before) return loadLatest(id).then(() => true)
  const before = t.history.before
  setLoad(id, { earlier: 'loading', error: undefined })
  const job = (async () => {
    try {
      const page = await getThreadPage(id, { turns: PAGE_TURNS, before }) as ThreadPage
      patchThread(id, (cur) => (isLoaded(cur) && cur.history?.before === before ? mergeEarlier(cur, page) : cur))
      setLoad(id, { earlier: undefined })
      return true
    } catch (e: any) {
      if (!fail(e)) setLoad(id, { earlier: 'error', error: networkText(e) })
      return false
    } finally {
      earlierReads.delete(id)
    }
  })()
  earlierReads.set(id, job)
  return job
}

/** A fetch that never reached the bridge says so in words; anything else keeps its own. */
export function networkText(e: any): string {
  const msg = String(e?.message || '')
  if (navigator.onLine === false) return 'You’re offline'
  if (!e?.status && (e instanceof TypeError || /failed to fetch|load failed|network ?error|networkerror|the network connection was lost/i.test(msg))) return 'Couldn’t reach Totem'
  return msg || 'Couldn’t reach Totem'
}

/** A new chat for one of the owner's tasks, in the project or folder it belongs to. */
export function startTaskDraft(taskId: string, projectId: string | null) {
  set({ projectId, activeId: null, artifact: null, browserOpen: false, agentsOpen: false, filesOpen: false, agentFocus: null, draftTaskId: taskId })
  if (projectId) loadProject(projectId)
}

/** Drop the task from the chat being started, leaving the draft where it is. */
export function clearTaskDraft() { set({ draftTaskId: null }) }

// --- projects -----------------------------------------------------------------
// A project groups chats that share a default model, instructions, a memory the
// agent keeps, and files (chat/projects.ts). The chats panel shows one scope at
// a time: Home (chats in no project, plus the project list) or one project.

/** Show a project's page (or Home with null) with no chat open. */
export function openProject(id: string | null) {
  set({ projectId: id, activeId: null, artifact: null, browserOpen: false, agentsOpen: false, filesOpen: false, agentFocus: null, draftTaskId: null })
  if (id) loadProject(id)
}

export const projectById = (id?: string | null) => (id ? state.projects.find((p) => p.id === id) : undefined)

/** A project or folder's top-level project (itself for a top-level one). */
export const rootProject = (p?: Project | null) => (p?.parentId ? projectById(p.parentId) || p : p || undefined)
/** A project's folders, by name. */
export const foldersOf = (projects: Project[], id: string) => projects.filter((p) => p.parentId === id)

/** A chat's project, if it still exists (a chat in a deleted project shows in Home). */
export function threadProject(t: Pick<ChatThread, 'projectId'> | null | undefined) {
  return t?.projectId ? projectById(t.projectId) : undefined
}

export async function loadProjects() {
  try {
    const { projects } = await listProjects()
    set((s) => ({ projects, projectId: s.projectId && !projects.some((p) => p.id === s.projectId) ? null : s.projectId }))
  } catch (e) { fail(e) }
}

function takeProject(project: Project) {
  const { files: _f, memory: _m, ...summary } = project
  set((s) => ({
    projectDetail: { ...s.projectDetail, [project.id]: project },
    projects: s.projects.some((p) => p.id === project.id)
      // A removed picture or model is a missing key, which a spread would not clear.
      ? s.projects.map((p) => (p.id === project.id ? { ...p, ...summary, image: summary.image, imageUrl: summary.imageUrl, provider: summary.provider, modelSettings: summary.modelSettings } : p))
      : [...s.projects, summary as Project].sort((a, b) => a.name.localeCompare(b.name)),
  }))
  return project
}

export async function loadProject(id: string) {
  try { return takeProject((await getProject(id)).project) } catch (e: any) {
    if (!fail(e) && e?.status === 404) set((s) => ({ projects: s.projects.filter((p) => p.id !== id), projectId: s.projectId === id ? null : s.projectId }))
    return null
  }
}

export async function createProject(body: { name: string; icon?: string; instructions?: string; parentId?: string }, { open = true }: { open?: boolean } = {}) {
  // No model of its own until one is picked: a folder follows its project, a
  // project the default in Settings → Providers (projectDefault).
  const { project } = await createProjectApi(body)
  takeProject(project)
  // A folder made from a picker (filing a task, moving a chat) leaves the panel where it is.
  if (open) openProject(project.id)
  return project
}

export async function updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'icon' | 'instructions'>> & {
  image?: string | null
  /** null clears the project's own model, so it follows its parent or Settings → Providers. */
  provider?: string | null
  modelSettings?: Partial<ModelSettings> | null
}) {
  const before = state.projectDetail[id]
  if (before) {
    // Clearing the picture shows the icon at once; a new one shows when the bridge has signed it.
    const { image, provider, modelSettings, ...rest } = patch
    const next: Project = { ...before, ...rest }
    if ('image' in patch) { next.image = image || undefined; next.imageUrl = undefined }
    if ('provider' in patch) next.provider = provider || undefined
    if ('modelSettings' in patch) next.modelSettings = modelSettings || undefined
    set((s) => ({ projectDetail: { ...s.projectDetail, [id]: next } }))
  }
  try { return takeProject((await patchProjectApi(id, patch)).project) } catch (e: any) {
    if (!fail(e)) pushError(`Couldn't save the project: ${e.message}`)
    if (before) set((s) => ({ projectDetail: { ...s.projectDetail, [id]: before } }))
    return null
  }
}

/** Wear a website's icon: the bridge fetches it and keeps it as the project's picture. */
export async function setProjectFavicon(id: string, site: string) {
  return takeProject((await projectFaviconApi(id, site)).project)
}

export async function saveProjectMemory(id: string, memory: string) {
  const r = await putProjectMemory(id, memory)
  const p = state.projectDetail[id]
  if (p) set((s) => ({ projectDetail: { ...s.projectDetail, [id]: { ...p, memory: r.memory } } }))
  return r.memory
}

export async function addProjectFiles(id: string, uploadIds: string[]) {
  if (!uploadIds.length) return
  try { takeProject((await addProjectFilesApi(id, uploadIds)).project) } catch (e: any) { if (!fail(e)) pushError(`Couldn't add the files: ${e.message}`) }
}

export async function removeProjectFiles(id: string, ids: string[]) {
  const p = state.projectDetail[id]
  if (p?.files) set((s) => ({ projectDetail: { ...s.projectDetail, [id]: { ...p, files: p.files!.filter((f) => !ids.includes(f.id)), fileCount: p.fileCount - ids.length } } }))
  try { takeProject((await removeProjectFilesApi(id, ids)).project) } catch (e: any) {
    if (!fail(e)) pushError(`Couldn't remove the files: ${e.message}`)
    loadProject(id)
  }
}

/**
 * Put a project (with its folders) or a folder away. Nothing is deleted: its files,
 * memory and chats wait in Settings → Archive, and the lists leave them out until
 * it is restored. A folder's page goes back to its project; a project's to Home.
 */
export async function archiveProject(id: string) {
  const parentId = projectById(id)?.parentId
  await archiveProjectApi(id)
  const gone = new Set([id, ...(parentId ? [] : foldersOf(state.projects, id).map((f) => f.id))])
  set((s) => {
    const detail = { ...s.projectDetail }
    for (const g of gone) delete detail[g]
    return {
      projects: s.projects.filter((p) => !gone.has(p.id)),
      projectDetail: detail,
      projectId: s.projectId && gone.has(s.projectId) ? (parentId || null) : s.projectId,
      // Its chats go with it (the bridge's list leaves them out); one answering stays until it ends.
      threads: s.threads.filter((t) => !t.projectId || !gone.has(t.projectId) || t.id === s.activeId || !!s.runs[t.id]),
    }
  })
  if (parentId) loadProject(parentId)
  return gone.size
}

/** Bring an archived project or folder back, with its chats. */
export async function restoreProject(id: string) {
  await restoreProjectApi(id)
  await Promise.all([loadProjects(), syncThreads()])
}

/** Move a folder's memory entries (by text) up into its project. */
export async function moveMemoryUp(folderId: string, entries: string[]) {
  const parentId = projectById(folderId)?.parentId
  const { moved, project } = await moveProjectMemoryApi(folderId, entries)
  takeProject(project)
  if (parentId && state.projectDetail[parentId]) loadProject(parentId)
  return moved
}

/** Move a folder's files up into its project. */
export async function moveFilesUp(folderId: string, ids: string[]) {
  const parentId = projectById(folderId)?.parentId
  const { moved, project } = await moveProjectFilesApi(folderId, ids)
  takeProject(project)
  if (parentId) loadProject(parentId)
  loadProjects()
  return moved
}

/** Read the project's instructions, memory and files in this chat, or leave them out. */
export function setProjectContext(threadId: string, on: boolean) {
  patchThread(threadId, (t) => ({ ...t, projectContextOff: on ? undefined : true }))
  putThread({ id: threadId, projectContextOff: !on }).catch(fail)
}

// --- settled and snoozed (settle.ts) ------------------------------------------------

const shelfSync = createShelfSync()

function writeSettle(id: string, change: SettleFields, { quiet = false } = {}) {
  if ('settledOverride' in change && change.settledOverride !== 'settled') backInPlay(id)
  patchThread(id, (t) => ({ ...t, ...change }))
  const wire: Record<string, unknown> = { id }
  for (const [k, v] of Object.entries(change)) wire[k] = v ?? null
  shelfSync.save(id, change, () => putThread(wire), e => {
    if (!fail(e) && !quiet) pushError(`Couldn’t save the chat change. ${networkText(e)}`)
  })
}

function undoable(id: string, text: string, before: SettleFields, onUndo?: () => void) {
  pushToast(text, 'info', { action: { label: 'Undo', onClick: () => { writeSettle(id, before); onUndo?.() } } })
}

/**
 * Settle a chat by hand, with an Undo. False when it can't be (unknown, or a reply is running).
 * `onUndo` runs after the Undo puts it back: settleOpen.ts reopens the chat it moved him off.
 */
export function settleThread(id: string, { onUndo }: { onUndo?: () => void } = {}): boolean {
  const t = state.threads.find((x) => x.id === id)
  if (!t || state.runs[id]) return false
  const before = beforeSettle(t, now(), state.prefs.autoSettleDays ?? 3, !!attentionOf(t, state.handoffs[id]), state.openedSettled)
  writeSettle(id, settleChange(now()))
  if (t.kind === 'temporary') settleGhost(id, threadTitle(t), before, onUndo)
  else undoable(id, `Settled “${threadTitle(t)}”`, before, onUndo)
  return true
}

/**
 * A ghost chat settled is gone: off every list at once (settle.ts ghostGone), off the
 * screen if it was open, and deleted once the toast's Undo has passed. A tab closed
 * before then leaves it settled, so hidden, until the bridge drops it at midnight.
 */
function settleGhost(id: string, title: string, before: SettleFields, onUndo?: () => void) {
  if (state.activeId === id) set({ activeId: null })
  pushToast(`Ghost chat “${title}” is gone`, 'info', {
    duration: 6000,
    action: { label: 'Undo', onClick: () => { writeSettle(id, before); onUndo?.() } },
    onExpire: () => {
      const t = state.threads.find((x) => x.id === id)
      if (t?.kind === 'temporary' && t.settledOverride === 'settled') void removeThread(id)
    },
  })
}

export function unsettleThread(id: string) {
  const t = state.threads.find((x) => x.id === id)
  if (t) writeSettle(id, unsettleChange(now()))
}

/** Off the shelf while open (un-settled, or written in): it keeps its place from now on (settle.ts keptOpenId). */
function backInPlay(id: string) {
  if (state.openedSettled === id) set({ openedSettled: null })
}

/**
 * settle.ts ownerMessageChange, shown at once rather than on the next list read. `answered`: a new
 * turn, which also clears "waiting on you".
 */
export function wakeOnOwnerMessage(id: string, answered = false) {
  backInPlay(id)
  patchThread(id, (t) => (t.settledOverride || t.settledAt || t.snoozedUntil || t.snoozedAt || t.doneAt || (answered && t.needsReply)
    ? { ...t, ...ownerMessageChange(t, now()), ...(answered ? { needsReply: undefined, keepUnread: undefined } : {}) }
    : t))
}

export function snoozeThread(id: string, until: number) {
  const t = state.threads.find((x) => x.id === id)
  if (!t || until <= now()) return
  const before = { snoozedAt: t.snoozedAt, snoozedUntil: t.snoozedUntil }
  writeSettle(id, snoozeChange(until, now()))
  undoable(id, `Snoozed “${threadTitle(t)}” until ${wakeDescription(until, now())}`, before)
}

/** Wake a snoozed chat now, or clear the "Woke" mark on one that already has. */
export function wakeThread(id: string) {
  const t = state.threads.find((x) => x.id === id)
  if (t?.snoozedUntil) writeSettle(id, wakeChange(t, now()))
}

/** Clear a chat's "waiting on you" mark without replying. Opening the chat does this too (ChatView). */
export function markRead(threadId: string) {
  writeSettle(threadId, { needsReply: false, keepUnread: false }, { quiet: true })
}

/** Put the mark back, to come back to the chat later. Unlike a finished reply, opening it doesn't clear this; replying or Mark as read does. */
export function markUnread(threadId: string) {
  writeSettle(threadId, { needsReply: true, keepUnread: true })
}

/** Link a chat to one of the owner's tasks (Chats panel → Tasks), or unlink it with null. */
export function linkTask(threadId: string, taskId: string | null) {
  // The old task's finish no longer counts; the bridge's answer says whether the new one is done.
  const next = taskId || undefined
  patchThread(threadId, (t) => ({ ...t, taskId: next, taskDoneAt: undefined }))
  putThread({ id: threadId, taskId })
    .then((saved: { taskDoneAt?: number } | null) => {
      if (saved?.taskDoneAt) patchThread(threadId, (t) => (t.taskId === next ? { ...t, taskDoneAt: saved.taskDoneAt } : t))
    })
    .catch(fail)
}

/** Move a chat into a project, or back to Home with null. Its files come with it. */
export async function moveThread(threadId: string, projectId: string | null) {
  patchThread(threadId, (t) => ({ ...t, projectId: projectId || undefined, ...(projectId ? { kind: 'regular' as const, expiresAt: undefined } : {}) }))
  try {
    await putThread({ id: threadId, projectId })
    if (projectId) loadProject(projectId)
    loadProjects()
  } catch (e) { fail(e) }
}

// --- the chat's browser -------------------------------------------------------
// Only the first frame of a turn can open an empty desktop slot automatically.
// A chat already browsing in the background comes back with its preview.
const browserDismissed = new Set<string>()

async function loadBrowser(threadId: string) {
  const sentAt = handoffClock
  try {
    const r = await api<{ open: boolean; frame: BrowserFrame | null; handoff: BrowserHandoff | null }>(`/api/chat/browser?threadId=${encodeURIComponent(threadId)}`)
    if (r.frame && !state.browser[threadId]) set((s) => ({ browser: { ...s.browser, [threadId]: { ...r.frame!, live: !!s.runs[threadId] } } }))
    if (r.handoff && !answeredHandoffs.has(r.handoff.id)) onHandoff(threadId, r.handoff)
    // Answered elsewhere, or the browser closed: only one this device saw before asking.
    else if (!r.handoff && state.handoffs[threadId] && (handoffSeen.get(threadId) || 0) <= sentAt) onHandoff(threadId, null)
  } catch {}
}

// When this device last learned of each chat's handoff (a count, not a clock),
// and the ones it answered: a list or browser read sent before then cannot take
// one back, and none brings back one answered here.
let handoffClock = 0
const handoffSeen = new Map<string, number>()
const answeredHandoffs = new Set<string>()

/**
 * The handoffs a chat list names (`handoff` on a summary, the bridge's
 * withHandoff), taken off the threads. A chat whose run this device follows keeps
 * what its stream said; for the rest the list is the word, except that it cannot
 * undo what this device learned after asking, or bring back one it answered.
 */
function takeHandoffs(threads: ChatThread[], sentAt: number) {
  const named = new Map<string, BrowserHandoff>()
  for (const t of threads) {
    const h = (t as ChatThread & { handoff?: BrowserHandoff }).handoff
    if (h && !answeredHandoffs.has(h.id)) named.set(t.id, h)
    delete (t as { handoff?: unknown }).handoff
  }
  return (s: ChatState) => {
    const out: Record<string, BrowserHandoff> = {}
    for (const [id, h] of Object.entries(s.handoffs)) {
      if (s.runs[id] || named.has(id) || (handoffSeen.get(id) || 0) > sentAt) out[id] = h
    }
    for (const [id, h] of named) if (!s.runs[id] && out[id]?.id !== h.id) { out[id] = h; handoffSeen.set(id, ++handoffClock) }
    return out
  }
}

function onBrowserFrame(threadId: string, frame: BrowserFrame) {
  set(s => {
    const previous = s.browser[threadId]
    const runStart = s.runs[threadId]?.startedAt
    const first = !previous?.live || previous.runStart !== runStart
    const reveal = s.activeId === threadId && !s.browserOpen && (s.handoffs[threadId] ||
      (first && !s.artifact && !s.agentsOpen && !s.filesOpen && !browserDismissed.has(threadId) && !narrowScreen()))
    return {
      browser: { ...s.browser, [threadId]: { ...frame, live: true, runStart, previewHidden: !first && previous.previewHidden } },
      ...(reveal ? { browserOpen: true, artifact: null, agentsOpen: false, filesOpen: false } : {}),
    }
  })
}

// A handoff opens the panel even if it was closed, phone included: the owner has
// something to do in it.
function onHandoff(threadId: string, handoff: BrowserHandoff | null) {
  handoffSeen.set(threadId, ++handoffClock)
  set((s) => {
    const handoffs = { ...s.handoffs }
    if (handoff) handoffs[threadId] = handoff
    else delete handoffs[threadId]
    return { handoffs }
  })
  if (handoff && state.activeId === threadId && state.browser[threadId]) {
    browserDismissed.delete(threadId)
    set({ browserOpen: true, artifact: null, agentsOpen: false, filesOpen: false })
  }
}

/**
 * The owner's Check now, Wake now or Stop on one of the chat's waits (chat/waits.ts). The chat
 * takes the bridge's list after it; a wake starts a reply there, which the run watcher picks up.
 */
export async function actOnWait(threadId: string, waitId: string, action: 'check' | 'wake' | 'cancel') {
  try {
    const r = await waitAction(waitId, action)
    patchThread(threadId, (t) => ({ ...t, waits: r.waits?.length ? r.waits : undefined }))
    if (action === 'wake') watchQueue(threadId)
  } catch (e: any) {
    if ((e as { status?: number })?.status === 404) {
      patchThread(threadId, (t) => ({ ...t, waits: t.waits?.filter((w) => w.id !== waitId) }))
      return
    }
    if (!fail(e)) pushError(`Couldn't ${action === 'cancel' ? 'stop' : action} the wait: ${e?.message || 'Totem is out of reach'}`)
  }
}

/** Done or Skip on a handoff. Past the agent's wait, it goes as his next message. */
export async function answerHandoff(threadId: string, action: 'done' | 'skip') {
  const handoff = state.handoffs[threadId]
  if (!handoff) return
  answeredHandoffs.add(handoff.id)
  onHandoff(threadId, null)
  try {
    const r = await api<{ live: boolean; message: string | null }>('/api/chat/browser/handoff', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId, id: handoff.id, action }) })
    if (!r.live && r.message) send({ threadId, text: r.message })
  } catch (e: any) {
    // A 404: it was already over (answered elsewhere, or the browser closed).
    if ((e as { status?: number })?.status === 404) return
    // Not taken: it is still waiting on him.
    answeredHandoffs.delete(handoff.id)
    if (!state.handoffs[threadId]) onHandoff(threadId, handoff)
    if (!fail(e)) pushError(`Couldn't answer the browser handoff: ${e?.message || 'Totem is out of reach'}`)
  }
}

const narrowScreen = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches

/** A browser read can return the last page from an earlier turn. Only a frame
 * sent by this run means the agent is browsing now. */
export function browsingFrame(s: ChatState, id: string) {
  const frame = s.browser?.[id]
  return frame?.live && frame.runStart !== undefined && frame.runStart === s.runs[id]?.startedAt ? frame : null
}

export function hideBrowserPreview() {
  const id = state.activeId
  if (id && state.browser[id]) set(s => ({ browser: { ...s.browser, [id]: { ...s.browser[id], previewHidden: true } } }))
}

export function showBrowser(open: boolean) {
  const id = state.activeId
  if (id && !open) browserDismissed.add(id)
  if (id && open) browserDismissed.delete(id)
  set(s => ({
    browserOpen: open,
    ...(open ? { artifact: null, agentsOpen: false, filesOpen: false } : {}),
    ...(open && id && s.browser[id]?.previewHidden ? { browser: { ...s.browser, [id]: { ...s.browser[id], previewHidden: false } } } : {}),
  }))
}

/** Open the Agents panel (on one sub-agent, by its tool card id) or close it. */
export function showAgents(open: boolean, focus: string | null = null) {
  set({ agentsOpen: open, ...(open ? { artifact: null, browserOpen: false, filesOpen: false, ...(focus ? { agentFocus: focus } : {}) } : {}) })
}

/** Open or close the Files panel: the chat's own folder on the box, T3 Code's files viewer. */
export function showFiles(open: boolean) {
  set({ filesOpen: open, ...(open ? { artifact: null, browserOpen: false, agentsOpen: false } : {}) })
  if (open && state.activeId) loadFiles(state.activeId)
}

/** List what the chat's agent has saved (data/chat-outputs/<thread>). */
export async function loadFiles(threadId: string) {
  try {
    const r = await api<ChatFiles>(`/api/chat/files?thread=${encodeURIComponent(threadId)}`)
    set((s) => ({ files: { ...s.files, [threadId]: r } }))
  } catch (e: any) { if (e instanceof AuthError) fail(e) }
}

const safeDecode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
const stillOpen = (id: string) => state.artifact?.uploadId === id

/** What the canvas says in place of a file the bridge refused (by HTTP status). */
export function refusalMessage(status: number, what = 'file') {
  return status === 401 ? `Sign in to Totem again to open this ${what}.`
    : status === 403 ? `Totem does not share this ${what}: it is outside the folders it may serve.`
    : status === 404 ? `This ${what} is no longer there. Ask for it again, or refresh the Files panel.`
    : `Couldn’t open this ${what}${status ? ` (HTTP ${status})` : ''}. Try again in a moment.`
}

function openFailed(base: Artifact, e: any, what = 'file') {
  fail(e) // a lapsed sign-in also brings the sign-in screen up
  if (stillOpen(base.uploadId)) openArtifact({ ...base, error: refusalMessage(e instanceof ApiError ? e.status : 0, what) })
}

/**
 * Open a file on the box, by absolute path, in the canvas. Every way in (a reply's
 * link, the Files panel, a `?file=` redirect) comes here: the bridge checks the
 * path and hands back a signed link, which the canvas's fetch, frames and images
 * can all read without the bearer (a dashboard unlocked with BRIDGE_SECRET has no
 * session cookie, and the bare raw URL answered those 401).
 */
export async function openFile(path: string) {
  const name = path.split('/').pop() || path
  const base: Artifact = { uploadId: `file:${path}`, name, mime: mimeOf(name), path }
  openArtifact(base)
  try {
    const link = await api<{ path: string; name: string; mime: string; size: number; url: string }>(`/api/chat/files/link?path=${encodeURIComponent(path)}`)
    if (stillOpen(base.uploadId)) openArtifact({ ...base, name: link.name || name, mime: link.mime || base.mime, size: link.size, url: link.url, path: link.path || path })
  } catch (e) { openFailed(base, e) }
}

/**
 * Open something else the Totem server serves (an upload, a chart page, an
 * attachment) in the canvas: the desktop app's links to it, which used to leave
 * for the system browser. A HEAD says what it is; a chart served inline under its
 * own sandbox is framed by URL so that sandbox (VISUAL_CSP) still holds.
 */
export async function openResource(href: string) {
  const url = new URL(href, window.location.href)
  const guess = safeDecode(url.pathname.split('/').filter(Boolean).pop() || 'file')
  const base: Artifact = { uploadId: `url:${url.pathname}${url.search}`, name: guess, mime: mimeOf(guess) }
  openArtifact(base)
  try {
    const r = await fetch(url.href, { method: 'HEAD', headers: authHeaders(), credentials: 'same-origin' })
    if (r.status === 401) throw new AuthError()
    if (!r.ok) throw new ApiError(r.statusText, r.status, 'HTTP_ERROR')
    const disposition = r.headers.get('content-disposition') || ''
    const named = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1] || disposition.match(/filename="([^"]*)"/i)?.[1]
    const name = named ? safeDecode(named) : guess
    const mime = (r.headers.get('content-type') || '').split(';')[0].trim() || mimeOf(name)
    const frame = /html/.test(mime) && /^inline/i.test(disposition) && /\bsandbox\b/.test(r.headers.get('content-security-policy') || '')
    const size = Number(r.headers.get('content-length')) || undefined
    if (stillOpen(base.uploadId)) openArtifact({ ...base, name, mime, size, url: url.href, frame })
  } catch (e) { openFailed(base, e, 'link') }
}

const MIME_BY_EXT: Record<string, string> = {
  md: 'text/markdown', markdown: 'text/markdown', html: 'text/html', htm: 'text/html', csv: 'text/csv', tsv: 'text/tab-separated-values',
  txt: 'text/plain', log: 'text/plain', json: 'application/json', yml: 'text/yaml', yaml: 'text/yaml', xml: 'application/xml',
  ics: 'text/calendar', svg: 'image/svg+xml', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp',
}
export const mimeOf = (name: string) => MIME_BY_EXT[(name.split('.').pop() || '').toLowerCase()] || 'application/octet-stream'

export function focusAgent(id: string | null) {
  set({ agentFocus: id })
}

export type BrowserInput = RawInput | { kind: 'look' }

// The owner's own clicks and keys, sent one at a time so they land in order.
let browserQueue: Promise<unknown> = Promise.resolve()

/** Drive the chat's browser by hand (sign in, dismiss a banner); shows the frame it leaves. */
export function browserInput(threadId: string, input: BrowserInput, owner?: string) {
  browserQueue = browserQueue.then(async () => {
    try {
      const r = await api<{ frame: BrowserFrame | null }>('/api/chat/browser/input', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId, ...(owner ? { owner } : {}), ...input }) })
      if (r.frame) set((s) => ({ browser: { ...s.browser, [threadId]: { ...r.frame!, live: !!s.runs[threadId] } } }))
    } catch (e: any) { if (input.kind !== 'look') fail(e) }
  })
  return browserQueue
}

/** Close the chat's browser for good: tabs, cookies and all. */
export async function closeBrowser(threadId: string) {
  set((s) => { const b = { ...s.browser }; delete b[threadId]; const h = { ...s.handoffs }; delete h[threadId]; return { browser: b, handoffs: h, browserOpen: s.activeId === threadId ? false : s.browserOpen } })
  try { await api('/api/chat/browser/close', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId }) }) } catch (e: any) { fail(e) }
}

// One-tap voice from anywhere: the phone's voice button sets this, and the chat
// view opens voice mode on a fresh chat as soon as it is showing.
let voiceRequested = false
export function requestVoice() { voiceRequested = true; set({ activeId: null, artifact: null }) }
export function takeVoiceRequest() { const v = voiceRequested; voiceRequested = false; return v }

export function openArtifact(a: Artifact | null) {
  set({ artifact: a, ...(a ? { browserOpen: false, agentsOpen: false, filesOpen: false } : {}) })
}

// Syncs run in order of asking; an answer older than one already applied is dropped.
let syncAsked = 0
let syncApplied = 0
/** Changes each time the bridge's list of chats is applied; 0 until it first answers (a failed sync leaves it). */
export const listAnswered = () => syncApplied
// At most this many changed chats with loaded windows are read again per sync (the open chat
// always is); the rest take the fresh summary, as before #383, except a chat whose window must
// not be dropped yet (an unsent message, a read out), which stays stale for a later sync.
const STALE_READS = 6

/**
 * Pull the list (summaries) and merge it chat by chat (mergeSummary). A thread
 * with a live local run keeps its live copy. An opened chat that changed on the
 * bridge reads its latest window again. Resolves false when the bridge was not reached.
 */
export async function syncThreads(): Promise<boolean> {
  const asked = ++syncAsked
  const shelf = shelfSync.read()
  try {
    if (!localStorage.getItem(MIGRATED)) {
      // One-time upload of chats that only ever lived in this browser.
      try {
        const legacy = JSON.parse(localStorage.getItem(LEGACY_KEY) || '[]')
        for (const t of Array.isArray(legacy) ? legacy : []) { if (!isExpired(t)) await putThread(t).catch(() => {}) }
      } catch {}
      localStorage.setItem(MIGRATED, '1')
    }
    const sentAt = handoffClock
    const { threads } = await getThreadSummaries()
    if (asked < syncApplied) return true
    syncApplied = asked
    const listed = takeHandoffs(threads as ChatThread[], sentAt)
    const stale: string[] = []
    set((s) => {
      const handoffs = sameRecord(s.handoffs, listed(s))
      const kept = { ...s, handoffs }
      // Chats not kept go back to summaries first, so none of them is read again for nothing.
      const local = new Map(evictWindows(s.threads, kept).map((t) => [t.id, t]))
      let reads = 0
      const merged = withOutbox((threads as ChatThread[]).map((summary) => {
        const mine = local.get(summary.id)
        if (mine && s.runs[summary.id]) return mine
        const remote = shelf.merge(mine, summary)
        const { thread, stale: changed } = mergeSummary(mine, remote)
        if (!changed) return thread
        // The open chat always reads again; others while few, else back to the fresh summary (its
        // attention, cards and preview current at once), unless dropping the window would lose
        // something: a message not sent, or a read of it still out. Those wait, stale, for a later sync.
        if (remote.id === s.activeId || reads < STALE_READS) { if (remote.id !== s.activeId) reads++; stale.push(remote.id); return thread }
        if (mine && (latestReads.has(mine.id) || earlierReads.has(mine.id) || mine.messages.some((m) => m.unsent))) return thread
        return remote
      }), new Set(Object.keys(s.runs)), threads)
      // A thread created here a moment ago may not have reached the bridge yet.
      for (const t of s.threads) if (s.runs[t.id] && !merged.some((m) => m.id === t.id)) merged.push(t)
      // A sync that changed nothing leaves the list and the handoffs as they were.
      return { threads: sameList(s.threads, sortThreads(merged)), loaded: true, handoffs, browser: evictFrames(kept) }
    })
    for (const id of stale) loadLatest(id)
    return true
  } catch (e) {
    fail(e)
    set({ loaded: true })
    return false
  } finally {
    shelf.finish()
  }
}

/**
 * Follow a run the bridge has going: a run's events go onto real messages, never onto a
 * summary's preview, so the chat's window is read first if it is not loaded. False when
 * it is still a summary (the read failed) and nothing was attached.
 */
async function attachLoaded(threadId: string, startedAt: number): Promise<boolean> {
  const loaded = () => isLoaded(state.threads.find((t) => t.id === threadId))
  if (!state.runs[threadId] && !loaded()) await loadLatest(threadId)
  if (state.runs[threadId]) return true
  if (!loaded()) return false
  watchRun(threadId, 0, startedAt)
  return true
}

/** Re-attach to runs still going on the bridge (a reload mid-answer). */
export async function resumeRuns() {
  try {
    const { runs } = await getRuns()
    for (const r of runs) {
      // Still a summary (the read failed): the next refresh attaches it.
      if (r.status === 'running' && !state.runs[r.threadId]) await attachLoaded(r.threadId, r.startedAt)
    }
  } catch (e) { fail(e) }
}

let started = false
export { WAKE_FRESH }
const wakeListeners = new Set<() => void>()
/**
 * Read something again when the page wakes (focus, the tab showing again, the network back)
 * and the last full refresh is older than WAKE_FRESH (initChat). Settings saved on another
 * device (the snooze options, snooze/settings.ts) are read again here, not only at load.
 */
export function onChatWake(fn: () => void) { wakeListeners.add(fn); return () => { wakeListeners.delete(fn) } }

export function initChat(authError: () => void) {
  onAuthError = authError
  if (started) return
  started = true
  // The chat the page opened on: its browser too, so a handoff waiting on him opens the panel.
  if (state.activeId) { openThread(state.activeId); loadBrowser(state.activeId) }
  // When a refresh last went through, and whether the 30-second one was skipped while hidden.
  let refreshedAt = 0
  let missedTick = false
  syncThreads().then((ok) => { if (ok) refreshedAt = Date.now(); resumeRuns() })
  loadProjects()
  loadProviders()
  loadCapabilities()
  loadPrefs()
  const refresh = async () => {
    // A run the bridge started from a queue, or from another device, shows live here too.
    const ok = await syncThreads()
    resumeRuns()
    loadProjects()
    // The agent edits the memory and adds files while it works; keep the open project's page current.
    if (state.projectId) loadProject(state.projectId)
    if (ok) { refreshedAt = Date.now(); missedTick = false }
    return ok
  }
  // A wake soon after a full refresh: the chat list and the runs only.
  const lightRefresh = async () => {
    const ok = await syncThreads()
    if (ok) resumeRuns()
    return ok
  }
  // Waking (focus, the tab showing again, the network back) fires several of
  // these at once: one refresh for all of them. Just after a wake the network is
  // often not up yet, so a failed refresh tries again after 3 s and 10 s. A focus
  // within WAKE_FRESH of the last full refresh reads only the chat list and the runs
  // (a reply that ended on the phone a moment ago shows as soon as he looks); the
  // projects, the open project and what rides on the wake (wakeListeners: settings,
  // snooze options) wait for the next full one. The network coming back, or a refresh
  // skipped while hidden, always reads everything.
  let wakeTimer: ReturnType<typeof setTimeout> | null = null
  let wakeForced = false
  let retryTimers: ReturnType<typeof setTimeout>[] = []
  // Each wake's own retries: a newer wake replaces them, and an older retry never clears a newer wake's.
  let wakeGen = 0
  const wake = (e?: Event) => {
    if (e?.type === 'online') wakeForced = true
    if (wakeTimer) clearTimeout(wakeTimer)
    wakeTimer = setTimeout(async () => {
      wakeTimer = null
      const forced = wakeForced || missedTick
      wakeForced = false
      const light = !forced && Date.now() - refreshedAt < WAKE_FRESH
      if (!light) wakeListeners.forEach((fn) => fn())
      const read = light ? lightRefresh : refresh
      const gen = ++wakeGen
      retryTimers.forEach(clearTimeout)
      retryTimers = []
      if (await read() || gen !== wakeGen) return
      // Not while hidden: showing the page again is a wake of its own.
      const again = (ms: number, last: boolean) => setTimeout(async () => {
        if (gen !== wakeGen || document.visibilityState === 'hidden') return
        if (await read() || last) { if (gen === wakeGen) { retryTimers.forEach(clearTimeout); retryTimers = [] } }
      }, ms)
      retryTimers = [again(3_000, false), again(10_000, true)]
    }, 300)
  }
  window.addEventListener('focus', wake)
  window.addEventListener('online', wake)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake() })
  // Not while hidden (a minimised window): showing it again reads at once.
  setInterval(() => { if (document.visibilityState === 'hidden') missedTick = true; else void refresh() }, 30_000)
  setInterval(() => set((s) => ({ threads: sameList(s.threads, sortThreads(s.threads)) })), 60_000)
  // A task was finished or reopened here (the Tasks page, a task card, a chat's task bar): the
  // list says when each chat's task was done (`taskDoneAt`, settle.ts), so read it again now
  // rather than at the next 30-second refresh, and its chats settle or come back at once.
  onTasksChanged('chat', () => { void syncThreads() })
}

/** Take the bridge's copy of a thread (a voice exchange it just saved). */
export function adoptThread(thread: ChatThread) {
  if (thread?.id) upsertThread(thread)
}

export function renameThread(id: string, title: string) {
  patchThread(id, (t) => ({ ...t, title }))
  putThread({ id, title }).catch(fail)
}

/** Rewrite a chat's title from the whole conversation (the title model in Settings → Chat). */
export async function regenerateTitle(id: string) {
  if (state.retitling[id]) return
  set((s) => ({ retitling: { ...s.retitling, [id]: true } }))
  try {
    const { title, icon } = await api<{ title: string; icon: string | null }>('/api/chat/title', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId: id }) })
    patchThread(id, (t) => ({ ...t, title, ...(icon ? { icon } : {}) }))
  } catch (e: any) {
    if (!fail(e)) pushError(`Couldn't regenerate the title: ${e.message}`)
  } finally {
    set((s) => { const r = { ...s.retitling }; delete r[id]; return { retitling: r } })
  }
}

export function setPinned(id: string, pinned: boolean) {
  // A pinned chat is in use: pinning takes it off the Settled shelf and wakes it.
  const t = state.threads.find((x) => x.id === id)
  if (pinned && t && (t.settledOverride === 'settled' || t.snoozedUntil)) {
    writeSettle(id, { pinned, settledOverride: undefined, settledAt: undefined, snoozedUntil: undefined, snoozedAt: undefined })
    return
  }
  writeSettle(id, { pinned })
}

/** Who is in a group chat: totem ids. An empty list makes it a plain chat again. */
export function setMembers(id: string, members: string[]) {
  patchThread(id, (t) => ({ ...t, members: members.length ? members : undefined }))
  putThread({ id, members }).catch(fail)
}

export function keepThread(id: string) {
  patchThread(id, (t) => ({ ...t, kind: 'regular', expiresAt: undefined }))
  putThread({ id, kind: 'regular' }).catch(fail)
}

export function setThreadModel(id: string, patch: { provider?: string; modelSettings?: Partial<ModelSettings> }) {
  patchThread(id, (t) => ({ ...t, ...(patch.provider ? { provider: patch.provider } : {}), ...(patch.modelSettings ? { modelSettings: patch.modelSettings } : {}) }))
  putThread({ id, ...patch }).catch(fail)
}

export async function removeThread(id: string) {
  state.runs[id]?.handle?.detach()
  if (state.runs[id]) stopChat(id).catch(() => {})
  set((s) => {
    const runs = { ...s.runs }
    delete runs[id]
    return { threads: s.threads.filter((t) => t.id !== id), runs, activeId: s.activeId === id ? null : s.activeId }
  })
  await shelfSync.pending(id)
  await apiDeleteThread(id).catch(fail)
}

// --- runs -------------------------------------------------------------------

function setRun(id: string, patch: Partial<RunState> | null) {
  // The same values again (`activity: ''` on every token) change nothing.
  const cur = state.runs[id]
  if (patch && cur && (Object.keys(patch) as (keyof RunState)[]).every((k) => Object.is(patch[k], cur[k]))) return
  set((s) => {
    const runs = { ...s.runs }
    if (patch === null) delete runs[id]
    else runs[id] = { ...(runs[id] || { seq: 0, activity: '', startedAt: now(), handle: null }), ...patch }
    const frame = s.browser[id]
    if (!cur && patch && frame?.live && frame.runStart !== runs[id].startedAt) {
      browserDismissed.delete(id)
      return { runs, browser: { ...s.browser, [id]: { ...frame, live: false, previewHidden: false } } }
    }
    return { runs }
  })
}

/** Update one part of one message in place (a proposal card after Accept). */
export function patchMessagePart(threadId: string, messageId: string, partId: string, patch: Record<string, unknown>) {
  patchThread(threadId, (t) => ({
    ...t,
    messages: t.messages.map((m) => (m.id !== messageId ? m : { ...m, parts: (m.parts || []).map((p: any) => (p.id === partId ? { ...p, ...patch } : p)) })),
  }))
}

function patchAssistant(threadId: string, fn: (m: ChatMessage) => ChatMessage) {
  patchThread(threadId, (t) => {
    const msgs = t.messages.slice()
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant') { msgs[i] = fn(msgs[i]); break }
    }
    return { ...t, messages: msgs, updatedAt: now() }
  })
}

// Listeners for voice mode, which wants to hear text as it arrives.
type Listener = (threadId: string, e: StreamEvent) => void
const listeners = new Set<Listener>()
export function onStreamEvent(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn) } }

// Events that end a reply or put something in front of the owner: drawn at once, not a frame or OTHER_RUN_MS later.
const URGENT_EVENTS = new Set<StreamEvent['type']>(['start', 'steer', 'done', 'end', 'error', 'approval', 'secret', 'questions', 'inbox', 'queue', 'handoff'])

function handleEvent(threadId: string, e: StreamEvent) {
  holdNotifications(threadId, () => applyRunEvent(threadId, e))
  if (URGENT_EVENTS.has(e.type)) flushNotify()
}

/**
 * Where the run's stream has got to, for attaching again after a drop. Bookkeeping that is
 * never drawn, so it is kept on the run in place: a new `runs` on every token would redraw
 * everything that reads it (the open chat, the chats panel, Running chats) 30 times a second.
 */
function noteSeq(threadId: string, seq: number) {
  const run = state.runs[threadId]
  if (run) run.seq = seq
  else setRun(threadId, { seq })
}

function applyRunEvent(threadId: string, e: StreamEvent) {
  if (typeof e.seq === 'number') noteSeq(threadId, e.seq)
  listeners.forEach((fn) => { try { fn(threadId, e) } catch {} })
  switch (e.type) {
    case 'start':
      outboxDrop(threadId)
      // Swap the optimistic pair for the bridge's real messages (real ids).
      patchThread(threadId, (t) => {
        const msgs = t.messages.slice()
        const ai = msgs.length - 1
        const ui = ai - 1
        if (msgs[ai]?.role === 'assistant' && msgs[ai].id === e.assistantMessage.id) {
          // The bridge's own copy, from a window read mid-reply: this is a replay from the run's
          // start, which rebuilds the reply, so it starts over rather than doubling its text.
          msgs[ai] = e.assistantMessage
          if (msgs[ui]?.role === 'user') msgs[ui] = e.userMessage
        } else if (msgs[ai]?.role === 'assistant' && msgs[ai].status === 'streaming') {
          const live = msgs[ai]
          // Compact and send's stand-in divider gives way to the bridge's own (same compaction, real id).
          const kept = (live.parts || []).filter((p) => !(p.type === 'compaction' && p.id.startsWith('local-')))
          msgs[ai] = { ...e.assistantMessage, parts: kept.length ? kept : e.assistantMessage.parts, content: live.content || e.assistantMessage.content }
          if (msgs[ui]?.role === 'user') msgs[ui] = e.userMessage
        } else if (msgs[ai]?.id === e.userMessage.id) {
          // Retry saw this message in the summary before the stream reattached.
          msgs[ai] = e.userMessage
          msgs.push(e.assistantMessage)
        } else {
          msgs.push(e.userMessage, e.assistantMessage)
        }
        // The account that answered is the chat's account from now on.
        // A queued message that has started is no longer waiting.
        const queue = e.queuedId ? (t.queue || []).filter((q) => q.id !== e.queuedId) : t.queue
        return { ...t, messages: msgs, provider: e.provider, queue }
      })
      break
    case 'queue':
      patchThread(threadId, (t) => ({ ...t, queue: e.queue, queueHeld: e.queueHeld }))
      break
    case 'steer':
    case 'questions':
    case 'secret':
    case 'approval':
    case 'inbox':
    case 'visual':
    case 'context':
    case 'compaction':
    case 'delta':
    case 'tool':
    case 'agent':
    case 'image':
    case 'tool_image':
      // A sub-agent's step is not the reply moving on: the activity line stays.
      if (e.type !== 'agent' && (e.type !== 'tool' || (e as any).tool?.phase !== 'end')) setRun(threadId, { activity: '' })
      patchAssistant(threadId, (m) => applyEvent(m, e))
      break
    case 'activity':
      setRun(threadId, { activity: e.text })
      break
    case 'browser':
      onBrowserFrame(threadId, { tabId: e.tabId, url: e.url, title: e.title, image: e.image, at: e.at })
      break
    case 'handoff':
      onHandoff(threadId, e.handoff)
      break
    case 'title':
      patchThread(threadId, (t) => ({ ...t, title: e.title, ...(e.icon ? { icon: e.icon } : {}) }))
      break
    case 'done':
      patchAssistant(threadId, (m) => ({ ...e.message, parts: e.message.parts?.length ? e.message.parts : m.parts }))
      // The bridge marks it waiting on him too; this shows it without a sync.
      // Not after a compaction (`/compact`, context.ts): housekeeping is nothing to read.
      if (e.message.status !== 'stopped') patchThread(threadId, (t) => (t.totemId || isCompactionTurn(t.messages[t.messages.findIndex((m) => m.id === e.message.id) - 1]) ? t : { ...t, needsReply: true, ...(t.snoozedUntil && t.snoozedUntil > now() && !t.snoozeHeld ? { snoozedUntil: now() } : {}) }))
      break
    case 'error':
      patchAssistant(threadId, (m) => ({ ...m, status: 'error', error: e.text }))
      break
    case 'end': {
      setRun(threadId, null)
      // The agent may have made, filed or finished a task: the task views read again.
      announceTasks('chat')
      // The bridge's copy is the settled one (counts, ids); a window that arrived mid-run was put off until now.
      loadLatest(threadId, { fresh: true })
      // The bridge starts the next queued message itself: pick its run up.
      if (state.threads.find((t) => t.id === threadId)?.queue?.length) watchQueue(threadId)
      const pid = state.threads.find((t) => t.id === threadId)?.projectId
      if (pid && state.projectDetail[pid]) loadProject(pid)
      browserDismissed.delete(threadId)
      if (state.browser[threadId]) set((s) => ({ browser: { ...s.browser, [threadId]: { ...s.browser[threadId], live: false } } }))
      break
    }
  }
}

/**
 * After a reply ends with messages queued, the bridge starts the next one (or
 * holds the queue). Look for that run a few times, then take the thread as the
 * bridge has it, which says whether the queue is held.
 */
function watchQueue(threadId: string) {
  let tries = 0
  const look = async () => {
    if (state.runs[threadId]) return
    try {
      const { runs } = await getRuns()
      const r = runs.find((x) => x.threadId === threadId && x.status === 'running')
      // Its window could not be read: look again, as for a run not started yet.
      if (r && await attachLoaded(threadId, r.startedAt)) return
    } catch (e) { if (fail(e)) return }
    if (++tries < 4) setTimeout(look, 400 * tries)
    else syncThreads()
  }
  setTimeout(look, 150)
}

function watchRun(threadId: string, since: number, startedAt: number, attempt = 0) {
  setRun(threadId, { seq: since, activity: '', startedAt })
  const handle = attachRun(threadId, since, (e) => handleEvent(threadId, e), (err) => {
    if (fail(err)) return
    // Just after a wake the bridge may not be reachable yet: try a few times
    // (1 s, 3 s, 9 s) before letting the run go and taking the bridge's copy.
    const status = (err as { status?: number })?.status || 0
    if (attempt < 3 && state.runs[threadId]?.handle === handle && !(status >= 400 && status < 500)) {
      const seq = state.runs[threadId].seq
      setRun(threadId, { handle: null })
      setTimeout(() => { if (state.runs[threadId] && !state.runs[threadId].handle) watchRun(threadId, seq, startedAt, attempt + 1) }, 1000 * 3 ** attempt)
      return
    }
    setRun(threadId, null)
    syncThreads()
  })
  setRun(threadId, { handle })
  handle.done.then(() => {
    // The stream ended without an `end` (network drop): re-sync rather than
    // leave a spinner on a run that may have finished.
    if (state.runs[threadId]?.handle === handle) {
      setRun(threadId, null)
      syncThreads()
    }
  })
}

export interface SendInput {
  threadId?: string | null
  text: string
  attachments?: Attachment[]
  kind?: 'regular' | 'temporary'
  provider?: string
  modelSettings?: Partial<ModelSettings>
  voice?: boolean
  /** Start a new chat inside this project. */
  projectId?: string | null
  /** A new project chat that leaves the project's context out. */
  projectContextOff?: boolean
  /** A new chat started from a task, linked to it from the first turn. */
  taskId?: string
  /** "Compact and send" (context.ts): the chat compacts first and the message waits right behind it. */
  compactFirst?: boolean
  /** A new chat pinned from the start (`$pin`). */
  pinned?: boolean
  /** A new chat out of the way until then (`$snooze`), even once its reply lands. */
  snoozeUntil?: number
  /** The bridge refused the message before starting it (not a message that never reached it, which stays as "Not sent"). */
  onRefused?: () => void
  /**
   * The bridge took it (its `start` arrived): only then does a `$snooze` send say
   * "Sent … Back …". One that never reaches the bridge stays Not sent, unsnoozed.
   */
  onStarted?: () => void
  /** Where it runs (docs/agent-hosts.md): a computer's id, null for Totem's server; left out, where the chat is. */
  host?: string | null
}

/** Start a turn. Returns the thread id (new chats get one here). */
export function send(input: SendInput): string {
  const threadId = input.threadId || newId()
  if (state.runs[threadId]) return threadId
  let thread = state.threads.find((t) => t.id === threadId) || null
  const existed = !!thread
  const projectId = thread ? thread.projectId : (input.projectId || undefined)
  // A send never makes or keeps a Voice chat (the bridge refuses it); it reads as regular here.
  const kind: 'regular' | 'temporary' = projectId ? 'regular' : (thread ? (thread.kind === 'temporary' ? 'temporary' : 'regular') : input.kind || 'regular')
  // Chosen from the chat as the list has it: a summary's preview still names its last reply's account and model.
  const { provider, row, settings } = threadChoice(thread, { provider: input.provider, modelSettings: input.modelSettings, projectId })
  // An earlier "yes" in the preview cannot confirm a second "yes" on Retry.
  const previousUserId = [...(thread?.messages ?? [])].reverse().find((m) => m.role === 'user' && !m.unsent)?.id
  // Sent before the chat's window arrived: its preview is no part of the chat. The
  // new turn stands alone until the run ends and the window is read (history.ts).
  if (thread?.summary) {
    const { summary: _s, ...rest } = thread
    thread = { ...rest, messages: [], history: { hasMore: (thread.messageCount || thread.messages.length) > 0, before: null } }
  }
  const wire = wireModel(row?.driver || 'cursor', settings)
  const t0 = now()
  // Where it runs (docs/agent-hosts.md): the bridge moves the chat only when told to.
  const host = input.host === undefined ? (thread?.host || null) : input.host
  const moveHost = thread ? input.host !== undefined && (input.host || null) !== (thread.host || null) : !!host
  const hostName = host ? hostById(host)?.name : undefined
  // Compact and send: what shows at once is the compaction, with his message waiting behind it.
  const compactFirst = !!thread && !!input.compactFirst
  const userMessage: ChatMessage = compactFirst
    ? { id: `local-${newId()}`, role: 'user', content: '/compact', command: 'compact', createdAt: t0 }
    : {
        id: `local-${newId()}`, role: 'user', content: input.text, createdAt: t0,
        ...(input.attachments?.length ? { attachments: input.attachments } : {}),
        ...(input.voice ? { voice: true } : {}),
      }
  const assistant: ChatMessage = {
    id: `local-${newId()}`, role: 'assistant', content: '', status: 'streaming', provider, createdAt: t0,
    ...(host ? { host, ...(hostName ? { hostName } : {}) } : {}),
    parts: compactFirst ? [{ type: 'compaction', id: `local-${newId()}`, status: 'running', trigger: 'onReturn', startedAt: t0 }] : [],
  }
  const contextOff = !!projectId && !thread && !!input.projectContextOff
  const taskId = !thread && input.taskId ? input.taskId : undefined
  const pinned = !thread && !!input.pinned
  const snoozeUntil = !thread && input.snoozeUntil && input.snoozeUntil > t0 ? input.snoozeUntil : undefined
  if (!thread) {
    thread = {
      id: threadId, kind, provider: kind === 'regular' ? provider : undefined, modelSettings: settings,
      ...(projectId ? { projectId } : {}), ...(contextOff ? { projectContextOff: true } : {}), ...(taskId ? { taskId } : {}),
      ...(pinned ? { pinned: true } : {}), ...(snoozeUntil ? { snoozedUntil: snoozeUntil, snoozedAt: t0, snoozeHeld: true } : {}),
      messages: [], createdAt: t0, updatedAt: t0, ...(kind === 'temporary' ? { expiresAt: endOfToday() } : {}),
    }
  }
  const queue = compactFirst ? [{ id: `local-${newId()}`, text: input.text, attachments: input.attachments || [], createdAt: t0 }, ...(thread.queue || [])] : thread.queue
  // A chat that exists keeps the bridge's `host` until the bridge says it moved (a refused
  // move must not leave the next send thinking it is already there); a new one starts here.
  upsertThread({ ...thread, ...(existed ? {} : { host: host || undefined }), messages: [...thread.messages, userMessage, assistant], updatedAt: t0, ...(compactFirst ? { queue } : {}) })
  const args: SendArgs = {
    threadId, text: input.text, attachments: (input.attachments || []).map((a) => a.id), provider,
    // The bridge keeps this model only when the turn runs on `provider`; a
    // temporary chat held to the default account drops it there.
    model: wire.model, effort: wire.effort, kind,
    modelSettings: settings, voice: input.voice,
    // Only read for a chat the bridge hasn't seen; an existing one keeps its project.
    ...(projectId ? { projectId } : {}),
    ...(contextOff ? { projectContextOff: true } : {}),
    ...(taskId ? { taskId } : {}),
    ...(compactFirst ? { compactFirst: true } : {}),
    ...(pinned ? { pinned: true } : {}),
    ...(snoozeUntil ? { snoozeUntil } : {}),
    ...(moveHost ? { host: host || 'server' } : {}),
  }
  // Kept for a message that never reaches the bridge, which shows it Not sent: never snoozed (his message wakes a chat).
  const { messages: _m, needsReply: _n, keepUnread: _k, snoozedUntil: _su, snoozedAt: _sa, snoozeHeld: _sh, ...meta } = thread
  // Unsent, Retry and Discard work on what he wrote; a compact-first send carries it in its args.
  const unsentAs: ChatMessage = compactFirst
    ? { id: userMessage.id, role: 'user', content: input.text, createdAt: t0, ...(input.attachments?.length ? { attachments: input.attachments } : {}) }
    : userMessage
  outboxPut(threadId, { args, previousUserId, message: unsentAs, thread: { ...meta, updatedAt: t0 }, at: t0 })
  const id = startRun(threadId, args, input.onRefused, input.onStarted)
  // Starting a turn wakes the chat (his message); a `$snooze` is that message's own, so it stays, as the bridge keeps it.
  if (snoozeUntil) patchThread(threadId, (t) => ({ ...t, snoozedUntil: snoozeUntil, snoozedAt: t0, snoozeHeld: true, unsettledAt: undefined }))
  return id
}

/** Send an unsent message again (or drop it if it turns out the bridge got it). `onRefused` as for `send`. */
export async function retryUnsent(threadId: string, onRefused?: () => void) {
  const e = readOutbox()[threadId]
  if (!e || state.runs[threadId]) return
  await syncThreads() // maybe it reached the bridge after all
  const still = readOutbox()[threadId]
  if (!still) { resumeRuns(); return }
  if (still.message.id !== e.message.id || state.runs[threadId]) return
  if (still.stopped) { delete still.stopped; outboxPut(threadId, still) }
  patchThread(threadId, (t) => ({
    ...t,
    messages: [
      ...t.messages.map((m) => (m.id === e.message.id ? { ...e.message } : m)),
      { id: `local-${newId()}`, role: 'assistant' as const, content: '', parts: [], status: 'streaming' as const, provider: e.args.provider, createdAt: now() },
    ],
  }))
  startRun(threadId, e.args, onRefused)
}

/** Take an unsent message back out of the chat, returning its text for the composer. */
export function discardUnsent(threadId: string): string {
  const e = readOutbox()[threadId]
  outboxDrop(threadId)
  if (!e) return ''
  // Compact and send: what he wrote is the message, not the compaction shown for it.
  if (e.args.compactFirst) patchThread(threadId, (t) => ({ ...t, queue: (t.queue || []).filter((q) => !q.id.startsWith('local-')) }))
  patchThread(threadId, (t) => ({ ...t, messages: t.messages.filter((m) => m.id !== e.message.id) }))
  if (!state.threads.find((t) => t.id === threadId)?.messages.length) set((s) => ({ threads: s.threads.filter((t) => t.id !== threadId) }))
  return e.message.content
}

/**
 * A new chat's `$snooze` the bridge refused before starting: take the snooze off the
 * chat, so it shows in the list with its error, and return what the error toast leads
 * with. Null when the send carried no snooze, or the bridge had started it.
 */
function refusedSnooze(threadId: string, args: SendArgs, began: boolean): string | null {
  if (began || !args.snoozeUntil) return null
  const t = state.threads.find((x) => x.id === threadId)
  if (!t?.snoozeHeld) return null
  patchThread(threadId, (x) => ({ ...x, snoozedUntil: undefined, snoozedAt: undefined, snoozeHeld: undefined }))
  const said = args.text.replace(/\s+/g, ' ').trim()
  return `${said ? `“${said.length > 40 ? `${said.slice(0, 40)}…` : said}”` : 'It'} wasn’t sent, so it isn’t snoozed`
}

function startRun(threadId: string, args: SendArgs, onRefused?: () => void, onStarted?: () => void) {
  setRun(threadId, { starting: true, seq: 0, activity: '', startedAt: now() })
  // Replying (or regenerating, or editing) is what clears "waiting on you".
  wakeOnOwnerMessage(threadId, true)
  void postTurn(threadId, args, onRefused, onStarted)
  return threadId
}

async function postTurn(threadId: string, args: SendArgs, onRefused?: () => void, onStarted?: () => void) {
  let began = false
  // The bridge clears unread and settled when this turn starts. A queued Undo
  // landing afterwards would put those marks back.
  const pending = shelfSync.pending(threadId)
  if (pending) {
    const cancelPendingSend = () => onError(new Error('Cancelled before sending'), true)
    setRun(threadId, { cancelPendingSend })
    await pending
    if (state.runs[threadId]?.cancelPendingSend !== cancelPendingSend) return
  }
  const handle = sendChat(args, (e) => {
    if (e.type === 'start' && !began) {
      began = true
      setRun(threadId, { starting: false })
      handleEvent(threadId, e)
      onStarted?.()
      return
    }
    handleEvent(threadId, e)
  }, onError)
  function onError(err: any, stopped = false) {
    if (fail(err)) { setRun(threadId, null); return }
    // Never reached the bridge: the message stays, marked unsent, with Retry —
    // and with no empty reply bubble under it. (A 4xx is a real refusal, not a
    // lost message: that keeps the old error-on-the-reply behaviour.)
    const box = readOutbox()[threadId]
    if (box && !(err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429)) {
      const reason = navigator.onLine === false ? 'You were offline' : networkText(err)
      if (stopped) box.stopped = true
      box.message.sendError = reason
      // A `$snooze` that never went is not snoozed: it would sit out of sight on the
      // Snoozed shelf with its Retry until it woke. It shows Not sent, and a retry
      // sends a plain message (`snoozeUntil` dropped).
      const unsnoozed = !!box.args.snoozeUntil
      if (unsnoozed) {
        delete box.args.snoozeUntil
        const t = state.threads.find((x) => x.id === threadId)
        if (t?.snoozeHeld) patchThread(threadId, (x) => ({ ...x, snoozedUntil: undefined, snoozedAt: undefined, snoozeHeld: undefined }))
        const said = box.message.content.replace(/\s+/g, ' ').trim()
        pushError(`Not sent, so not snoozed${said ? `: “${said.length > 40 ? `${said.slice(0, 40)}…` : said}”` : ''}. Retry it from your chats.`)
      }
      outboxPut(threadId, box)
      // Compact and send shows what he wrote, not the compaction that was to run first.
      const local = (m: ChatMessage) => (m.parts || []).every((p) => p.type === 'compaction' && p.id.startsWith('local-'))
      patchThread(threadId, (t) => ({
        ...t,
        ...(box.args.compactFirst ? { queue: (t.queue || []).filter((q) => !q.id.startsWith('local-')) } : {}),
        messages: t.messages
          .filter((m) => !(m.role === 'assistant' && m.status === 'streaming' && !m.content && local(m)))
          .map((m) => (m.id === box.message.id ? { ...box.message, unsent: true, sendError: reason } : m)),
      }))
      setRun(threadId, null)
      return
    }
    if (box) outboxDrop(threadId)
    if (!began) onRefused?.()
    // A `$snooze` new chat the bridge refused is not snoozed either: on the Snoozed shelf its
    // error, said only on the reply, would go unread until it woke.
    const heldSnooze = refusedSnooze(threadId, args, began)
    // The bridge refused before starting (busy, bad input): show it on the reply.
    patchAssistant(threadId, (m) => (m.status === 'streaming' && !m.content ? { ...m, status: 'error', error: err.message } : m))
    setRun(threadId, null)
    if (heldSnooze) pushError(`${heldSnooze}: ${err.message}`)
    // A refusal by the approval gate or another computer is said on the reply itself.
    else if (err.status !== 409 && !/^(APPROVAL_|HOST_)/.test(err.code || '')) pushError(err.message)
  }
  setRun(threadId, { handle, cancelPendingSend: undefined })
  handle.done.then(() => {
    if (state.runs[threadId]?.handle === handle) {
      // Detached without an `end` — the connection dropped mid-run. The run is
      // still going on the bridge, so attach again from where we were.
      const { seq, startedAt } = state.runs[threadId]
      setRun(threadId, null)
      if (seq > 0) watchRun(threadId, seq, startedAt)
    }
  })
}

export function stop(threadId: string) {
  const cancel = state.runs[threadId]?.cancelPendingSend
  if (cancel) return cancel()
  stopChat(threadId).catch(fail)
}

/**
 * Talk to a chat while it is answering. The steer shows up through the run's
 * own stream, so nothing is added here. False when the run had already finished
 * (or was a skill, which cannot take one): the caller keeps the text.
 */
export async function steer(threadId: string, text: string, attachments?: string[]): Promise<boolean> {
  if (!state.runs[threadId] || state.runs[threadId].starting || (!text.trim() && !attachments?.length)) return false
  try {
    await steerChat(threadId, text, attachments)
    wakeOnOwnerMessage(threadId)
    return true
  } catch (e: any) {
    if (!fail(e)) pushError(e?.status === 409 ? 'That reply had already finished. Your message is still in the box.' : `Couldn't send that: ${e.message}`)
    return false
  }
}

/**
 * Decide on a tool call waiting for approval (chat/approvals.ts). The new status
 * arrives through the run's own stream. False when the request had already ended.
 */
export async function respondToApproval(threadId: string, messageId: string, partId: string, decision: ApprovalDecision, feedback?: string): Promise<boolean> {
  try {
    await decideApproval(threadId, messageId, partId, decision, feedback)
    if (decision === 'decline' && feedback?.trim()) wakeOnOwnerMessage(threadId)
    return true
  } catch (e: any) {
    if (!fail(e)) pushError(e?.status === 409 ? (e.message || 'That request has ended.') : `Couldn't send that: ${e.message}`)
    return false
  }
}

/** Patch the thread's queue from the bridge's answer. */
function takeQueue(threadId: string, r: { queue: QueuedMessage[]; queueHeld: boolean }) {
  patchThread(threadId, (t) => ({ ...t, queue: r.queue, queueHeld: r.queueHeld }))
}

/**
 * Queue a message behind the running reply (T3 Code's follow-up). It keeps the
 * model the composer shows now. False when it could not be queued: the caller
 * keeps the text.
 */
export async function queueMessage(threadId: string, text: string, attachments: Attachment[] = [], host?: string | null): Promise<boolean> {
  const thread = state.threads.find((t) => t.id === threadId)
  if (!thread || state.runs[threadId]?.starting || (!text.trim() && !attachments.length)) return false
  const { provider, row, settings } = threadChoice(thread)
  const wire = wireModel(row?.driver || 'cursor', settings)
  // A computer picked for the chat goes with the message that waits (docs/agent-hosts.md).
  const moveHost = host !== undefined && (host || null) !== (thread.host || null)
  try {
    takeQueue(threadId, await changeQueue(threadId, { action: 'add', text, attachments: attachments.map((a) => a.id), provider, model: wire.model, effort: wire.effort, modelSettings: settings, ...(moveHost ? { host: host || 'server' } : {}) }))
    wakeOnOwnerMessage(threadId)
    // It ended as this was sent, so the bridge started it at once.
    if (!state.runs[threadId]) watchQueue(threadId)
    return true
  } catch (e: any) {
    if (!fail(e)) pushError(`Couldn't queue that: ${e.message}`)
    return false
  }
}

/** Edit, remove, reorder, steer with or resume a thread's queue. False when it did not happen. */
export async function updateQueue(threadId: string, change: Exclude<QueueAction, { action: 'add' }>): Promise<boolean> {
  if (state.runs[threadId]?.starting && (change.action === 'resume' || change.action === 'steer')) return false
  try {
    takeQueue(threadId, await changeQueue(threadId, change))
    if (change.action === 'steer') wakeOnOwnerMessage(threadId)
    if (change.action === 'resume' && !state.runs[threadId]) watchQueue(threadId)
    return true
  } catch (e: any) {
    if (fail(e)) return false
    pushError(e?.status === 404 ? 'That message is no longer queued.' : e.message)
    syncThreads()
    return false
  }
}

export function regenerate(threadId: string, override?: { provider?: string; modelSettings?: Partial<ModelSettings> }) {
  const thread = state.threads.find((t) => t.id === threadId)
  if (!isLoaded(thread) || state.runs[threadId]) return
  if (override) setThreadModel(threadId, override)
  const { provider, row, settings } = threadChoice({ ...thread, ...(override || {}) } as ChatThread)
  const wire = wireModel(row?.driver || 'cursor', settings)
  const lastUser = [...thread.messages].reverse().find((m) => m.role === 'user')
  patchThread(threadId, (t) => {
    const msgs = t.messages.slice()
    while (msgs.length && msgs[msgs.length - 1].role === 'assistant') msgs.pop()
    msgs.push({ id: `local-${newId()}`, role: 'assistant', content: '', parts: [], status: 'streaming', provider, createdAt: now() })
    return { ...t, messages: msgs }
  })
  startRun(threadId, {
    threadId, text: lastUser?.content || '', provider, model: wire.model, effort: wire.effort,
    regenerate: true,
  })
}

export function editAndResend(threadId: string, messageId: string, text: string) {
  const thread = state.threads.find((t) => t.id === threadId)
  if (!isLoaded(thread) || state.runs[threadId]) return
  const at = thread.messages.findIndex((m) => m.id === messageId)
  if (at < 0) return
  const original = thread.messages[at]
  const { provider, row, settings } = threadChoice(thread)
  const wire = wireModel(row?.driver || 'cursor', settings)
  patchThread(threadId, (t) => ({
    ...t,
    messages: [
      ...t.messages.slice(0, at),
      { ...original, id: `local-${newId()}`, content: text },
      { id: `local-${newId()}`, role: 'assistant', content: '', parts: [], status: 'streaming', provider, createdAt: now() },
    ],
  }))
  startRun(threadId, {
    threadId, text, attachments: (original.attachments || []).map((a) => a.id), provider,
    model: wire.model, effort: wire.effort, editMessageId: messageId,
  })
}

function endOfToday() {
  const d = new Date()
  d.setHours(23, 59, 59, 999)
  return d.getTime()
}

// --- presentation helpers -----------------------------------------------------

export function threadTitle(t: ChatThread | null | undefined): string {
  if (!t) return 'New chat'
  if (t.title) return t.title
  // A summary's preview, or a window that starts part-way, may not hold the first message.
  const first = plainRefs(t.firstUserText || (t.summary || t.history?.hasMore ? '' : t.messages.find((m) => m.role === 'user')?.content || '')).replace(/\s+/g, ' ').trim()
    || plainRefs(t.messages.find((m) => m.role === 'user')?.content || '').replace(/\s+/g, ' ').trim()
  if (first) return first.length > 48 ? `${first.slice(0, 48)}…` : first
  return t.kind === 'temporary' ? 'Ghost chat' : 'New chat'
}

/** Sidebar buckets, newest first, the way ChatGPT and T3 group history. */
export function groupThreads(threads: ChatThread[]): { label: string; threads: ChatThread[] }[] {
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const today = startOfDay(new Date())
  const day = 86_400_000
  const buckets: [string, (ts: number) => boolean][] = [
    ['Today', (ts) => ts >= today],
    ['Yesterday', (ts) => ts >= today - day],
    ['Previous 7 days', (ts) => ts >= today - 7 * day],
    ['Previous 30 days', (ts) => ts >= today - 30 * day],
  ]
  const pinned = threads.filter((t) => t.pinned)
  const groups: { label: string; threads: ChatThread[] }[] = pinned.length ? [{ label: 'Pinned', threads: pinned }] : []
  const rest = threads.filter((t) => !t.pinned)
  const used = new Set<string>()
  // Bucketed by where each chat stands (settle.ts placedAt), so a reply never moves one between days.
  const at = (t: ChatThread) => placedAt(t, Date.now())
  for (const [label, test] of buckets) {
    const list = rest.filter((t) => !used.has(t.id) && test(at(t)))
    list.forEach((t) => used.add(t.id))
    if (list.length) groups.push({ label, threads: list })
  }
  const byMonth = new Map<string, ChatThread[]>()
  for (const t of rest.filter((t) => !used.has(t.id))) {
    const d = new Date(at(t))
    const label = d.getFullYear() === new Date().getFullYear()
      ? d.toLocaleDateString([], { month: 'long' })
      : d.toLocaleDateString([], { month: 'long', year: 'numeric' })
    byMonth.set(label, [...(byMonth.get(label) || []), t])
  }
  for (const [label, list] of byMonth) groups.push({ label, threads: list })
  return groups
}
