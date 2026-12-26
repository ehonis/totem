// The Activity pane's small pieces (web LogsView.tsx): durations, the log entry the detail
// sheet is opened on, and a chain the sheet asks the pane for. What a row says and which rows
// fold is the web's own file (lib/components/settings/activityLog.ts).
import type { LogEntry } from '../../../lib/components/settings/activityLog'

export function agoText(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/** Minutes until a grant expires; negative once it has. */
export const minutesLeft = (iso: string) => Math.round((new Date(iso).getTime() - Date.now()) / 60000)

export function elapsed(ms: number): string {
  if (!ms || ms < 1000) return `${ms || 0} ms`
  const s = Math.floor(ms / 1000)
  if (s < 60) return `${s}s`
  return `${Math.floor(s / 60)}m ${s % 60}s`
}

export function prettyDetail(detail?: string): string | null {
  if (!detail) return null
  try { return JSON.stringify(JSON.parse(detail), null, 2) } catch { return detail }
}

// A route param carries only strings, so the entry a row opens waits here for
// the sheet (the pane already holds it; refetching one entry has no endpoint).
const opened = new Map<string, LogEntry & { timezone?: string; owner?: string }>()
export function holdEntry(entry: LogEntry, timezone?: string, owner?: string) {
  opened.clear()
  opened.set(entry.id, { ...entry, timezone, owner })
}
export const heldEntry = (id: string) => opened.get(id) || null

// "Show everything in this chain", asked in the sheet and answered by the pane under it.
let onChain: ((id: string) => void) | null = null
export function listenForChain(fn: (id: string) => void) {
  onChain = fn
  return () => { if (onChain === fn) onChain = null }
}
export const askForChain = (id: string) => onChain?.(id)
