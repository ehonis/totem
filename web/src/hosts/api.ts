// The owner's other computers that can run a chat's AI (docs/agent-hosts.md).

import { api } from '../api'
import type { Access } from '../chat/types'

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
  /** Agents running there now. */
  running: number
  /** The most access that computer lets a chat have (its runner's setting). */
  maxAccess: Access
  runnerVersion: string
  hostname: string
  clis: Record<HostDriver, HostCli>
}

export interface HostsList {
  server: { name: string }
  hosts: Host[]
  pairCodeTtlMs: number
  /** The address runners should use, when the owner set one (HOSTS_CONNECT_URL). */
  connectUrl?: string
}

const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

export const fetchHosts = () => api<HostsList>('/api/hosts')
/** A one-time code (10 minutes) that pairs another computer. Needs the approval code. */
export const createPairing = () => api<{ code: string; expiresAt: number }>('/api/hosts/pairings', json('POST', {}))
export const renameHost = (id: string, name: string) => api<{ host: Host }>(`/api/hosts/${encodeURIComponent(id)}`, json('PATCH', { name }))
export const removeHost = (id: string) => api<{ ok: true }>(`/api/hosts/${encodeURIComponent(id)}`, json('DELETE'))
export const refreshHost = (id: string) => api<{ host: Host }>(`/api/hosts/${encodeURIComponent(id)}/refresh`, json('POST', {}))
