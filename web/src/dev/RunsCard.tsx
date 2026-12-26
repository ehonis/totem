import React, { useCallback, useEffect, useRef, useState } from 'react'
import { getDevRuns, setDevIncidentsResolved, setDevRunArchived, AuthError, type DevRun, type DevRunThread } from '../api'
import { readDevCache, writeDevCache } from '../devCache'
import { pushToast } from '../toast'
import { Hi, ChevronDownIcon, ChevronRightIcon, WarnIcon } from '../icons'
import { ago, Status } from './Status'
import { CI_LABEL, ciTone, incidentsOf, isLive, issueLabel, lastPost, splitRuns, splitThreads, stageLabel, stageTone, threadSummary } from './runs'
import './dev.css'
import './runs.css'

// The Dev tab's Runs card: orchestrated runs whose ORCH thread pushes its status here
// (POST /api/dev/runs/:slug, dev/runs.ts). Runs still going and unresolved incidents
// show; finished and stale runs and resolved incidents fold into History. Every run is a
// group of rows in one table layout. docs/dev-tab.md → Runs.

const POLL_MS = 60_000

/** One press of a button, drawn over the bridge's answer until a poll that began after `done` carries it. */
interface Change { id: number; slug: string; apply: (run: DevRun) => DevRun; done?: number }

export default function RunsCard({ onAuthError, reload = 0 }: { onAuthError: () => void; reload?: number }) {
  const [stored, setStored] = useState<DevRun[] | null>(() => readDevCache<DevRun[]>('runs'))
  const [error, setError] = useState<string | null>(null)
  const [history, setHistory] = useState(false)
  const [, tick] = useState(0)
  const [changes, setChanges] = useState<Change[]>([])
  // One count over polls and presses, so each knows which came first.
  const clock = useRef(0)
  const landed = useRef(0)

  const load = useCallback(async () => {
    const began = ++clock.current
    try {
      const { runs: next } = await getDevRuns()
      if (began < landed.current) return // a newer poll has answered already
      landed.current = began
      setStored(next)
      setChanges((list) => list.filter((c) => !c.done || c.done > began))
      setError(null)
      writeDevCache('runs', next)
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError()
      else setError(e.message)
    }
  }, [onAuthError])

  // Asks again every minute while the tab is on screen; "updated N min ago" moves with it.
  useEffect(() => {
    load()
    const id = window.setInterval(() => { if (!document.hidden) { load(); tick((n) => n + 1) } }, POLL_MS)
    const onShow = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', onShow)
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', onShow) }
  }, [load])
  useEffect(() => { if (reload) load() }, [reload, load])

  // On screen at once. A refusal takes back only its own change, never one made beside it.
  const change = async (slug: string, apply: Change['apply'], send: () => Promise<unknown>, failed: string) => {
    const id = ++clock.current
    setChanges((list) => [...list, { id, slug, apply }])
    try {
      await send()
      const done = ++clock.current
      setChanges((list) => list.map((c) => (c.id === id ? { ...c, done } : c)))
    } catch (e: any) {
      setChanges((list) => list.filter((c) => c.id !== id))
      if (e instanceof AuthError) onAuthError()
      else pushToast(`${failed}: ${e.message}`)
    }
  }
  const archive = (run: DevRun, archived: boolean) => {
    const archivedAt = archived ? new Date().toISOString() : null
    return change(run.slug, (r) => ({ ...r, archived, archivedAt }),
      () => setDevRunArchived(run.slug, archived),
      `Could not ${archived ? 'archive' : 'restore'} ${run.title}`)
  }
  const resolve = (run: DevRun, texts: string[], resolved: boolean) => change(run.slug,
    (r) => {
      const others = (r.resolvedIncidents || []).filter((text) => !texts.includes(text))
      return { ...r, resolvedIncidents: resolved ? [...others, ...texts] : others }
    },
    () => setDevIncidentsResolved(run.slug, texts, resolved),
    `Could not ${resolved ? 'resolve' : 'reopen'} the incident`)

  const runs = stored?.map((run) => changes.reduce((r, c) => (c.slug === r.slug ? c.apply(r) : r), run))
  if (!runs?.length) return error ? <div className="muted inline-warn dev-warn"><WarnIcon /> Runs: {error}</div> : null
  const { shown, live, history: past, resolved } = splitRuns(runs)
  const waiting = shown.filter((r) => !r.archived && r.waitingOnEthan.length).length
  // Folded for being quiet, yet still asking for him: said on the fold itself.
  const quietWaiting = past.filter((r) => !r.archived && r.waitingOnEthan.length).length
  const historyCount = [past.length && plural(past.length, 'run'), resolved.length && plural(resolved.length, 'resolved incident')].filter(Boolean).join(', ')
  const group = (run: DevRun) => (
    <RunGroup key={run.slug} run={run} onArchive={(archived) => archive(run, archived)} onResolve={(texts, on) => resolve(run, texts, on)} />
  )

  return (
    <section className="card dev-card dev-runs" aria-labelledby="dev-runs-title">
      <div className="dev-card-head">
        <h2 id="dev-runs-title">Runs</h2>
        <span className="muted dev-count">{live.length ? `${live.length} active` : 'None active'}{waiting > 0 && `, ${waiting} waiting on you`}</span>
      </div>
      {error && <div className="muted inline-warn dev-warn"><WarnIcon /> Could not refresh: {error}</div>}
      {shown.length > 0 && <RunTable label="Active runs">{shown.map(group)}</RunTable>}
      {historyCount && (
        <div className="dev-fold">
          <button type="button" className="dev-fold-toggle" aria-expanded={history} onClick={() => setHistory((o) => !o)}>
            <Hi icon={history ? ChevronDownIcon : ChevronRightIcon} size={13} /> History <span className="muted">{historyCount}</span>
            {quietWaiting > 0 && <span className="dev-run-quiet">{quietWaiting === 1 ? '1 stale run still waits on you' : `${quietWaiting} stale runs still wait on you`}</span>}
          </button>
          {history && (
            <>
              {past.length > 0 && <RunTable label="Past runs">{past.map(group)}</RunTable>}
              {resolved.length > 0 && (
                <>
                  <h3>Resolved incidents</h3>
                  <ul className="dev-incidents" aria-label="Resolved incidents">
                    {resolved.map(({ run, text, marked }) => (
                      <Incident key={`${run.slug}:${text}`} text={text} from={run.title} onToggle={marked ? () => resolve(run, [text], false) : undefined} resolved />
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const COLUMNS = 7

// The one layout every run is drawn in: fixed columns, so runs line up with each other.
function RunTable({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="dev-table-wrap">
      <table className="dev-table dev-run-table" aria-label={label}>
        <colgroup><col /><col className="c-stage" /><col className="c-pr" /><col className="c-ci" /><col className="c-num" /><col className="c-num" /><col className="c-seats" /></colgroup>
        <thead>
          <tr><th>Thread</th><th>Stage</th><th>PR</th><th>CI</th><th className="num">Code</th><th className="num">UX</th><th className="c-seats">Skipped seats</th></tr>
        </thead>
        {children}
      </table>
    </div>
  )
}

/** When a run ended, or last posted. */
function runWhen(run: DevRun) {
  const posted = ago(new Date(lastPost(run)).toISOString())
  if (run.archived) return run.finishedAt ? `Finished ${ago(run.finishedAt)}` : `Archived ${ago(run.archivedAt)}`
  return isLive(run) ? `Updated ${posted}` : `Stale, last post ${posted}`
}

function RunGroup({ run, onArchive, onResolve }: {
  run: DevRun
  onArchive: (archived: boolean) => void
  onResolve: (texts: string[], resolved: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const live = isLive(run)
  const threads = splitThreads(run.threads)
  const visible = live ? threads.open : []
  const folded = live ? threads.merged : run.threads
  const incidents = incidentsOf(run)
  // A stopped run shows its unresolved incidents, and a stale one what it waits on; the rest is behind the toggle in its heading.
  const details = live || open
  const waits = run.waitingOnEthan.length
  const rest = !live && ((run.archived && waits > 0) || incidents.resolved.length > 0)
  const title = <b>{run.title}</b>
  const toggle = (folded.length > 0 || rest) && (
    <button type="button" className="dev-fold-toggle dev-run-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
      <Hi icon={open ? ChevronDownIcon : ChevronRightIcon} size={13} /> {!folded.length ? 'Details' : live ? `${folded.length} merged` : plural(folded.length, 'thread')}
    </button>
  )
  return (
    <tbody aria-label={run.title} className="dev-run">
      <tr className="dev-run-head">
        <th colSpan={COLUMNS} scope="rowgroup">
          <div className="dev-run-line">
            <div className="dev-run-name">
              {run.orchUrl ? <a href={run.orchUrl} target="_blank" rel="noreferrer" title="Open the thread in T3 Code">{title}</a> : title}
              <span className="muted dev-run-sub" title={new Date(lastPost(run)).toLocaleString()}>
                {[run.repo, threadSummary(run.threads), runWhen(run)].filter(Boolean).join(' · ')}
                {run.archived && waits > 0 && <> · <span className="dev-run-waiting">{waits} waiting on you</span></>}
              </span>
            </div>
            <span className="dev-card-actions">
              {!live && toggle}
              {run.handoffUrl && <a className="muted" href={run.handoffUrl} target="_blank" rel="noreferrer">Handoff</a>}
              <button type="button" className="btn compact" onClick={() => onArchive(!run.archived)}
                title={run.archived ? 'Take it out of the archive' : 'Move it to History'}>{run.archived ? 'Restore' : 'Archive'}</button>
            </span>
          </div>
        </th>
      </tr>
      {(details || !run.archived) && waits > 0 && (
        <tr className="dev-run-note"><td colSpan={COLUMNS}>
          <b className="dev-run-waiting">Waiting on you</b>
          <ul className="dev-run-asks" aria-label="Waiting on you">{run.waitingOnEthan.map((w, i) => <li key={`${i}:${w}`}>{w}</li>)}</ul>
        </td></tr>
      )}
      {incidents.open.length > 0 && (
        <tr className="dev-run-note"><td colSpan={COLUMNS}>
          <div className="dev-run-line">
            <b>{plural(incidents.open.length, 'unresolved incident')}</b>
            {incidents.open.length > 1 && (
              <button type="button" className="btn compact" onClick={() => onResolve(incidents.open.map((i) => i.text), true)}>Mark all resolved</button>
            )}
          </div>
          <ul className="dev-incidents" aria-label="Unresolved incidents">
            {incidents.open.map((i) => <Incident key={i.text} text={i.text} onToggle={() => onResolve([i.text], true)} />)}
          </ul>
        </td></tr>
      )}
      {!live && open && incidents.resolved.length > 0 && (
        <tr className="dev-run-note"><td colSpan={COLUMNS}>
          <b>{plural(incidents.resolved.length, 'resolved incident')}</b>
          <ul className="dev-incidents" aria-label="Resolved incidents">
            {incidents.resolved.map((i) => <Incident key={i.text} text={i.text} onToggle={i.marked ? () => onResolve([i.text], false) : undefined} resolved />)}
          </ul>
        </td></tr>
      )}
      {visible.map((t, i) => <ThreadRow key={`${t.issue || ''}-${i}`} t={t} live={live} />)}
      {live && toggle && <tr><td colSpan={COLUMNS}>{toggle}</td></tr>}
      {open && folded.map((t, i) => <ThreadRow key={`folded-${t.issue || ''}-${i}`} t={t} live={live} />)}
    </tbody>
  )
}

// One line until it is clicked: a run can carry dozens, and none of them may be hidden.
function Incident({ text, from, resolved = false, onToggle }: { text: string; from?: string; resolved?: boolean; onToggle?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <li>
      {!resolved && <WarnIcon />}
      <button type="button" className={`dev-incident-text${open ? ' is-open' : ''}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {from && <span className="muted">{from}: </span>}{text}
      </button>
      {onToggle && <button type="button" className="btn compact" onClick={onToggle}>{resolved ? 'Reopen' : 'Mark resolved'}</button>}
    </li>
  )
}

function ThreadRow({ t, live }: { t: DevRunThread; live: boolean }) {
  const issue = issueLabel(t.issue)
  const reported = ago(t.lastReportAt)
  const seats = t.skippedSeats.join(', ')
  const score = (n: number | null, label: string) => (
    <td className={`num${n == null ? ' is-empty' : ''}`} data-label={label}>{n ?? <span className="muted">–</span>}</td>
  )
  return (
    <tr className="dev-thread">
      <td className="dev-main" title={reported ? `${t.title || 'Untitled'}, last report ${reported}` : t.title}>
        {issue && <span className="muted">{issue} </span>}{t.title || 'Untitled'}
      </td>
      <td><Status tone={live ? stageTone(t.stage) : t.stage === 'merged' ? 'success' : 'neutral'}>{stageLabel(t)}</Status></td>
      <td className={t.pr ? undefined : 'is-empty'}>
        {t.pr
          ? t.pr.url ? <a href={t.pr.url} target="_blank" rel="noreferrer">{t.pr.number ? `#${t.pr.number}` : 'PR'}</a> : `#${t.pr.number}`
          : <span className="muted">–</span>}
      </td>
      <td className={t.pr ? undefined : 'is-empty'}>{t.pr ? <Status tone={ciTone(t.ci, live && t.stage !== 'merged')}>{CI_LABEL[t.ci]}</Status> : <span className="muted">–</span>}</td>
      {score(t.codeScore, 'Code')}
      {score(t.uxScore, 'UX')}
      <td className="c-seats muted" title={seats || undefined}>{seats}</td>
    </tr>
  )
}
