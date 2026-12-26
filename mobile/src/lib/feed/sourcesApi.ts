// Settings → Feed › Sources (feed/sources/http.ts). Its own file so the Feed's
// core calls (api.ts) stay as they are.
import { api } from '../api'
import type { FeedSourcesConfig, FeedSourcesView } from './types'

type Patch = { [K in keyof FeedSourcesConfig]?: FeedSourcesConfig[K] extends object ? Partial<FeedSourcesConfig[K]> : FeedSourcesConfig[K] } & { newsToFeed?: boolean }

export const getFeedSources = () => api<FeedSourcesView>('/api/feed/sources')
export const saveFeedSources = (patch: Patch) => api<FeedSourcesView>('/api/feed/sources', { method: 'PUT', body: JSON.stringify(patch) })
/** The Google sign-in for the read-only YouTube scope: the page to open, and where Google sends the browser back. */
export interface YoutubeAuthStart { ok: boolean; authUrl: string; label: string; returns?: boolean; redirectHost: string | null; redirectPort: string | null }
export const startYoutubeAuth = (label: string) => api<YoutubeAuthStart>('/api/feed/sources/youtube/auth', { method: 'POST', body: JSON.stringify({ label }) })
export const removeYoutube = (label: string) => api<unknown>('/api/feed/sources/youtube/remove', { method: 'POST', body: JSON.stringify({ label }) })
export const signOutX = () => api<FeedSourcesView>('/api/feed/sources/x/sign-out', { method: 'POST' })
