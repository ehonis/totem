// One stream of "these chats changed" from the bridge (GET /api/apple/events,
// fed by the chat.db watcher), shared by the list and the open thread. Read
// with fetch() so it carries the Bearer like every other call. While it is
// down the views fall back on their slow poll; `connected()` says which.
//
// A phone stops a page it puts away, stream included, and says nothing. So
// coming back to the page reads everything again at once, and a stream that has
// missed its pings (the bridge sends one every 15 s) is opened again.

import { authHeaders } from '../api'

/** The chats that changed, or null: some may have, unseen (back on the page, or reconnected). */
type Listener = (chats: number[] | null) => void
type StateListener = (connected: boolean) => void

const listeners = new Set<Listener>()
const stateListeners = new Set<StateListener>()
let abort: AbortController | null = null
let retry: ReturnType<typeof setTimeout> | null = null
let attempts = 0
let up = false
let heardAt = 0
let hiddenAt = 0
let missed = false
let watchdog: ReturnType<typeof setInterval> | null = null
const SILENT_MS = 35_000

const tell = (chats: number[] | null) => { for (const fn of [...listeners]) fn(chats) }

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
    if (evt?.type === 'hello') {
      attempts = 0
      setUp(true)
      // The first hello has nothing to make up for: the views have just read.
      if (missed) { missed = false; tell(null) }
    }
    if (evt?.type === 'changed' && Array.isArray(evt.chats)) tell(evt.chats.map(Number))
  } catch {}
}

async function connect() {
  const mine = new AbortController()
  abort = mine
  retry = null
  heardAt = Date.now()
  try {
    const res = await fetch('/api/apple/events', { headers: authHeaders({ accept: 'text/event-stream' }), signal: mine.signal })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      heardAt = Date.now()
      buf += decoder.decode(value, { stream: true })
      const chunks = buf.split('\n\n')
      buf = chunks.pop() || ''
      for (const c of chunks) apply(c)
    }
  } catch {}
  if (abort !== mine) return // replaced, or nobody listens any more
  missed = true
  setUp(false)
  if (!listeners.size) return
  attempts += 1
  retry = setTimeout(connect, Math.min(15_000, 500 * 2 ** Math.min(attempts, 5)))
}

function reconnect() {
  if (retry) clearTimeout(retry)
  retry = null
  const old = abort
  abort = null
  old?.abort()
  missed = true
  attempts = 0
  setUp(false)
  void connect()
}

// Timers stop while a page is put away, so a silence is judged on coming back too.
const check = () => { if (abort && !retry && Date.now() - heardAt > SILENT_MS) reconnect() }

function onVisible() {
  if (document.visibilityState !== 'visible') { hiddenAt = Date.now(); return }
  // Whatever the stream says, what is on screen may be old: read it now. A stream
  // put away for more than one ping, or waiting to retry, is opened afresh.
  tell(null)
  if (retry || (hiddenAt && Date.now() - hiddenAt > 15_000)) reconnect()
  else check()
}

/** fn(chatIds) whenever Messages changes those chats. Returns an unsubscribe. */
export function onMessagesChanged(fn: Listener): () => void {
  listeners.add(fn)
  if (listeners.size === 1) {
    attempts = 0
    missed = false
    hiddenAt = 0
    void connect()
    watchdog = setInterval(check, 10_000)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', reconnect)
  }
  return () => {
    listeners.delete(fn)
    if (!listeners.size) {
      const old = abort
      abort = null
      old?.abort()
      if (watchdog) clearInterval(watchdog)
      watchdog = null
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', reconnect)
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
