// What the Runs card (RunsCard.tsx) works out from a run, kept apart from the
// component so it can be tested. docs/dev-tab.md → Runs.
import type { DevRun, DevRunThread } from '../api'
import type { Tone } from './Status'

/** A run that has not posted for a day has stopped; its next post brings it back. */
export const STALE_MS = 24 * 60 * 60_000

const at = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0)

/** When the run last posted. A body may repeat an old updatedAt, so the arrival counts too. */
export const lastPost = (run: Pick<DevRun, 'updatedAt' | 'receivedAt'>) => Math.max(at(run.updatedAt), at(run.receivedAt))

export const isStale = (run: Pick<DevRun, 'updatedAt' | 'receivedAt'>, now = Date.now()) => now - lastPost(run) > STALE_MS

/** Still going: not finished, not archived, posting. */
export const isLive = (run: DevRun, now = Date.now()) => !run.archived && !isStale(run, now)

// Incidents are free text. Only a line that opens with "Resolved" and then breaks off ("Resolved:",
// "Resolved #5") says so itself; a sentence that goes on ("Resolved partly", "Resolved, but")
// or another word ("contained") stays unresolved until the owner marks it.
const SAYS_RESOLVED = /^[^\p{L}\p{N}]*resolved(?=\s*(?:$|[:.;#\])*]|[-–—]\s))/iu

/** A run's incidents, each with whether it is resolved and whether the owner said so. */
export function incidentsOf(run: Pick<DevRun, 'incidents' | 'resolvedIncidents'>) {
  const marked = new Set(run.resolvedIncidents || [])
  const all = [...new Set(run.incidents)].map((text) => ({ text, marked: marked.has(text), resolved: marked.has(text) || SAYS_RESOLVED.test(text) }))
  return { open: all.filter((i) => !i.resolved), resolved: all.filter((i) => i.resolved) }
}

/**
 * What the card shows and what folds into History. `shown` is every live run, plus any other
 * run with an unresolved incident, which never folds: live runs waiting on the owner
 * first, then live ones with an incident, the other live ones, and last the stopped ones.
 * `resolved` is the resolved incidents of shown runs; a folded run keeps its own.
 */
export function splitRuns(runs: DevRun[], now = Date.now()) {
  const rank = (r: DevRun) => (!isLive(r, now) ? 3 : r.waitingOnEthan.length ? 0 : incidentsOf(r).open.length ? 1 : 2)
  const endedAt = (r: DevRun) => (r.archived ? at(r.finishedAt || r.archivedAt) : 0) || lastPost(r)
  const shown = runs.filter((r) => isLive(r, now) || incidentsOf(r).open.length)
    .sort((a, b) => rank(a) - rank(b) || lastPost(b) - lastPost(a))
  const history = runs.filter((r) => !shown.includes(r)).sort((a, b) => endedAt(b) - endedAt(a))
  const resolved = shown.flatMap((run) => incidentsOf(run).resolved.map((i) => ({ run, ...i })))
  return { shown, live: shown.filter((r) => isLive(r, now)), history, resolved }
}

const STAGE_LABEL: Record<DevRunThread['stage'], string> = {
  building: 'Building', pr: 'PR open', review: 'Review', fixing: 'Fixing', ready: 'Ready', merged: 'Merged', blocked: 'Blocked',
}

export const stageLabel = (t: Pick<DevRunThread, 'stage' | 'round'>) =>
  t.stage === 'review' && t.round ? `Review ${t.round}` : STAGE_LABEL[t.stage] || t.stage

/** Blocked waits on someone, so it is amber: red is kept for what is broken. */
export function stageTone(stage: DevRunThread['stage']): Tone {
  if (stage === 'blocked') return 'pending'
  if (stage === 'ready' || stage === 'merged') return 'success'
  return 'neutral'
}

/** Failing CI is red only while it matters: on a thread still open in a run still going. */
export const ciTone = (ci: DevRunThread['ci'], current = true): Tone =>
  ci === 'passing' ? 'success' : ci === 'failing' ? (current ? 'failure' : 'neutral') : ci === 'pending' && current ? 'pending' : 'neutral'

export const CI_LABEL: Record<DevRunThread['ci'], string> = { passing: 'Passing', failing: 'Failing', pending: 'Running', none: 'None' }

/** "#12", "12" and "owner/repo#12" all read as "#12". */
export const issueLabel = (issue: string | null) => {
  if (!issue) return null
  const m = /#?(\d+)$/.exec(issue)
  return m ? `#${m[1]}` : issue
}

/** "3 of 5 merged, 1 blocked": a run's threads at a glance. */
export function threadSummary(threads: DevRunThread[]) {
  if (!threads.length) return 'No threads yet'
  const merged = threads.filter((t) => t.stage === 'merged').length
  const blocked = threads.filter((t) => t.stage === 'blocked').length
  return `${merged} of ${threads.length} merged${blocked ? `, ${blocked} blocked` : ''}`
}

/** A run's threads still in progress, blocked and ready ones first, and the merged ones. */
export function splitThreads(threads: DevRunThread[]) {
  const rank = (t: DevRunThread) => (t.stage === 'blocked' ? 0 : t.stage === 'ready' ? 1 : 2)
  return {
    open: threads.filter((t) => t.stage !== 'merged').sort((a, b) => rank(a) - rank(b)),
    merged: threads.filter((t) => t.stage === 'merged'),
  }
}
