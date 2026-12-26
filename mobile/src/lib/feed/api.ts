// The Feed's calls (feed/http.ts), the web's web/src/feed/api.ts at the same path.
// None is cached: the routes answer no-store and carry no ETag.
import { api } from '../api'
import type { CardState, DeckState, FeedCard, FeedProfile, FeedPrompt, FeedSettings, FeedState, GameAnswer, KeptFacts, ReaderDoc, SignalKind, TasteSettings } from './types'

// The web dispatches a window event after Settings → Feed saves; the app has no window.
const savedListeners = new Set<() => void>()
export function onFeedSettingsSaved(fn: () => void) { savedListeners.add(fn); return () => { savedListeners.delete(fn) } }
export function feedSettingsSaved() { for (const fn of savedListeners) fn() }

export const getFeed = () => api<FeedState>('/api/feed')
/** The day's first edition: free, built once per day, the same answer every time after. */
export const openEdition = () => api<FeedState>('/api/feed/edition/open', { method: 'POST' })
/** Spends one refresh; refused with NO_REFRESHES_LEFT at 0. */
export const refreshFeed = () => api<FeedState>('/api/feed/refresh', { method: 'POST' })
/** Spends one refresh on a web search for `text`; `save` keeps it as a chip. */
export const askFeed = (text: string, save = false) =>
  api<FeedState>('/api/feed/prompt', { method: 'POST', body: JSON.stringify({ text, save }) })
export const sendSignal = (cardId: string, kind: SignalKind, value?: number) =>
  api<CardState>(`/api/feed/cards/${encodeURIComponent(cardId)}/signal`, { method: 'POST', body: JSON.stringify({ kind, value }) })
export const sendSignals = (signals: { cardId: string; kind: SignalKind; value?: number }[]) =>
  api<{ recorded: number }>('/api/feed/signals', { method: 'POST', body: JSON.stringify({ signals }) })
export const getReader = (cardId: string) => api<ReaderDoc>(`/api/feed/cards/${encodeURIComponent(cardId)}/reader`)

/** A game's answer. The first one counts, on whichever device; the card comes back with its result. */
export const answerCard = (cardId: string, answer: GameAnswer) =>
  api<{ card: FeedCard; deck: DeckState }>(`/api/feed/cards/${encodeURIComponent(cardId)}/answer`, { method: 'POST', body: JSON.stringify(answer) })
/** The card he stopped at, so the next device opens there. */
export const savePlace = (cardId: string) => api<{ place: string }>('/api/feed/place', { method: 'PUT', body: JSON.stringify({ cardId }) })
export const getKept = (q = '') => api<KeptFacts>(`/api/feed/kept${q ? `?q=${encodeURIComponent(q)}` : ''}`)

export const getFeedSettings = () => api<FeedSettings>('/api/feed/settings')
export const saveFeedSettings = (patch: Partial<Pick<FeedSettings, 'enabled' | 'refreshesPerDay' | 'mix'>>) =>
  api<FeedSettings>('/api/feed/settings', { method: 'PUT', body: JSON.stringify(patch) })
export const getFeedProfile = () => api<FeedProfile>('/api/feed/profile')
export const saveFeedProfile = (text: string) => api<FeedProfile>('/api/feed/profile', { method: 'PUT', body: JSON.stringify({ text }) })
export const getFeedPrompts = () => api<{ prompts: FeedPrompt[] }>('/api/feed/prompts')
export const addFeedPrompt = (text: string) => api<{ prompts: FeedPrompt[] }>('/api/feed/prompts', { method: 'POST', body: JSON.stringify({ text }) })
export const removeFeedPrompt = (id: string) => api<{ prompts: FeedPrompt[] }>(`/api/feed/prompts/${encodeURIComponent(id)}`, { method: 'DELETE' })

/** What the owner said on a taste card; answers the card's id, type and new data. */
export const rateTaste = (cardId: string, kind: 'verdict' | 'pick' | 'note' | 'region', value: unknown) =>
  api<Pick<FeedCard, 'id' | 'type' | 'data'>>(`/api/feed/cards/${encodeURIComponent(cardId)}/taste`, { method: 'POST', body: JSON.stringify({ kind, value }) })
export const getTasteSettings = () => api<TasteSettings>('/api/feed/taste/settings')
export const saveTasteSettings = (enabled: boolean) => api<TasteSettings>('/api/feed/taste/settings', { method: 'PUT', body: JSON.stringify({ enabled }) })
