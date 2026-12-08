// The alarm editor's calls (home/alarms/http.mjs), the web's web/src/home/alarms/api.ts
// with the same names. Test backup is an approval route: api() sends this phone's
// approval code with it (lib/approvalRoutes.ts), and the bridge refuses it without.
import { api } from '../../../lib/api'
import type { AlarmSpec, AlarmsPayload, AlarmView, AlarmWriteResult, MusicSearch } from '../../../lib/home/alarms/types'

const one = (id: string) => `/api/home/alarms/${encodeURIComponent(id)}`

export const listAlarms = () => api<AlarmsPayload>('/api/home/alarms')
export const getAlarm = (id: string) => api<{ alarm: AlarmView }>(one(id))
/** A new alarm (no id: the bridge makes one) or an edit of `id`. */
export const saveAlarm = (id: string | null, spec: Partial<AlarmSpec>) => id
  ? api<AlarmWriteResult>(one(id), { method: 'PUT', body: JSON.stringify(spec) })
  : api<AlarmWriteResult>('/api/home/alarms', { method: 'POST', body: JSON.stringify(spec) })
export const deleteAlarm = (id: string) => api<{ ok: boolean; id: string; synced: boolean }>(one(id), { method: 'DELETE' })
export const snoozeAlarm = (id: string) => api<{ ok: boolean; sentToHa: boolean; stoppedBackup: boolean }>(`${one(id)}/snooze`, { method: 'POST' })
export const dismissAlarm = (id: string) => api<{ ok: boolean; sentToHa: boolean; stoppedBackup: boolean }>(`${one(id)}/dismiss`, { method: 'POST' })
export const skipNextAlarm = (id: string, skip: boolean) =>
  api<AlarmWriteResult>(`${one(id)}/skip-next`, { method: 'POST', body: JSON.stringify({ skip }) })
/** Music Assistant playlists by name (a fixed read on the bridge; 404 without Music Assistant). */
export const searchPlaylists = (q: string) => api<MusicSearch>(`/api/home/music/search?q=${encodeURIComponent(q)}`)
export const testBackupRing = () => api<{ ok: boolean; seconds?: number }>('/api/home/alarms/test-backup', { method: 'POST' })
