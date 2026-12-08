// The owner's other computers that can run a chat's AI (docs/agent-hosts.md),
// ported from web/src/hosts/api.ts and the status line in web/src/hosts/store.ts.
// The phone pairs none itself (it runs no agents); it shows them, makes a pairing
// code for one, and removes them.

import { api } from './api'

export type Access = 'supervised' | 'edits' | 'auto' | 'full'
export type CliState = 'ready' | 'logged-out' | 'missing' | 'error' | 'unknown'
export type HostDriver = 'claude' | 'codex'
export const HOST_DRIVERS: HostDriver[] = ['claude', 'codex']

export interface HostCli { state: CliState; detail: string; version: string }
export interface Host {
  id: string
  name: string
  platform: 'darwin' | 'linux' | 'win32' | 'unknown'
  online: boolean
  connectedAt: number
  lastSeenAt: number
  createdAt: number
  running: number
  maxAccess: Access
  runnerVersion: string
  hostname: string
  clis: Record<HostDriver, HostCli>
}
export interface HostsList { server: { name: string }; hosts: Host[]; pairCodeTtlMs: number }

const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

export const fetchHosts = () => api<HostsList>('/api/hosts')
/** Needs the approval code (the app sends it from the keychain on this route). */
export const createPairing = () => api<{ code: string; expiresAt: number }>('/api/hosts/pairings', json('POST', {}))
export const removeHost = (id: string) => api<{ ok: true }>(`/api/hosts/${encodeURIComponent(id)}`, json('DELETE'))

const DRIVER_NAMES: Record<HostDriver, string> = { claude: 'Claude', codex: 'Codex' }
export const ACCESS_NAMES: Record<Access, string> = { supervised: 'Supervised', edits: 'Auto-accept edits', auto: 'Auto', full: 'Full access' }
export const platformName = (p: Host['platform']) => ((({ darwin: 'Mac', win32: 'Windows', linux: 'Linux' }) as Record<string, string>)[p] || 'Computer')

export function ago(ms: number, now = Date.now()): string {
  if (!ms) return 'never'
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

export function hostDrivers(host: Host): HostDriver[] {
  return HOST_DRIVERS.filter((d) => host.clis[d] && host.clis[d].state !== 'missing' && host.clis[d].state !== 'logged-out')
}

/** One line: what it runs, or the one thing that keeps it from running a chat. */
export function hostStatus(host: Host, now = Date.now()): { tone: 'ok' | 'warn' | 'off'; text: string } {
  if (!host.online) return { tone: 'off', text: host.lastSeenAt ? `Offline · seen ${ago(host.lastSeenAt, now)}` : 'Not connected yet' }
  const ready = hostDrivers(host).map((d) => DRIVER_NAMES[d])
  if (!ready.length) {
    const out = HOST_DRIVERS.filter((d) => host.clis[d]?.state === 'logged-out').map((d) => DRIVER_NAMES[d])
    return { tone: 'warn', text: out.length ? `${out.join(' and ')} not signed in` : 'No Claude Code or Codex installed' }
  }
  return { tone: 'ok', text: `${ready.join(', ')}${host.running ? ` · ${host.running} running` : ''}` }
}
