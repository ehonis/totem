import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DevRun, DevRunThread } from '../api'
import { ciTone, incidentsOf, isStale, issueLabel, splitRuns, stageLabel, stageTone, threadSummary, STALE_MS } from './runs'

const getDevRuns = vi.fn()
const setDevRunArchived = vi.fn()
const setDevIncidentsResolved = vi.fn()
vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  getDevRuns: (...a: unknown[]) => getDevRuns(...a),
  setDevRunArchived: (...a: unknown[]) => setDevRunArchived(...a),
  setDevIncidentsResolved: (...a: unknown[]) => setDevIncidentsResolved(...a),
}))
const { default: RunsCard } = await import('./RunsCard')

const thread = (extra: Partial<DevRunThread> = {}): DevRunThread => ({
  issue: '#12', title: 'Kanban board', stage: 'review', round: 2, lastReportAt: null,
  pr: { number: 41, url: 'https://github.com/acme/app/pull/41' }, ci: 'passing', codeScore: 9, uxScore: 8, skippedSeats: [], ...extra,
})

const run = (slug: string, extra: Partial<DevRun> = {}): DevRun => ({
  slug, run: slug, title: `${slug} ORCH`, repo: 'acme/app', orchThreadId: 't1', environmentId: 'e1',
  orchUrl: 'https://t3.example/e1/t1', updatedAt: new Date().toISOString(), receivedAt: new Date().toISOString(),
  waitingOnEthan: [], incidents: [], threads: [thread()], handoffUrl: null, finishedAt: null, archived: false, archivedAt: null, ...extra,
})

const NOW = Date.parse('2026-11-10T12:00:00Z')
const hoursAgo = (h: number, now = NOW) => new Date(now - h * 3600_000).toISOString()
const posted = (h: number, now = NOW) => ({ updatedAt: hoursAgo(h, now), receivedAt: hoursAgo(h, now) })
const slugs = (list: DevRun[]) => list.map((r) => r.slug)

describe('what shows and what folds', () => {
  it('folds finished and stale runs, and puts runs waiting on the owner first', () => {
    const { shown, live, history } = splitRuns([
      run('quiet', posted(2)),
      run('stale', posted(25)),
      run('fresh', posted(0)),
      run('waits', { ...posted(3), waitingOnEthan: ['Merge PR #41'] }),
      run('broke', { ...posted(4), incidents: ['Deleted a worktree'] }),
      run('done', { ...posted(1), archived: true, finishedAt: hoursAgo(1), archivedAt: hoursAgo(1) }),
    ], NOW)
    expect(slugs(shown)).toEqual(['waits', 'broke', 'fresh', 'quiet'])
    expect(live).toHaveLength(4)
    expect(slugs(history)).toEqual(['done', 'stale'])
  })

  it('goes stale after a day without a post, and a new post brings the run back', () => {
    const old = { updatedAt: hoursAgo(80), receivedAt: hoursAgo(25) }
    expect(isStale({ updatedAt: hoursAgo(80), receivedAt: new Date(NOW - STALE_MS + 1000).toISOString() }, NOW)).toBe(false)
    expect(slugs(splitRuns([run('a', old)], NOW).history)).toEqual(['a'])
    // The post counts when it arrives, even if the body repeats an old updatedAt.
    expect(slugs(splitRuns([run('a', { ...old, receivedAt: hoursAgo(0) })], NOW).shown)).toEqual(['a'])
  })

  it('never folds an unresolved incident, whatever became of its run', () => {
    const incidents = ['Live API call', 'Resolved: a lock was left behind']
    const over = { archived: true, finishedAt: hoursAgo(90), archivedAt: hoursAgo(90) }
    const runs = [
      run('stale', { ...posted(90), incidents }),
      run('finished', { ...posted(90), ...over, incidents }),
      run('live', posted(0)),
    ]
    expect(slugs(splitRuns(runs, NOW).shown).sort()).toEqual(['finished', 'live', 'stale'])
    expect(slugs(splitRuns(runs, NOW).shown)[0]).toBe('live')
    const marked = runs.map((r) => ({ ...r, resolvedIncidents: ['Live API call'] }))
    expect(slugs(splitRuns(marked, NOW).shown)).toEqual(['live'])
    expect(splitRuns(marked, NOW).history).toHaveLength(2)
  })

  it('takes an incident as resolved only when it opens by saying so or the owner marked it', () => {
    const open = ['#202 contained. Restored.', 'Fixed in PR #96', 'Not resolved: the lock is held', 'Unresolved: two agents, one tree', 'Resolved? Still checking', 'The key was resolved from cache',
      'Resolved partly, still failing', 'Resolved in staging, production still down', 'Resolved, but it came back', 'Resolved by restarting the box', 'Resolved-ish', 'не resolved', '3 resolved']
    const said = ['Resolved #5 review scope incident', 'RESOLVED: worktree restored', '[Resolved] lock', '**Resolved** lock', '✅ Resolved', 'Resolved.', 'Resolved – lock freed', 'Resolved #5: lock freed']
    const got = incidentsOf({ incidents: [...open, ...said, 'Marked'], resolvedIncidents: ['Marked'] })
    expect(got.open.map((i) => i.text)).toEqual(open)
    expect(got.resolved.map((i) => i.text)).toEqual([...said, 'Marked'])
  })

  it('names stages, issues and the thread tally, and keeps red for CI failing now', () => {
    expect(stageLabel({ stage: 'review', round: 2 })).toBe('Review 2')
    expect(stageLabel({ stage: 'pr', round: null })).toBe('PR open')
    expect(stageTone('blocked')).toBe('pending')
    expect(ciTone('failing')).toBe('failure')
    expect(ciTone('failing', false)).toBe('neutral')
    expect(issueLabel('acme/app#7')).toBe('#7')
    expect(issueLabel('12')).toBe('#12')
    expect(threadSummary([thread({ stage: 'merged' }), thread({ stage: 'blocked' }), thread()])).toBe('1 of 3 merged, 1 blocked')
  })
})

describe('RunsCard', () => {
  beforeEach(() => { localStorage.clear(); for (const f of [getDevRuns, setDevRunArchived, setDevIncidentsResolved]) f.mockReset() })
  afterEach(cleanup)
  const now = () => Date.now()
  const group = (name: string) => screen.findByRole('rowgroup', { name })
  const openHistory = async () => fireEvent.click(await screen.findByRole('button', { name: /^History/ }))

  it('draws nothing before any run has reported', async () => {
    getDevRuns.mockResolvedValue({ runs: [] })
    const { container } = render(<RunsCard onAuthError={() => {}} />)
    await waitFor(() => expect(getDevRuns).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })

  it('shows a run going now: what it waits on, its incidents, open threads, merged ones behind a count', async () => {
    getDevRuns.mockResolvedValue({ runs: [run('tasks', {
      waitingOnEthan: ['Merge PR #41'],
      incidents: ['A sub-thread deleted its worktree'],
      threads: [thread(), thread({ issue: '#13', title: 'Sheet feed', stage: 'blocked', pr: null, skippedSeats: ['Fable'] }), thread({ issue: '#9', title: 'Old work', stage: 'merged' })],
    })] })
    render(<RunsCard onAuthError={() => {}} />)
    const block = await group('tasks ORCH')
    expect(within(block).getByRole('link', { name: 'tasks ORCH' }).getAttribute('href')).toBe('https://t3.example/e1/t1')
    expect(within(block).getByRole('list', { name: 'Waiting on you' }).textContent).toBe('Merge PR #41')
    expect(within(block).getByRole('list', { name: 'Unresolved incidents' }).textContent).toContain('deleted its worktree')
    expect(within(block).getByText('Review 2')).toBeTruthy()
    expect(within(block).getByRole('link', { name: '#41' }).getAttribute('href')).toBe('https://github.com/acme/app/pull/41')
    expect(within(block).getByText('Fable')).toBeTruthy()
    expect(within(block).queryByText(/Old work/)).toBeNull()
    fireEvent.click(within(block).getByRole('button', { name: '1 merged' }))
    expect(within(block).getByText(/Old work/)).toBeTruthy()
    expect(screen.getByText('1 active, 1 waiting on you')).toBeTruthy()
  })

  it('folds finished and stale runs into History with a count, and says when one still waits', async () => {
    getDevRuns.mockResolvedValue({ runs: [
      run('stale', { ...posted(72, now()), waitingOnEthan: ['Pick a colour'] }),
      run('done', { archived: true, finishedAt: hoursAgo(5, now()), archivedAt: hoursAgo(5, now()), handoffUrl: 'https://example.com/handoff' }),
    ] })
    render(<RunsCard onAuthError={() => {}} />)
    const toggle = await screen.findByRole('button', { name: /^History 2 runs/ })
    expect(toggle.textContent).toContain('1 stale run still waits on you')
    expect(screen.getByText('None active')).toBeTruthy()
    expect(screen.queryByRole('rowgroup', { name: 'done ORCH' })).toBeNull()
    fireEvent.click(toggle)
    const done = await group('done ORCH')
    expect(done.textContent).toContain('Finished 5h ago')
    expect(within(done).getByRole('link', { name: 'Handoff' })).toBeTruthy()
    expect(within(done).getByRole('button', { name: 'Restore' })).toBeTruthy()
    const stale = await group('stale ORCH')
    expect(stale.textContent).toContain('Stale, last post 3d ago')
    expect(stale.textContent).toContain('Pick a colour')
    expect(stale.textContent).not.toContain('Kanban board')
    fireEvent.click(within(stale).getByRole('button', { name: '1 thread' }))
    expect(stale.textContent).toContain('Kanban board')
  })

  it('shows and counts what a stale run waits on when an unresolved incident keeps it up', async () => {
    getDevRuns.mockResolvedValue({ runs: [run('stale', { ...posted(72, now()), waitingOnEthan: ['Pick a colour'], incidents: ['Lost a lock'] })] })
    render(<RunsCard onAuthError={() => {}} />)
    const block = await group('stale ORCH')
    expect(within(block).getByRole('list', { name: 'Waiting on you' }).textContent).toBe('Pick a colour')
    expect(screen.getByText('None active, 1 waiting on you')).toBeTruthy()
  })

  it('says in a finished run’s heading how much still waits on the owner', async () => {
    const over = { archived: true, finishedAt: hoursAgo(5, now()), archivedAt: hoursAgo(5, now()), waitingOnEthan: ['Pick a colour', 'Pick a font'] }
    getDevRuns.mockResolvedValue({ runs: [run('done', over), run('held', { ...over, incidents: ['Lost a lock'] })] })
    render(<RunsCard onAuthError={() => {}} />)
    await openHistory()
    for (const name of ['done ORCH', 'held ORCH']) {
      const block = await group(name)
      expect(block.textContent).toContain('2 waiting on you')
      expect(block.textContent).not.toContain('Pick a font')
      fireEvent.click(within(block).getByRole('button', { name: '1 thread' }))
      expect(block.textContent).toContain('Pick a font')
    }
  })

  it('brings a stale run back by itself when it posts again', async () => {
    getDevRuns.mockResolvedValue({ runs: [run('back', posted(30, now()))] })
    const { rerender } = render(<RunsCard onAuthError={() => {}} />)
    await screen.findByText('None active')
    getDevRuns.mockResolvedValue({ runs: [run('back', posted(0, now()))] })
    rerender(<RunsCard onAuthError={() => {}} reload={1} />)
    await screen.findByText('1 active')
    expect(await group('back ORCH')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^History/ })).toBeNull()
  })

  it('keeps a finished run with an unresolved incident out of History until it is marked resolved', async () => {
    const done = run('done', { archived: true, finishedAt: hoursAgo(50, now()), archivedAt: hoursAgo(50, now()), incidents: ['Live API call', 'Lost a lock', 'Resolved: disk full'] })
    getDevRuns.mockResolvedValue({ runs: [done] })
    setDevIncidentsResolved.mockImplementation(async (_slug, texts) => ({ run: { ...done, resolvedIncidents: texts } }))
    render(<RunsCard onAuthError={() => {}} />)
    const block = await group('done ORCH')
    expect(within(block).getByRole('list', { name: 'Unresolved incidents' }).textContent).toContain('Live API call')
    expect(within(block).queryByText(/Kanban board/)).toBeNull()
    expect(screen.getByRole('button', { name: /^History/ }).textContent).toContain('1 resolved incident')
    fireEvent.click(within(block).getByRole('button', { name: 'Mark all resolved' }))
    expect(setDevIncidentsResolved).toHaveBeenCalledWith('done', ['Live API call', 'Lost a lock'], true)
    await waitFor(() => expect(screen.queryByRole('rowgroup', { name: 'done ORCH' })).toBeNull())
    expect(screen.getByRole('button', { name: /^History/ }).textContent).toContain('1 run')
  })

  it('folds one resolved incident of a live run, and reopens it from History', async () => {
    const live = run('live', { incidents: ['Live API call'], resolvedIncidents: ['Live API call'] })
    getDevRuns.mockResolvedValue({ runs: [live] })
    setDevIncidentsResolved.mockResolvedValue({ run: { ...live, resolvedIncidents: [] } })
    render(<RunsCard onAuthError={() => {}} />)
    await group('live ORCH')
    expect(screen.queryByText('Live API call')).toBeNull()
    await openHistory()
    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
    expect(setDevIncidentsResolved).toHaveBeenCalledWith('live', ['Live API call'], false)
    await waitFor(() => expect(screen.getByRole('list', { name: 'Unresolved incidents' })).toBeTruthy())
  })

  it('puts an incident back if the bridge refuses', async () => {
    getDevRuns.mockResolvedValue({ runs: [run('live', { incidents: ['Live API call'] })] })
    setDevIncidentsResolved.mockRejectedValue(new Error('nope'))
    render(<RunsCard onAuthError={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Mark resolved' }))
    expect(screen.queryByRole('list', { name: 'Unresolved incidents' })).toBeNull()
    await waitFor(() => expect(screen.getByRole('list', { name: 'Unresolved incidents' })).toBeTruthy())
  })

  describe('changes that overlap', () => {
    const later = () => {
      let ok!: (v: unknown) => void, no!: (e: Error) => void
      const promise = new Promise((a, b) => { ok = a; no = b })
      return { promise, ok, no }
    }
    const three = () => run('live', { incidents: ['Lost A', 'Lost B', 'Lost C'] })
    const open = () => within(screen.getByRole('list', { name: 'Unresolved incidents' })).getAllByRole('listitem').map((li) => li.textContent!.slice(0, 6))
    const markFirst = () => fireEvent.click(screen.getAllByRole('button', { name: 'Mark resolved' })[0])

    it('keeps the second of two quick marks while only the first has been answered', async () => {
      const r = three(), one = later(), two = later()
      getDevRuns.mockResolvedValue({ runs: [r] })
      setDevIncidentsResolved.mockReturnValueOnce(one.promise).mockReturnValueOnce(two.promise)
      render(<RunsCard onAuthError={() => {}} />)
      await group('live ORCH')
      markFirst(); markFirst()
      expect(open()).toEqual(['Lost C'])
      await act(async () => one.ok({ run: { ...r, resolvedIncidents: ['Lost A'] } }))
      expect(open()).toEqual(['Lost C'])
      await act(async () => two.ok({ run: { ...r, resolvedIncidents: ['Lost A', 'Lost B'] } }))
      expect(open()).toEqual(['Lost C'])
    })

    it('takes back only the refused mark', async () => {
      const r = three(), one = later(), two = later()
      getDevRuns.mockResolvedValue({ runs: [r] })
      setDevIncidentsResolved.mockReturnValueOnce(one.promise).mockReturnValueOnce(two.promise)
      render(<RunsCard onAuthError={() => {}} />)
      await group('live ORCH')
      markFirst(); markFirst()
      await act(async () => two.ok({ run: { ...r, resolvedIncidents: ['Lost B'] } }))
      await act(async () => one.no(new Error('nope')))
      expect(open()).toEqual(['Lost A', 'Lost C'])
    })

    it('keeps a mark through a poll that began before it, and follows one that began after', async () => {
      const r = three(), poll = later()
      getDevRuns.mockResolvedValueOnce({ runs: [r] }).mockReturnValueOnce(poll.promise)
      setDevIncidentsResolved.mockResolvedValue({ run: { ...r, resolvedIncidents: ['Lost A'] } })
      const card = (reload: number) => <RunsCard onAuthError={() => {}} reload={reload} />
      const { rerender } = render(card(0))
      await group('live ORCH')
      rerender(card(1))
      await act(async () => markFirst())
      await act(async () => poll.ok({ runs: [r] }))
      expect(open()).toEqual(['Lost B', 'Lost C'])
      // Reopened from another window meanwhile: the bridge's newer word wins.
      getDevRuns.mockResolvedValue({ runs: [r] })
      await act(async () => rerender(card(2)))
      expect(open()).toEqual(['Lost A', 'Lost B', 'Lost C'])
    })

    it('ignores a poll that answers after a newer one', async () => {
      const slow = later()
      getDevRuns.mockReturnValueOnce(slow.promise).mockResolvedValue({ runs: [run('new')] })
      const { rerender } = render(<RunsCard onAuthError={() => {}} />)
      rerender(<RunsCard onAuthError={() => {}} reload={1} />)
      await group('new ORCH')
      await act(async () => slow.ok({ runs: [run('old')] }))
      expect(screen.queryByRole('rowgroup', { name: 'old ORCH' })).toBeNull()
    })
  })

  it('archives at once and puts the run back if the bridge refuses', async () => {
    getDevRuns.mockResolvedValue({ runs: [run('tasks')] })
    setDevRunArchived.mockRejectedValue(new Error('nope'))
    render(<RunsCard onAuthError={() => {}} />)
    fireEvent.click(within(await group('tasks ORCH')).getByRole('button', { name: 'Archive' }))
    expect(setDevRunArchived).toHaveBeenCalledWith('tasks', true)
    expect(screen.queryByRole('rowgroup', { name: 'tasks ORCH' })).toBeNull()
    await waitFor(() => expect(screen.getByRole('rowgroup', { name: 'tasks ORCH' })).toBeTruthy())
  })
})
