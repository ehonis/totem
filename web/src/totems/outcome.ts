// How a totem's run went, for the owner to read at a glance. The bridge decides it once,
// when the run ends (jobs/store.ts): a run that finished but says it could not do its job,
// or did only part of it, carries `problem: true` beside its unchanged status. Nothing here
// reads the run's text, so a run recorded before that field looks as it always did.
//
// Copied byte for byte to mobile/src/lib/totems/outcome.ts (outcome.shared.test.ts).

export type RunOutcome = 'failed' | 'problem' | 'done' | 'quiet' | 'running'
export interface RunRecord { status?: string; problem?: boolean; error?: string | null }

/** `failed`: the run stopped with an error. `problem`: it finished, but did not do its job, or only partly. */
export function runOutcome(run: RunRecord | null | undefined): RunOutcome | null {
  if (!run?.status) return null
  if (run.status === 'running') return 'running'
  if (run.status === 'error') return 'failed'
  if (run.problem === true) return 'problem'
  return run.status === 'skipped' ? 'quiet' : 'done'
}

/** The words for a last run the owner should look at, or null when there is nothing to say. */
export function lastRunTrouble(run: RunRecord | null | undefined): string | null {
  const o = runOutcome(run)
  return o === 'failed' ? 'Last run failed' : o === 'problem' ? 'Last run hit a problem' : null
}

/** What to tell the owner when a run they started by hand comes back. */
export function runToast(name: string, run: RunRecord | null | undefined): { text: string; kind: 'error' | 'info' } {
  const o = runOutcome(run)
  if (o === 'failed') return { text: `${name} failed: ${run?.error || 'no error text'}`, kind: 'error' }
  // A quiet run is not posted to its chat, so what it said is only in its runs.
  if (o === 'problem') return { text: `${name} ran, but hit a problem. ${run?.status === 'skipped' ? 'See its runs.' : 'Its report is in its chat.'}`, kind: 'error' }
  return { text: o === 'quiet' ? `${name} checked: nothing new` : `${name} ran. Its report is in its chat.`, kind: 'info' }
}
