// Which computers there are, and where each chat runs (docs/agent-hosts.md).
//
// The list is polled while a page that shows it is open (the composer, Settings),
// every 20 seconds and on focus (unless read in the last 15), so a computer going
// to sleep shows within a beat.
// Where a chat runs is the bridge's (`thread.host`); a pick made here is held
// until the next send carries it there, as a model pick is. A new chat starts
// where this device last started one, if that computer is still paired.

import { useEffect, useSyncExternalStore } from 'react'
import { WAKE_FRESH } from '../wake'
import { fetchHosts, HOST_DRIVERS, type Host, type HostDriver, type HostsList } from './api'
import type { Access, ChatThread } from '../chat/types'

interface HostsState {
  loaded: boolean
  serverName: string
  /** Where runners should connect, when the owner set it; else the page's own address. */
  connectUrl: string
  hosts: Host[]
  /** Where a chat (by thread id) or a new chat (by draft key) will run, picked here and not yet sent. */
  picks: Record<string, string | null>
  error: string
}

let state: HostsState = { loaded: false, serverName: '', connectUrl: '', hosts: [], picks: {}, error: '' }
const subs = new Set<() => void>()
const set = (patch: Partial<HostsState>) => { state = { ...state, ...patch }; subs.forEach((fn) => fn()) }
const subscribe = (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn) } }

export const getHostsState = () => state
export function useHosts<T>(select: (s: HostsState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state), () => select(state))
}

let inflight: Promise<void> | null = null
// When the list was last read: focus or the page showing within WAKE_FRESH of it reads nothing.
let loadedAt = 0
export function loadHosts(): Promise<void> {
  if (inflight) return inflight
  inflight = fetchHosts()
    .then((r: HostsList) => { loadedAt = Date.now(); set({ loaded: true, hosts: r.hosts || [], serverName: r.server?.name || '', connectUrl: r.connectUrl || '', error: '' }) })
    .catch((e: any) => set({ loaded: true, error: String(e?.message || e) }))
    .finally(() => { inflight = null })
  return inflight
}

/** Keep the list fresh while the caller is on screen. */
export function useHostsPolling(on = true) {
  useEffect(() => {
    if (!on) return undefined
    void loadHosts()
    const tick = () => { if (document.visibilityState === 'visible') void loadHosts() }
    const wake = () => { if (Date.now() - loadedAt >= WAKE_FRESH) tick() }
    const timer = window.setInterval(tick, 20_000)
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake) }
  }, [on])
}

export const hostById = (id: string | null | undefined) => (id ? state.hosts.find((h) => h.id === id) || null : null)

const NEW_CHAT_KEY = 'totem.chat.newChatHost'
function rememberedNewChatHost(): string | null {
  try { return localStorage.getItem(NEW_CHAT_KEY) || null } catch { return null }
}

/**
 * Where this chat runs: a pick waiting to be sent, else the chat's own, else (a
 * new chat) where this device last started one. Null is Totem's server. A
 * remembered computer that is no longer paired counts as the server.
 */
export function chatHostId(s: HostsState, thread: ChatThread | null, key: string): string | null {
  if (key in s.picks) return s.picks[key]
  if (thread) return thread.host || null
  const remembered = rememberedNewChatHost()
  return remembered && (!s.loaded || s.hosts.some((h) => h.id === remembered)) ? remembered : null
}

/** Pick where the next send of this chat (or new chat) runs. */
export function pickHost(key: string, hostId: string | null, { newChat = false } = {}) {
  set({ picks: { ...state.picks, [key]: hostId } })
  if (newChat) {
    try { if (hostId) localStorage.setItem(NEW_CHAT_KEY, hostId); else localStorage.removeItem(NEW_CHAT_KEY) } catch { /* private window */ }
  }
}

/** The pick has been sent (or the chat settled there): the bridge's thread says it now. */
export function clearHostPick(key: string) {
  if (!(key in state.picks)) return
  const picks = { ...state.picks }
  delete picks[key]
  set({ picks })
}

// --- What a computer can run ---------------------------------------------------

export const ACCESS_RANK: Access[] = ['supervised', 'edits', 'auto', 'full']
export const accessAllowed = (host: Host | null, access: Access) => !host || ACCESS_RANK.indexOf(access) <= ACCESS_RANK.indexOf(host.maxAccess)

/** The drivers that can start a chat there now: installed and not signed out. */
export function hostDrivers(host: Host): HostDriver[] {
  return HOST_DRIVERS.filter((d) => host.clis[d] && host.clis[d].state !== 'missing' && host.clis[d].state !== 'logged-out')
}

export const DRIVER_NAMES: Record<HostDriver, string> = { claude: 'Claude', codex: 'Codex' }

export const platformName = (p: Host['platform']) => ((({ darwin: 'Mac', win32: 'Windows', linux: 'Linux' }) as Record<string, string>)[p] || 'Computer')

/** "2 min ago", "3 h ago", "Mon". */
export function ago(ms: number, now = Date.now()): string {
  if (!ms) return 'never'
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

/**
 * One line saying how a computer is, for the menu and Settings: what it runs,
 * or the one thing that keeps it from running a chat.
 */
export function hostStatus(host: Host, now = Date.now()): { tone: 'ok' | 'warn' | 'off'; text: string } {
  if (!host.online) return { tone: 'off', text: host.lastSeenAt ? `Offline · seen ${ago(host.lastSeenAt, now)}` : 'Not connected yet' }
  const ready = hostDrivers(host).map((d) => DRIVER_NAMES[d])
  if (!ready.length) {
    const out = HOST_DRIVERS.filter((d) => host.clis[d]?.state === 'logged-out').map((d) => DRIVER_NAMES[d])
    return { tone: 'warn', text: out.length ? `${out.join(' and ')} not signed in` : 'No Claude Code or Codex installed' }
  }
  const busy = host.running ? ` · ${host.running} running` : ''
  return { tone: 'ok', text: `${ready.join(', ')}${busy}` }
}
