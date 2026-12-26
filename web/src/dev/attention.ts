// What on the Dev tab needs the owner, worked out from the bridge's answer
// (docs/dev-tab.md → What it shows). Pure, so the order can be tested.
import type { DevHealth, DevPull, DevRepo } from '../api'
import type { Tone } from './Status'

export interface Failure { key: string; where: string; what: string; url: string | null; at: string | null }

/** Everything broken right now: failed CI on a default branch, a health check that is down, a runner offline. */
export function failures(repos: DevRepo[] = [], health: DevHealth[] = []): Failure[] {
  const ci = repos.flatMap((r) => r.ci.filter((run) => run.state === 'failure').map((run) => ({
    key: `ci:${r.repo}:${run.workflow}`, where: r.repo, what: `${run.workflow} failed on ${r.defaultBranch || 'main'}`, url: run.url, at: run.createdAt,
  })))
  const down = health.filter((h) => !h.ok).map((h) => ({
    key: `health:${h.name}`, where: h.name, what: h.error || `Answered HTTP ${h.status}`, url: null, at: null,
  }))
  const offline = repos.flatMap((r) => r.runners.filter((x) => x.status !== 'online').map((x) => ({
    key: `runner:${r.repo}:${x.name}`, where: r.repo, what: `Runner ${x.name} is offline`, url: null, at: null,
  })))
  return [...ci, ...down, ...offline]
}

/** Open PRs of every repo in one list: failing checks, then a failed review, the rest, drafts last. */
export function openPulls(repos: DevRepo[] = []) {
  const rank = (p: DevPull) => (p.draft ? 3 : p.checks === 'failing' ? 0 : p.claude === 'failure' ? 1 : 2)
  return repos.flatMap((r) => r.prs.map((pr) => ({ repo: r, pr }))).sort((a, b) => rank(a.pr) - rank(b.pr))
}

export const CHECKS: Record<DevPull['checks'], { tone: Tone; label: string }> = {
  passing: { tone: 'success', label: 'Passing' },
  failing: { tone: 'failure', label: 'Failing' },
  pending: { tone: 'pending', label: 'Running' },
  none: { tone: 'neutral', label: 'None' },
}

export const REVIEW: Record<DevPull['claude'], { tone: Tone; label: string }> = {
  success: { tone: 'success', label: 'Passed' },
  failure: { tone: 'failure', label: 'Failed' },
  running: { tone: 'pending', label: 'Running' },
  queued: { tone: 'pending', label: 'Queued' },
  none: { tone: 'neutral', label: 'None' },
}

export const RUN_STATE: Record<string, { tone: Tone; label: string }> = {
  success: { tone: 'success', label: 'Passed' },
  failure: { tone: 'failure', label: 'Failed' },
  pending: { tone: 'pending', label: 'Running' },
  cancelled: { tone: 'neutral', label: 'Cancelled' },
  neutral: { tone: 'neutral', label: 'Skipped' },
}

/** A repo's CI in a word, worst first. */
export function ciSummary(r: DevRepo): { tone: Tone; label: string } {
  const count = (state: string) => r.ci.filter((run) => run.state === state).length
  if (r.error) return { tone: 'neutral', label: 'Not read' }
  if (count('failure')) return { tone: 'failure', label: `${count('failure')} failing` }
  if (count('pending')) return { tone: 'pending', label: 'Running' }
  if (count('success')) return { tone: 'success', label: 'Passing' }
  return { tone: 'neutral', label: r.ci.length ? 'Skipped' : 'No runs' }
}

export function runnerSummary(r: DevRepo): string {
  if (!r.runners.length) return r.error || r.runnersError ? 'Not read' : 'None'
  const off = r.runners.filter((x) => x.status !== 'online').length
  const busy = r.runners.filter((x) => x.status === 'online' && x.busy).length
  const idle = r.runners.length - off - busy
  return [idle && `${idle} idle`, busy && `${busy} busy`, off && `${off} offline`].filter(Boolean).join(', ')
}
