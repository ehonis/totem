import React from 'react'
import { api, runJobNow, getJobs, updateJob } from '../api'
import { pushError, pushToast } from '../toast'
import { Hi } from '../icons'
import { iconFor } from '../studio'
import { THREAD_ICONS } from '../chat/threadIcons.gen'
import { TI } from '../chat/ui'
import { IconLoader2, IconPlayerPlay } from '../chat/icons'
import { syncThreads, setActive } from '../chat/store'
import { relativeTime } from './schedule'
import { lastRunTrouble, runToast } from './outcome'

// What the Totems list (components/TotemsView.tsx) and a totem's chat need to
// describe a totem.

export interface Rec { provider: string; model: string; effort: string; label: string; account: string; driver: string; cost: number; why: string }
export type WatchSource = { kind: 'git'; repo: string; ref: string } | { kind: 'url'; url: string; contains?: string }
/** What a totem watches (jobs/triggers.ts). One check covers every source. */
export interface Watch { type: 'watch'; everyMinutes: number; sources: WatchSource[] }
/** A watch in the current shape; drafts saved before a watch could list several hold a single `source`. */
export function asWatch(w: any): Watch | null {
  if (!w) return null
  return { type: 'watch', everyMinutes: w.everyMinutes, sources: Array.isArray(w.sources) ? w.sources : w.source ? [w.source] : [] }
}
/** The key the bridge keeps a source's baseline under (`sourceKey` in jobs/triggers.ts). */
export const sourceKey = (s: WatchSource) => (s.kind === 'git' ? `git ${s.repo} ${s.ref}` : `url ${s.url}${s.contains ? ` ${s.contains}` : ''}`)
export interface Draft {
  name: string; summary?: string; icon: string; taskType: string; instructions: string; schedule: any; trigger: Watch | null; browser: boolean
  /** 'full' lets its runs use any command and write anywhere, with nobody approving; null keeps the standard limits. */
  access?: 'full' | null
  notify: string; recommendations: Rec[]; questions: string[]; reply?: string
}
/** Which model runs it. `provider: 'default'` is the default account's default model. */
export interface Choice { provider: string; model: string; effort: string }
/** One turn of the builder conversation; the bridge writes these (totems/drafts.ts). */
export interface Msg { role: 'owner' | 'builder'; text: string; questions?: string[]; error?: boolean; at: number }
/** A totem he started building and has not created yet. */
export interface DraftRecord {
  id: string; description: string; draft: Draft | null; choice: Choice | null; messages: Msg[]
  pending: { text: string; startedAt: number } | null; updatedAt: number
}

export const TYPE_LABEL: Record<string, string> = {
  watcher: 'Watcher', researcher: 'Researcher', analyst: 'Analyst', writer: 'Writer', organiser: 'Organiser', coach: 'Coach', coder: 'Coder', other: 'Agent',
}

export function TotemIcon({ name, size = 20 }: { name?: string; size?: number }) {
  const tabler = name ? THREAD_ICONS[name] : null
  if (tabler) return <TI icon={tabler} size={size} />
  return <Hi icon={iconFor(name || '', 'sparkles')} size={size} />
}

/** Shipped with Totem: a runner, a skill, or a seeded job (jobs/store.ts `kind`). */
export const isBuiltIn = (job: any) => !!(job.runner || job.skillId || job.kind === 'seeded')

export const kindOf = (job: any) => (job.runner || (job.kind === 'seeded' && !job.skillId) ? 'Built-in' : job.skillId ? 'Skill' : TYPE_LABEL[job.taskType] || 'Agent')

/** Switch a totem on or off. A built-in that goes off moves to the folded shelf, so it says where. */
export async function setTotemEnabled(job: any, enabled: boolean): Promise<any | null> {
  try {
    const r: any = await updateJob(job.id, { enabled })
    if (isBuiltIn(job)) pushToast(enabled ? `${job.name} is on.` : `Paused ${job.name}. It’s under More built in, at the bottom of the Totems page.`, 'info')
    return r.job
  } catch (e: any) { pushError(e.message); return null }
}

export type TotemTone = 'live' | 'bad' | 'idle' | 'good'

/** What a totem is doing, as a dot colour and a few words: its page's header. */
export function totemState(job: any, live = false): { tone: TotemTone; text: string } {
  if (live || job.lastRun?.status === 'running') return { tone: 'live', text: 'Running now' }
  if (!job.enabled) return { tone: 'idle', text: 'Paused' }
  if (job.watch?.error) return { tone: 'bad', text: `Can’t check: ${job.watch.error}` }
  const trouble = lastRunTrouble(job.lastRun)
  if (trouble) return { tone: 'bad', text: trouble }
  if (job.trigger) return { tone: 'good', text: job.watch?.checkedAt ? `Watching · checked ${relativeTime(job.watch.checkedAt)}` : 'Watching · first check within a minute' }
  return { tone: 'good', text: [job.nextRunAt && `Next ${relativeTime(job.nextRunAt)}`, job.scheduleLabel].filter(Boolean).join(' · ') || 'Not scheduled' }
}

/** The same for a row in the list, shorter, with a dot only for trouble, pauses and runs. */
export function totemBrief(job: any, live = false): { tone?: TotemTone; text: string } {
  const state = totemState(job, live)
  if (state.tone === 'bad' && job.watch?.error) return { tone: 'bad', text: 'Can’t check what it watches' }
  if (state.tone === 'bad') return { tone: 'bad', text: [state.text, job.trigger ? 'Watching' : job.scheduleLabel].filter(Boolean).join(' · ') }
  if (state.tone !== 'good') return state
  if (job.trigger) return { text: job.watch?.changedAt ? `Watching · changed ${relativeTime(job.watch.changedAt)}` : 'Watching' }
  return { text: job.scheduleLabel || state.text }
}

export async function openTotemChat(job: any, onOpenChat: () => void) {
  try {
    const { threadId } = await api<{ threadId: string }>(`/api/totems/${encodeURIComponent(job.id)}/thread`, { method: 'POST' })
    await syncThreads()
    setActive(threadId)
    onOpenChat()
  } catch (e: any) { pushError(`Couldn't open the chat: ${e.message}`) }
}

/** Run a totem now and say how it went. Resolves to the refreshed job, if any. */
export async function runTotemNow(job: any): Promise<any | null> {
  try {
    const r: any = await runJobNow(job.id)
    const said = runToast(job.name, r.run)
    pushToast(said.text, said.kind)
    return (r.jobs || []).find((j: any) => j.id === job.id) || null
  } catch (e: any) { pushError(e.message); return null }
}

// Runs this window started and is still waiting on, kept outside any component so
// the button still shows the run after the owner leaves the chat and comes back.
const runningHere = new Set<string>()
const runSubs = new Set<() => void>()
const bumpRuns = () => runSubs.forEach((f) => f())

/** Start a run of this totem now; its report lands in its chat, which is refreshed. */
export async function startTotemRun(job: any): Promise<any | null> {
  if (runningHere.has(job.id)) return null
  runningHere.add(job.id)
  bumpRuns()
  try {
    const fresh = await runTotemNow(job)
    await syncThreads()
    refreshTotemDirectory(true)
    return fresh
  } finally {
    runningHere.delete(job.id)
    bumpRuns()
  }
}

/** Whether this totem is running, kept current, and a way to start it (the play button, or its row in the chat header's "…"). */
export function useTotemRun(job: any, onDone?: (fresh: any) => void): { running: boolean; run: () => void } {
  const [, bump] = React.useState(0)
  React.useEffect(() => {
    const f = () => bump((n) => n + 1)
    runSubs.add(f)
    return () => { runSubs.delete(f) }
  }, [])
  const running = !!job && (runningHere.has(job.id) || job.lastRun?.status === 'running')
  return { running, run: () => { if (job && !running) void startTotemRun(job).then((fresh) => { if (fresh) onDone?.(fresh) }) } }
}

/** The play button in a totem's chat: run it now instead of waiting for its schedule or watch. */
export function TotemRunButton({ job, ...rest }: { job: any } & React.HTMLAttributes<HTMLButtonElement>) {
  const { running, run } = useTotemRun(job)
  if (!job) return null
  return (
    <button
      {...rest}
      type="button" className="vc-icon-btn" aria-disabled={running} onClick={run}
      aria-label={running ? `${job.name} is running` : `Run ${job.name} now`}
      title={running ? 'Running now. Its report will appear here.' : 'Run now, without waiting for its schedule'}
    >
      {running ? <TI icon={IconLoader2} size={19} className="vc-spin" /> : <TI icon={IconPlayerPlay} size={19} />}
    </button>
  )
}

// Totem names and icons by id, for chat surfaces that only hold an id (a group
// chat's members, a totem asked mid-reply). One shared fetch, refreshed after a minute.
let directory: Map<string, any> = new Map()
let loadedAt = 0
let loading: Promise<void> | null = null
const dirSubs = new Set<() => void>()
export function refreshTotemDirectory(force = false) {
  if (loading || (!force && Date.now() - loadedAt < 60_000)) return loading
  loading = getJobs().then((p: any) => {
    directory = new Map((p.jobs || []).map((j: any) => [j.id, j]))
    loadedAt = Date.now()
    dirSubs.forEach((f) => f())
  }).catch(() => {}).finally(() => { loading = null })
  return loading
}
export function useTotemDirectory(): Map<string, any> {
  const [, bump] = React.useState(0)
  React.useEffect(() => {
    const f = () => bump((n) => n + 1)
    dirSubs.add(f)
    refreshTotemDirectory()
    return () => { dirSubs.delete(f) }
  }, [])
  return directory
}
