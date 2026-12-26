// Weekly Wrapped's calls (feed/wrapped/http.ts), the web's web/src/feed/wrapped/api.ts.
// Asking never spends a refresh.
import { api } from '../../api'
import type { WrapAnswer, WrapAsk, WrapState } from './model'

export const getWrapped = () => api<WrapState>('/api/feed/wrapped')
export const askWrap = (part: WrapAsk) => api<WrapAnswer>('/api/feed/wrapped', { method: 'POST', body: JSON.stringify({ part }) })
/** Accept makes its task or note, once; both are approval routes. */
const decide = (id: string, verb: 'apply' | 'decline') =>
  api<{ applied: boolean }>(`/api/feed/wrapped/suggestions/${encodeURIComponent(id)}/${verb}`, { method: 'POST' })
export const acceptSuggestion = (id: string) => decide(id, 'apply')
export const declineSuggestion = (id: string) => decide(id, 'decline')
