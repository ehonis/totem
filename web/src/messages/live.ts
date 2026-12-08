// One stream of "these chats changed" from the bridge (GET /api/apple/events,
// fed by the chat.db watcher), shared by the list and the open thread. Read
// with fetch() so it carries the Bearer like every other call. While it is
// down the views fall back on their slow poll; `connected()` says which.

import { authHeaders } from '../api'

type Listener = (chats: number[]) => void
type StateListener = (connected: boolean) => void

const listeners = new Set<Listener>()
const stateListeners = new Set<StateListener>()
let abort: AbortController | null = null
let retry: ReturnType<typeof setTimeout> | null = null
let attempts = 0
let up = false

function setUp(v: boolean) {
  if (up === v) return
  up = v
  for (const fn of stateListeners) fn(v)
}

function apply(chunk: string) {
  const data = chunk.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('')
  if (!data) return
  try {
    const evt = JSON.parse(data)
    if (evt?.type === 'hello') { attempts = 0; setUp(true) }
    if (evt?.type === 'changed' && Array.isArray(evt.chats)) for (const fn of listeners) fn(evt.chats.map(Number))
  } catch {}
}

async function connect() {
  abort = new AbortController()
  try {
    const res = await fetch('/api/apple/events', { headers: authHeaders({ accept: 'text/event-stream' }), signal: abort.signal })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const chunks = buf.split('\n\n')
      buf = chunks.pop() || ''
      for (const c of chunks) apply(c)
    }
  } catch (e: any) {
    if (e?.name === 'AbortError') return
  }
  setUp(false)
  if (!listeners.size) return
  attempts += 1
  retry = setTimeout(connect, Math.min(15_000, 500 * 2 ** Math.min(attempts, 5)))
}

/** fn(chatIds) whenever Messages changes those chats. Returns an unsubscribe. */
export function onMessagesChanged(fn: Listener): () => void {
  listeners.add(fn)
  if (listeners.size === 1) { attempts = 0; void connect() }
  return () => {
    listeners.delete(fn)
    if (!listeners.size) {
      abort?.abort()
      abort = null
      if (retry) clearTimeout(retry)
      retry = null
      setUp(false)
    }
  }
}

export function onLiveState(fn: StateListener): () => void {
  stateListeners.add(fn)
  fn(up)
  return () => { stateListeners.delete(fn) }
}

export const liveConnected = () => up
