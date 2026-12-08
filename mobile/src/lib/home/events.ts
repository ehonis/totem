// Following /api/home/events: the SSE reader behind followHomeEvents (api.ts), with
// the request, the clock and the sign-in error handed in, so it imports nothing from
// React Native and events.test.ts drives it in node.
import type { HomeEvent } from './types'

const EVENT_TYPES = ['snapshot', 'entity', 'health', 'alarm', 'alarms']

/** One server-sent event block as a HomeEvent, or null for a comment, another type or bad JSON. */
export function parseHomeEvent(block: string): HomeEvent | null {
  let type = 'message'
  const data: string[] = []
  for (const line of block.replace(/\r/g, '').split('\n')) {
    if (line.startsWith('event:')) type = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
  }
  if (!data.length || !EVENT_TYPES.includes(type)) return null
  try { return { type, data: JSON.parse(data.join('\n')) } as HomeEvent } catch { return null }
}

// The bridge writes a ping comment every 15 s (home/http.mjs). A stream silent for
// longer than this is dead: iOS froze its socket in the background and it never errors.
export const HOME_STREAM_SILENT_MS = 45_000
export const FIRST_RETRY_MS = 1_000
export const MAX_RETRY_MS = 30_000

type Clock = {
  sleep?: (ms: number) => Promise<void>
  every?: (fn: () => void, ms: number) => unknown
  clear?: (handle: unknown) => void
  now?: () => number
}

export type FollowOptions = Clock & {
  onError?: (e: unknown) => void
  /** The error a 401 answers with; a thrown one that `isFinal` says ends the stream for good. */
  unauthorized: () => Error
  isFinal?: (e: unknown) => boolean
}

/**
 * Follow the events `open` answers: `onEvent` gets the snapshot first, then entity
 * and health changes. Reconnects after a drop with backoff (1 s doubling to 30 s,
 * back to 1 s once a stream opens) until `stop()`; `onError` hears each failure,
 * a clean end and a silent socket included. A 401 ends it.
 */
export function followEvents(
  open: (signal: AbortSignal) => Promise<Response>,
  onEvent: (event: HomeEvent) => void,
  options: FollowOptions,
) {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const every = options.every ?? ((fn: () => void, ms: number) => setInterval(fn, ms))
  const clear = options.clear ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>))
  const now = options.now ?? Date.now
  const isFinal = options.isFinal ?? (() => false)
  let stopped = false
  let controller: AbortController | null = null
  let delay = FIRST_RETRY_MS
  let heard = now()
  let silent = false
  const watchdog = every(() => {
    if (controller && now() - heard > HOME_STREAM_SILENT_MS) { silent = true; controller.abort() }
  }, 10_000)

  const done = (async () => {
    while (!stopped) {
      controller = new AbortController()
      heard = now()
      silent = false
      try {
        const response = await open(controller.signal)
        heard = now()
        if (response.status === 401) throw options.unauthorized()
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
        delay = FIRST_RETRY_MS
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { value, done: ended } = await reader.read()
          if (ended) break
          heard = now()
          buffer += decoder.decode(value, { stream: true })
          let cut
          while ((cut = buffer.indexOf('\n\n')) >= 0) {
            const event = parseHomeEvent(buffer.slice(0, cut))
            buffer = buffer.slice(cut + 2)
            if (event && !stopped) onEvent(event)
          }
        }
        // The bridge ended the stream (a restart, a proxy's idle cut): a drop like any other.
        if (!stopped) options.onError?.(new Error('Live updates ended'))
      } catch (e) {
        if (stopped) break
        options.onError?.(silent ? new Error('Live updates went quiet') : e)
        if (isFinal(e)) break
      }
      controller = null
      if (stopped) break
      await sleep(delay)
      delay = Math.min(MAX_RETRY_MS, delay * 2)
    }
    clear(watchdog)
  })()
  return {
    stop: () => { stopped = true; clear(watchdog); controller?.abort() },
    /** Settles once the loop has ended (after stop() or a 401). */
    done,
  }
}
