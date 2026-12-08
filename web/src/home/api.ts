// The Home tab's calls (home/http.ts). Every route but status answers 404 while
// Home Assistant is not set up, so a surface asks getHomeStatus() first.
import { api, authHeaders, AuthError } from '../api'
import type {
  HomeAutomation, HomeAutomationConfig, HomeEvent, HomeServiceCall, HomeServiceResult, HomeSnapshot, HomeStatus,
} from './types'

export const getHomeStatus = () => api<HomeStatus>('/api/home/status')
export const getHomeSnapshot = () => api<HomeSnapshot>('/api/home/snapshot')
export const callHomeService = (call: HomeServiceCall) =>
  api<HomeServiceResult>('/api/home/call', { method: 'POST', body: JSON.stringify(call) })

const automationPath = (id: string) => `/api/home/automations/${encodeURIComponent(id)}`
export const listHomeAutomations = () => api<{ automations: HomeAutomation[] }>('/api/home/automations')
export const getHomeAutomation = (id: string) => api<{ id: string; config: HomeAutomationConfig }>(automationPath(id))
/** `id` null creates one (the bridge picks a `totem_` id). */
export const saveHomeAutomation = (id: string | null, config: HomeAutomationConfig) =>
  api<{ ok: boolean; id: string; created: boolean }>(automationPath(id ?? 'new'), { method: 'PUT', body: JSON.stringify({ config }) })
export const deleteHomeAutomation = (id: string) => api<{ ok: boolean; id: string }>(automationPath(id), { method: 'DELETE' })
export const runHomeAutomation = (id: string, action: 'trigger' | 'enable' | 'disable') =>
  api<{ ok: boolean; id: string; entityId: string; enabled: boolean | null }>(`${automationPath(id)}/${action}`, { method: 'POST' })

/**
 * Follow /api/home/events: `onEvent` gets the snapshot first, then entity and
 * health changes. Read with fetch rather than EventSource so a browser signed in
 * with the bridge secret (a header, not a cookie) can listen too. Reconnects after
 * a drop with backoff until `stop()`; `onError` hears each failure, a clean end included.
 */
export function followHomeEvents(onEvent: (event: HomeEvent) => void, { onError }: { onError?: (e: unknown) => void } = {}) {
  let stopped = false
  let controller: AbortController | null = null
  let delay = 1000

  const dispatch = (block: string) => {
    let type = 'message'
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) type = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    if (!data.length || !['snapshot', 'entity', 'health', 'alarm', 'alarms'].includes(type)) return
    try { onEvent({ type, data: JSON.parse(data.join('\n')) } as HomeEvent) } catch { /* a malformed event is skipped */ }
  }

  const run = async () => {
    while (!stopped) {
      controller = new AbortController()
      try {
        const response = await fetch('/api/home/events', { headers: authHeaders({ accept: 'text/event-stream' }), signal: controller.signal })
        if (response.status === 401) throw new AuthError()
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
        delay = 1000
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let cut
          while ((cut = buffer.indexOf('\n\n')) >= 0) {
            dispatch(buffer.slice(0, cut))
            buffer = buffer.slice(cut + 2)
          }
        }
        // The bridge ended the stream (a restart, a proxy's idle cut): a drop like any other.
        if (!stopped) onError?.(new Error('Live updates ended'))
      } catch (e) {
        if (stopped) return
        onError?.(e)
        if (e instanceof AuthError) return
      }
      if (stopped) return
      await new Promise((resolve) => setTimeout(resolve, delay))
      delay = Math.min(30_000, delay * 2)
    }
  }
  void run()
  return { stop: () => { stopped = true; controller?.abort() } }
}
