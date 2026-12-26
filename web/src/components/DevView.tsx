import React, { useCallback, useEffect, useMemo, useState } from 'react'
import GithubView from './GithubView'
import ShippedCard from './ShippedCard'
import IssuesCard, { type IssuesReload } from '../dev/IssuesCard'
import RunsCard from '../dev/RunsCard'
import FailingCard from '../dev/FailingCard'
import PullsCard from '../dev/PullsCard'
import ReposCard from '../dev/ReposCard'
import { ago } from '../dev/Status'
import { getDevStatus, setDevAiReview, setDevWatch, AuthError, type DevAlert, type DevRepo, type DevStatus } from '../api'
import { readDevCache, writeDevCache } from '../devCache'
import { pushToast } from '../toast'
import { Hi, ArrowPathIcon, ChevronDownIcon, ChevronRightIcon, WarnIcon } from '../icons'

// The Dev tab, in the order things need the owner: what is failing now, orchestrated
// runs, open PRs, then issues, PRs per day, alerts and the watched repos. GitHub is
// the source of truth; this only reads it, flips the repo variable AI_REVIEW and starts
// one-off reviews. The watched repos are picked from "All repositories" at the bottom
// (data/dev.json; docs/dev-tab.md).

export default function DevView({ onAuthError }: { onAuthError: () => void }) {
  // Last visit's answer paints at once; the first load refreshes it quietly.
  const [data, setData] = useState<DevStatus | null>(() => readDevCache<DevStatus>('status'))
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The Issues card asks again on the page's Refresh and when the watched repos change.
  const [issuesReload, setIssuesReload] = useState<IssuesReload>({ n: 0, refresh: false })
  const reloadIssues = (refresh: boolean) => setIssuesReload((r) => ({ n: r.n + 1, refresh }))

  const auth = useCallback((e: unknown) => {
    if (e instanceof AuthError) { onAuthError(); return true }
    return false
  }, [onAuthError])

  // `quiet` keeps what is on screen while it reloads (after a watch change).
  const load = useCallback(async (refresh = false, quiet = false) => {
    if (refresh || quiet) setRefreshing(true); else setLoading(true)
    setError(null)
    try {
      setData(await getDevStatus(refresh))
    } catch (e: any) {
      if (!auth(e)) setError(e.message)
    } finally {
      setLoading(false); setRefreshing(false)
    }
  }, [auth])

  useEffect(() => { load(false, !!readDevCache('status')) }, [load])
  useEffect(() => { if (data) writeDevCache('status', data) }, [data])

  const patchRepo = (repo: string, aiReview: DevRepo['aiReview']) =>
    setData((d) => d && { ...d, repos: d.repos?.map((r) => (r.repo === repo ? { ...r, aiReview } : r)) })

  const watched = useMemo(() => new Set(data?.watched || []), [data?.watched])
  const repos = useMemo(() => data?.repos?.filter((r) => watched.has(r.repo)) || [], [data?.repos, watched])
  // The long list of every repo stays folded, except until the first one is picked.
  const [browse, setBrowse] = useState<boolean | null>(null)
  const browsing = browse ?? (!!data && !data.enabled)
  const setWatched = (list: string[]) => setData((d) => d && { ...d, watched: list })

  // Optimistic like the review switch; the cards catch up on the reload after.
  const toggleWatch = async (repo: string) => {
    const before = data?.watched || []
    const watch = !before.includes(repo)
    setBrowse(browsing) // picking the first repo must not fold the list under the pointer
    setWatched(watch ? [...before, repo] : before.filter((r) => r !== repo))
    try {
      setWatched((await setDevWatch(repo, watch)).watched)
      load(false, true)
      reloadIssues(false)
    } catch (e: any) {
      setWatched(before)
      if (!auth(e)) pushToast(`Could not ${watch ? 'watch' : 'unwatch'} ${repo}: ${e.message}`)
    }
  }

  // Optimistic: the switch moves at once and moves back if GitHub refuses.
  const toggleReview = async (r: DevRepo) => {
    const before = r.aiReview
    const enabled = before !== 'on'
    patchRepo(r.repo, enabled ? 'on' : 'off')
    try {
      const res = await setDevAiReview(r.repo, enabled)
      patchRepo(r.repo, res.aiReview)
    } catch (e: any) {
      patchRepo(r.repo, before)
      if (!auth(e)) pushToast(`Could not change AI review on ${r.repo}: ${e.message}`)
    }
  }

  return (
    <div className="view dev-view">
      <div className="view-head">
        <div>
          <h1 style={{ marginBottom: 2 }}>Dev</h1>
          <div className="muted" style={{ fontSize: 13 }}>
            {data?.fetchedAt ? `Checked ${ago(data.fetchedAt)}` : loading ? 'Checking…' : ''}
          </div>
        </div>
        <button className="btn" onClick={() => { load(true); reloadIssues(true) }} disabled={refreshing || loading}>
          <Hi icon={ArrowPathIcon} size={14} className={refreshing ? 'spin' : ''} />
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && <div className="muted inline-warn dev-warn"><WarnIcon /> {error}</div>}
      <FailingCard repos={repos} health={data?.health} />
      <RunsCard onAuthError={onAuthError} reload={issuesReload.n} />
      {data ? (data.enabled ? <PullsCard repos={repos} onAuth={auth} /> : <DevSetup />) : !error && <div className="spinner">Asking GitHub…</div>}
      <IssuesCard onAuthError={onAuthError} reload={issuesReload} />
      <ShippedCard onAuthError={onAuthError} />
      {data && <AlertList alerts={data.alerts} />}
      <ReposCard
        repos={repos}
        health={data?.health}
        onToggleReview={toggleReview}
        onUnwatch={(repo) => { if (window.confirm(`Stop watching ${repo}? Its GitHub settings stay as they are.`)) toggleWatch(repo) }}
      />

      <section className="dev-all-repos">
        <button type="button" className="dev-fold-toggle" aria-expanded={browsing} onClick={() => setBrowse(!browsing)}>
          <Hi icon={browsing ? ChevronDownIcon : ChevronRightIcon} size={13} /> All repositories
        </button>
        {browsing && <GithubView onAuthError={onAuthError} embedded watched={watched} onToggleWatch={toggleWatch} />}
      </section>
    </div>
  )
}

function DevSetup() {
  return (
    <div className="card dev-card">
      <h2>Set up the Dev tab</h2>
      <p className="muted">
        Pick repos to watch from All repositories below. The bridge reads them with the server's own <code>gh</code> login.
      </p>
      <p className="muted">
        Health checks are optional: add <code>{'"health": [{ "name", "url", "expect": [200] }]'}</code> to{' '}
        <code>data/dev.json</code>.
      </p>
      <p className="muted">
        Alerts from outside, such as a PostHog webhook, arrive at <code>POST /api/alerts/&lt;source&gt;</code> once{' '}
        <code>ALERT_INGEST_TOKEN</code> is set. They are listed on this page.
      </p>
    </div>
  )
}

const ALERTS = 5

function AlertList({ alerts }: { alerts: DevAlert[] }) {
  const [all, setAll] = useState(false)
  if (!alerts.length) return null
  return (
    <section className="card dev-card" aria-labelledby="dev-alerts-title">
      <h2 id="dev-alerts-title">Recent alerts</h2>
      {(all ? alerts : alerts.slice(0, ALERTS)).map((a) => (
        <div className="dev-row dev-alert" key={a.id}>
          <span className="dev-grow">
            <span className="muted">{a.source}</span> {a.url ? <a href={a.url} target="_blank" rel="noreferrer">{a.title}</a> : a.title}
            {a.body && <span className="muted dev-alert-body">{a.body}</span>}
          </span>
          <span className="muted dev-time" title={a.delivered ? 'Sent to your devices' : 'Repeat within the hour; recorded, not sent'}>{ago(a.at)}</span>
        </div>
      ))}
      {!all && alerts.length > ALERTS && (
        <button type="button" className="btn compact dev-more" onClick={() => setAll(true)}>Show {alerts.length - ALERTS} more</button>
      )}
    </section>
  )
}
