// The app's Home Assistant calls (the bridge's home/http.mjs), the web's
// web/src/home/api.ts with the same names. Every route but status answers 404
// while Home Assistant is not set up, so status comes first.
import { api, authHeaders, AuthError } from '../api'
import { bridgeFetch } from '../connection'
import type {
  HomeAutomation, HomeAutomationConfig, HomeEvent, HomeServiceCall, HomeServiceResult, HomeSnapshot, HomeStatus,
} from './types'
import { followEvents } from './events'

export { parseHomeEvent, HOME_STREAM_SILENT_MS } from './events'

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
/** An approval route: the phone sends its approval code with it (approvalCode.ts). */
export const deleteHomeAutomation = (id: string) => api<{ ok: boolean; id: string }>(automationPath(id), { method: 'DELETE' })
export const runHomeAutomation = (id: string, action: 'trigger' | 'enable' | 'disable') =>
  api<{ ok: boolean; id: string; entityId: string; enabled: boolean | null }>(`${automationPath(id)}/${action}`, { method: 'POST' })

/**
 * Follow /api/home/events (the reader is events.ts): `onEvent` gets the snapshot
 * first, then entity and health changes. Read through fetch (EventSource cannot send
 * the bearer); reconnects with backoff, drops a silent socket, and ends on a 401.
 */
export function followHomeEvents(onEvent: (event: HomeEvent) => void, { onError }: { onError?: (e: unknown) => void } = {}) {
  return followEvents(
    (signal) => bridgeFetch('/api/home/events', { headers: authHeaders({ accept: 'text/event-stream' }), signal }),
    onEvent,
    { onError, unauthorized: () => new AuthError(), isFinal: (e) => e instanceof AuthError },
  )
}
