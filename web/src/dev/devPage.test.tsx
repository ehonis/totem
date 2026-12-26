import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DevPull, DevRepo, DevStatus } from '../api'
import { ciSummary, failures, openPulls, runnerSummary } from './attention'

const getDevStatus = vi.fn()
const getGithubRepos = vi.fn()
const iso = new Date().toISOString()
vi.mock('../api', async (orig) => ({
  ...(await orig<typeof import('../api')>()),
  getDevStatus: (...a: unknown[]) => getDevStatus(...a),
  getGithubRepos: (...a: unknown[]) => getGithubRepos(...a),
  getDevRuns: async () => ({ runs: [{
    slug: 'waits', run: 'waits', title: 'Waiting run', repo: 'acme/app', orchThreadId: null, environmentId: null, orchUrl: null, updatedAt: iso, receivedAt: iso,
    waitingOnEthan: ['Merge #4'], incidents: [], threads: [], handoffUrl: null, finishedAt: null, archived: false, archivedAt: null,
  }] }),
  getDevIssues: async () => ({ enabled: true, state: 'open', scope: 'all', repo: null, login: 'sam', repos: [], fetchedAt: iso, issues: [], capped: [], errors: [], warnings: [] }),
  getDevShipped: async () => ({ days: 30, pulls: [], hidden: [], fetchedAt: iso }),
}))
const { default: DevView } = await import('../components/DevView')

const pull = (number: number, extra: Partial<DevPull> = {}): DevPull => ({
  number, title: `Change ${number}`, url: `https://github.com/acme/app/pull/${number}`, draft: false, sha: 'abc',
  checks: 'passing', checkCount: 1, claude: 'none', claudeUrl: null, codex: false, ...extra,
})
const repo = (name: string, extra: Partial<DevRepo> = {}): DevRepo => ({
  repo: name, defaultBranch: 'main', ci: [{ workflow: 'CI', runId: 1, state: 'success', conclusion: 'success', url: 'https://github.com/run/1', createdAt: iso }],
  prs: [], runners: [], aiReview: 'on', setup: { reviewWorkflow: true, runner: true, ciSecret: true, missing: [] }, ...extra,
})
const failed = { workflow: 'Deploy', runId: 2, state: 'failure' as const, conclusion: 'failure', url: 'https://github.com/run/2', createdAt: iso }
const status = (repos: DevRepo[], extra: Partial<DevStatus> = {}): DevStatus => ({ enabled: true, watched: repos.map((r) => r.repo), repos, health: [], alerts: [], fetchedAt: iso, ...extra })

describe('what needs attention', () => {
  it('counts failed CI, health checks that are down and offline runners, and nothing else', () => {
    const list = failures([
      repo('acme/app', { ci: [failed, { ...failed, workflow: 'Old', state: 'cancelled' }, { ...failed, workflow: 'Now', state: 'pending' }], runners: [{ name: 'box', status: 'offline', busy: false }, { name: 'two', status: 'online', busy: true }] }),
    ], [{ name: 'Proxy', url: 'x', ok: false, status: 502, ms: 3 }, { name: 'Fine', url: 'x', ok: true, status: 200, ms: 3 }])
    expect(list.map((f) => f.what)).toEqual(['Deploy failed on main', 'Answered HTTP 502', 'Runner box is offline'])
    expect(failures([repo('acme/app')])).toEqual([])
  })

  it('lists PRs failing first and drafts last, across repos', () => {
    const list = openPulls([
      repo('acme/app', { prs: [pull(1, { draft: true, checks: 'failing' }), pull(2), pull(3, { claude: 'failure' })] }),
      repo('acme/web', { prs: [pull(4, { checks: 'failing' })] }),
    ])
    expect(list.map((x) => x.pr.number)).toEqual([4, 3, 2, 1])
  })

  it('sums a repo’s CI worst first, and never calls an unread repo passing', () => {
    expect(ciSummary(repo('a/b', { ci: [...repo('a/b').ci, failed] })).label).toBe('1 failing')
    expect(ciSummary(repo('a/b')).label).toBe('Passing')
    expect(ciSummary(repo('a/b', { ci: [], error: 'HTTP 502' })).label).toBe('Not read')
  })

  it('says a repo’s runners were not read rather than that it has none', () => {
    expect(runnerSummary(repo('a/b', { error: 'HTTP 502' }))).toBe('Not read')
    expect(runnerSummary(repo('a/b', { runnersError: 'HTTP 403' }))).toBe('Not read')
    expect(runnerSummary(repo('a/b'))).toBe('None')
  })
})

describe('the Dev page', () => {
  beforeEach(() => {
    localStorage.clear(); getDevStatus.mockReset(); getGithubRepos.mockReset()
    getGithubRepos.mockResolvedValue({ viewer: null, repos: [] })
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })
  const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)

  it('is ordered by what needs the owner, with every repository folded and not fetched', async () => {
    getDevStatus.mockResolvedValue(status([repo('acme/app', { ci: [failed], prs: [pull(7)] })], {
      alerts: Array.from({ length: 7 }, (_, i) => ({ id: `${i}`, source: 'cron', title: `Alert ${i}`, body: '', url: null, key: 'k', at: iso, delivered: true })),
    }))
    render(<DevView onAuthError={() => {}} />)
    await screen.findByText('Deploy failed on main')
    await screen.findByText('Waiting run')
    expect(headings()).toEqual(['Failing now', 'Runs', 'Open pull requests', 'Issues', 'PRs per day', 'Recent alerts', 'Watched repositories'])
    expect(getGithubRepos).not.toHaveBeenCalled()
    expect(screen.queryByText('Alert 6')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }))
    expect(screen.getByText('Alert 6')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'All repositories' }))
    expect(getGithubRepos).toHaveBeenCalled()
  })

  it('has no failing card when nothing fails, and names a repo it could not read', async () => {
    getDevStatus.mockResolvedValue(status([repo('acme/app'), repo('acme/web', { ci: [], setup: null, aiReview: null, error: 'HTTP 502' })]))
    render(<DevView onAuthError={() => {}} />)
    await screen.findByText(/Could not read acme\/web: HTTP 502/)
    expect(headings()).not.toContain('Failing now')
  })

  it('opens a repo’s workflows, runners and missing setup from its row', async () => {
    getDevStatus.mockResolvedValue(status([repo('acme/app', { runners: [{ name: 'box', status: 'online', busy: false }], setup: { reviewWorkflow: false, runner: true, ciSecret: true, missing: ['reviewWorkflow'] } })]))
    render(<DevView onAuthError={() => {}} />)
    const row = await screen.findByRole('rowgroup', { name: 'acme/app' })
    expect(within(row).queryByText('box')).toBeNull()
    expect(within(row).queryByRole('switch')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Details of acme/app' }))
    expect(within(row).getByText('box')).toBeTruthy()
    expect(within(row).getByText('/review-ci-setup acme/app')).toBeTruthy()
  })

  it('opens the repository list by itself only while no repo is watched', async () => {
    getDevStatus.mockResolvedValue({ enabled: false, watched: [], alerts: [] })
    render(<DevView onAuthError={() => {}} />)
    await screen.findByText('Set up the Dev tab')
    await waitFor(() => expect(getGithubRepos).toHaveBeenCalled())
  })
})
