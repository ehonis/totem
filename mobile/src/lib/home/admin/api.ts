// The app's Home admin calls (the bridge's home/admin-http.mjs), the web's
// web/src/home/admin/api.ts with the same names. Every write is an approval route:
// api() sends this phone's approval code with it (lib/approvalRoutes.ts).
import { api } from '../../api'
import type {
  AdminRegistry, FlowAnswer, Integrations, PipelineChange, SystemStatus, TtsVoice, VoiceSettings, ZigbeeState,
} from './types'

const A = '/api/home/admin'
const post = <T>(path: string, body: unknown = {}) => api<T>(`${A}${path}`, { method: 'POST', body: JSON.stringify(body) })
const seg = encodeURIComponent

export const getAdminRegistry = () => api<AdminRegistry>(`${A}/registry`)
export const getZigbee = () => api<ZigbeeState>(`${A}/zigbee`)
/** `duration` 0 closes the window. */
export const permitZigbee = (duration: number) => post<{ ok: boolean; until: string | null; secondsLeft: number; joined: string[] }>('/zigbee/permit', { duration })
export const getIntegrations = () => api<Integrations>(`${A}/integrations`)
export const startFlow = (handler: string) => post<FlowAnswer>('/flows', { handler })
export const getFlow = (flowId: string) => api<FlowAnswer>(`${A}/flows/${seg(flowId)}`)
export const stepFlow = (flowId: string, input: Record<string, unknown>) => post<FlowAnswer>(`/flows/${seg(flowId)}`, { input })
export const abortFlow = (flowId: string) => post<{ ok: boolean }>(`/flows/${seg(flowId)}/abort`)
export const createArea = (name: string) => post<{ ok: boolean; area: { id: string; name: string } }>('/areas', { name })
export const renameArea = (id: string, name: string) => post<{ ok: boolean }>(`/areas/${seg(id)}`, { name })
export const deleteArea = (id: string) => post<{ ok: boolean }>(`/areas/${seg(id)}/delete`)
/** `name` '' puts HA's own name back; `areaId` null takes it out of every area (an entity then follows its device). */
export const updateDevice = (id: string, change: { name?: string; areaId?: string | null }) => post<{ ok: boolean } & AdminRegistry>(`/devices/${seg(id)}`, change)
export const updateEntity = (id: string, change: { name?: string; areaId?: string | null }) => post<{ ok: boolean } & AdminRegistry>(`/entities/${seg(id)}`, change)
export const getVoice = () => api<VoiceSettings>(`${A}/voice`)
export const getVoices = (engine: string, language: string) => api<{ voices: TtsVoice[] }>(`${A}/voice/voices?engine=${seg(engine)}&language=${seg(language)}`)
export const updatePipeline = (id: string, change: PipelineChange) => post<{ ok: boolean } & VoiceSettings>(`/voice/${seg(id)}`, change)
export const getSystem = () => api<SystemStatus>(`${A}/system`)
export const backupNow = () => post<{ ok: boolean; job: string | null; automatic: boolean }>('/backup')
