import { describe, expect, it } from 'vitest'
import { lastRunTrouble, runOutcome, runToast } from './outcome'

describe('runOutcome', () => {
  it('reads what the bridge decided, whatever the run said', () => {
    expect(runOutcome({ status: 'error', problem: true })).toBe('failed')
    expect(runOutcome({ status: 'ok', problem: true })).toBe('problem')
    expect(runOutcome({ status: 'skipped', problem: true })).toBe('problem')
    expect(runOutcome({ status: 'ok' })).toBe('done')
    expect(runOutcome({ status: 'skipped' })).toBe('quiet')
    expect(runOutcome({ status: 'running', problem: true })).toBe('running')
    expect(runOutcome(null)).toBeNull()
  })
  it('a run recorded before the bridge judged runs is never red from its text', () => {
    const old = { status: 'ok', preview: 'FAILED RUN: no access.' }
    expect(runOutcome(old)).toBe('done')
    expect(lastRunTrouble(old)).toBeNull()
  })
  it('only trouble gets words', () => {
    expect(lastRunTrouble({ status: 'error' })).toBe('Last run failed')
    expect(lastRunTrouble({ status: 'ok', problem: true })).toBe('Last run hit a problem')
    expect(lastRunTrouble({ status: 'skipped' })).toBeNull()
  })
  it('a run started by hand says so too, and points where its words are', () => {
    expect(runToast('Trail', { status: 'ok', problem: true })).toEqual({ text: 'Trail ran, but hit a problem. Its report is in its chat.', kind: 'error' })
    // A quiet run is not posted to its chat.
    expect(runToast('Trail', { status: 'skipped', problem: true })).toEqual({ text: 'Trail ran, but hit a problem. See its runs.', kind: 'error' })
    expect(runToast('Trail', { status: 'error', error: 'Timed out.' })).toEqual({ text: 'Trail failed: Timed out.', kind: 'error' })
    expect(runToast('Trail', { status: 'skipped' }).kind).toBe('info')
  })
})
