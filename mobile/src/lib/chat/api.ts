// Chat's bridge calls. Streaming endpoints are read as Server-Sent Events over
// fetch (EventSource cannot send the bearer header).
import { authHeaders, AuthError, api, getJSON, peekJSON } from '../api'
import { bridgeFetch, bridgeUrl } from '../connection'
import { approvalHeaders } from '../approvalCode'
import { PROJECTS_GET, PROJECTS_PATH } from './projectList'
import type { AgentInfo, ApprovalDecision, ArchivedProject, Attachment, ChatCapabilities, ChatMode, ModelSettings, Project, QueuedMessage, StreamEvent } from './types'

export interface SendArgs {
  threadId: string
  text: string
  attachments?: string[]
  provider?: string | null
  model?: string | null
  effort?: string | null
  kind?: 'regular' | 'temporary'
  /** A new chat started inside a project. */
  projectId?: string
  /** A new project chat that leaves the project's context out. */
  projectContextOff?: boolean
  /** A new chat started from a task, linked to it from the first turn. */
  taskId?: string
  modelSettings?: any
  mode?: ChatMode
  /** The owner asked for the browser on this message (off unless asked). */
  browser?: boolean
  voice?: boolean
  regenerate?: boolean
  editMessageId?: string
  /** Compact the idle chat first; the message waits at the front of its queue (chat/context.mjs). */
  compactFirst?: boolean
  /** A new chat pinned from the start (`$pin`). */
  pinned?: boolean
  /** A new chat snoozed until then from the start (`$snooze`); its reply doesn't wake it. */
  snoozeUntil?: number
}

export interface StreamHandle {
  /** Stop listening. The run keeps going on the bridge; use stopChat to end it. */
  detach: () => void
  done: Promise<void>
  /** It was dropped for going silent (STREAM_SILENT_MS), not detached on purpose. */
  stalled: boolean
}

async function readSse(r: Response, onEvent: (e: StreamEvent) => void, onChunk: () => void) {
  const reader = r.body!.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    onChunk()
    buf += decoder.decode(value, { stream: true })
    const chunks = buf.split('\n\n')
    buf = chunks.pop() || ''
    for (const chunk of chunks) {
      const line = chunk.split('\n').find((l) => l.startsWith('data:'))
      if (!line) continue
      try { onEvent(JSON.parse(line.slice(5).trim())) } catch { /* a bad line is not a dead stream */ }
    }
  }
}

// The bridge writes a comment line every 20 s (chatSse in bridge.mjs), so a stream
// silent for longer than this is dead: iOS froze its socket in the background and
// it never errors. It is dropped, and the store attaches again from its last seq.
export const STREAM_SILENT_MS = 50_000

function stream(url: string, init: RequestInit, onEvent: (e: StreamEvent) => void, onError: (e: Error) => void): StreamHandle {
  const controller = new AbortController()
  let heard = Date.now()
  const handle: StreamHandle = { detach: () => controller.abort(), done: Promise.resolve(), stalled: false }
  const watchdog = setInterval(() => {
    if (Date.now() - heard > STREAM_SILENT_MS) { handle.stalled = true; controller.abort() }
  }, 10_000)
  handle.done = (async () => {
    try {
      const r = await bridgeFetch(url, { ...init, signal: controller.signal })
      heard = Date.now()
      if (r.status === 401) throw new AuthError()
      if (!r.ok || !r.body) {
        const body = await r.json().catch(() => ({}))
        // The approval gate answers { error: { code, message } }; a chat refusal { error, code }.
        const error = body?.error
        const message = typeof error === 'object' && error ? error.message : error
        const code = typeof error === 'object' && error ? error.code : body?.code
        throw Object.assign(new Error(message || `HTTP ${r.status}`), { status: r.status, code: code || '' })
      }
      await readSse(r, onEvent, () => { heard = Date.now() })
    } catch (e: any) {
      if (e?.name !== 'AbortError') onError(e)
    } finally {
      clearInterval(watchdog)
    }
  })()
  return handle
}

// Runs are read with `agents=brief`: a sub-agent's step comes as its row's facts, never
// the step, and a re-attach skips the steps a later event makes old (thousands in a reply
// that used a few, every one a store update).
export function sendChat(args: SendArgs, onEvent: (e: StreamEvent) => void, onError: (e: Error) => void): StreamHandle {
  return stream('/api/chat', {
    method: 'POST',
    // A turn on another computer takes the approval code (approvalCode.ts).
    headers: authHeaders({ 'content-type': 'application/json', ...approvalHeaders('/api/chat') }),
    body: JSON.stringify({ ...args, agents: 'brief' }),
  }, onEvent, onError)
}

/** Re-attach to a run already going on the bridge (after a reload, or from another device). */
export function attachRun(threadId: string, since: number, onEvent: (e: StreamEvent) => void, onError: (e: Error) => void): StreamHandle {
  return stream(`/api/chat/runs/${encodeURIComponent(threadId)}/stream?since=${since}&agents=brief`, { headers: authHeaders() }, onEvent, onError)
}

/** One sub-agent's whole log: what it was asked, every step, what it handed back. `live` while the reply runs. */
export const getAgentLog = (threadId: string, toolId: string) =>
  api<{ messageId: string; toolId: string; live: boolean; agent: AgentInfo }>(`/api/threads/${encodeURIComponent(threadId)}/agents/${encodeURIComponent(toolId)}`)

export const answerSecret = (threadId: string, messageId: string, partId: string, values?: Record<string, string>) =>
  api<{ ok: boolean }>('/api/chat/secrets', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ threadId, messageId, partId, action: values ? 'provide' : 'decline', values }),
  })

export const stopChat = (threadId: string) =>
  api('/api/chat/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId }) })

/** Send a message to a chat that is still answering: it steers that run. `attachments`: upload ids. */
export const steerChat = (threadId: string, text: string, attachments?: string[]) =>
  api<{ ok: boolean; steer: { id: string; via: 'live' | 'restart' } }>('/api/chat/steer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId, text, ...(attachments?.length ? { attachments } : {}) }) })

/** The owner's decision on a tool call waiting for approval (chat/approvals.mjs). */
export const decideApproval = (threadId: string, messageId: string, partId: string, decision: ApprovalDecision, feedback?: string) =>
  api<{ status: string; live: boolean }>('/api/chat/approvals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId, messageId, partId, decision, ...(feedback ? { feedback } : {}) }) })

export type QueueAction =
  | { action: 'add'; text: string; attachments: string[]; provider?: string; model?: string; effort?: string; modelSettings?: Partial<ModelSettings> }
  | { action: 'edit'; id: string; text: string; attachments: string[] }
  | { action: 'remove' | 'steer'; id: string }
  | { action: 'move'; id: string; beforeId: string | null }
  | { action: 'resume' }

/** Change a chat's queue (chat/queue.mjs): answers with the queue as it now stands. */
export const changeQueue = (threadId: string, change: QueueAction) =>
  api<{ queue: QueuedMessage[]; queueHeld: boolean }>('/api/chat/queue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threadId, ...change }) })

export const getRuns = () => api<{ runs: { threadId: string; status: string; mode: string; startedAt: number }[] }>('/api/chat/runs')

export const getCapabilities = () => api<ChatCapabilities>('/api/chat/capabilities')
export const probeCapabilities = () => api<ChatCapabilities>('/api/chat/capabilities/probe', { method: 'POST' })

/** Upload with progress, so a 20 MB PDF on a phone shows it is moving. */
export function uploadFile(file: Blob, name: string, { kind, onProgress }: { kind?: 'text'; onProgress?: (f: number) => void } = {}): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const q = new URLSearchParams({ name, mime: file.type || 'application/octet-stream' })
    if (kind) q.set('kind', kind)
    xhr.open('POST', bridgeUrl(`/api/chat/uploads?${q}`))
    // The real type travels in `mime`; the body is always opaque bytes, which is one
    // of the few non-JSON types the server's cross-site guard accepts.
    const headers = authHeaders({ 'content-type': 'application/octet-stream' })
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v as string)
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total) }
    xhr.onload = () => {
      let body: any = {}
      try { body = JSON.parse(xhr.responseText) } catch {}
      if (xhr.status === 401) return reject(new AuthError())
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body)
      reject(new Error(body?.error || `Upload failed (${xhr.status})`))
    }
    xhr.onerror = () => reject(new Error('Upload failed — check the connection'))
    xhr.send(file)
  })
}

export const deleteUpload = (id: string) => api(`/api/chat/uploads/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {})
/** Keep the uploads this phone's saved drafts hold past the bridge's orphan sweep; answers which are gone. */
export const holdUploads = (ids: string[]) => api<{ held: string[]; missing: string[] }>('/api/chat/uploads/hold', json('POST', { ids }))

export async function transcribe(audio: Blob): Promise<string> {
  const r = await bridgeFetch('/api/chat/transcribe', {
    method: 'POST',
    headers: authHeaders({ 'content-type': audio.type || 'audio/webm' }),
    body: audio,
  })
  if (r.status === 401) throw new AuthError()
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(body?.error || `Transcription failed (${r.status})`)
  return (body.text || '').trim()
}

export const uploadUrl = (id: string, att?: { url?: string }) => bridgeUrl(att?.url || `/api/chat/uploads/${id}`)

// --- projects -------------------------------------------------------------------
const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })

export const listProjects = () => getJSON<{ projects: Project[] }>(PROJECTS_PATH, PROJECTS_GET)
export const peekProjects = () => peekJSON<{ projects: Project[] }>(PROJECTS_PATH)
export const getProject = (id: string) => api<{ project: Project }>(`/api/chat/projects/${encodeURIComponent(id)}`)
export const createProjectApi = (body: Partial<Project>) => api<{ project: Project }>('/api/chat/projects', json('POST', body))
export const patchProjectApi = (id: string, body: Record<string, unknown>) => api<{ project: Project }>(`/api/chat/projects/${encodeURIComponent(id)}`, json('PATCH', body))
export const archiveProjectApi = (id: string) => api<{ project: Project }>(`/api/chat/projects/${encodeURIComponent(id)}/archive`, json('POST'))
export const restoreProjectApi = (id: string) => api<{ project: Project }>(`/api/chat/projects/${encodeURIComponent(id)}/restore`, json('POST'))
export const listArchivedProjects = () => api<{ projects: ArchivedProject[] }>('/api/chat/projects/archived')
export const putProjectMemory = (id: string, memory: string) => api<{ memory: string }>(`/api/chat/projects/${encodeURIComponent(id)}/memory`, json('PUT', { memory }))
export const addProjectFilesApi = (id: string, uploadIds: string[]) => api<{ project: Project }>(`/api/chat/projects/${encodeURIComponent(id)}/files`, json('POST', { uploadIds }))
export const moveProjectMemoryApi = (id: string, entries: string[]) => api<{ moved: number; project: Project }>(`/api/chat/projects/${encodeURIComponent(id)}/memory/move`, json('POST', { entries }))
export const moveProjectFilesApi = (id: string, ids: string[]) => api<{ moved: number; project: Project }>(`/api/chat/projects/${encodeURIComponent(id)}/files/move`, json('POST', { ids }))
export const removeProjectFilesApi = (id: string, ids: string[]) => api<{ removed: number; project: Project }>(`/api/chat/projects/${encodeURIComponent(id)}/files`, json('DELETE', { ids }))
