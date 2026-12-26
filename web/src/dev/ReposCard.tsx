import React, { useState } from 'react'
import type { DevHealth, DevRepo } from '../api'
import ChatAbout from '../chat/about/ChatAbout'
import { devRepoContext } from '../chat/about/context'
import { Hi, ChevronDownIcon, ChevronRightIcon, ClipboardDocumentIcon } from '../icons'
import { pushToast } from '../toast'
import { ciSummary, RUN_STATE, runnerSummary } from './attention'
import { ago, Dot, Status } from './Status'
import './dev.css'

// The watched repos, one row each: CI on the default branch, runners, the AI review
// switch, and what is behind them when a row is opened.

const SETUP_MISSING: Record<string, string> = {
  reviewWorkflow: 'The review workflow (.github/workflows/review.yml)',
  runner: 'A self-hosted runner',
  ciSecret: 'The CLIPROXY_API_KEY secret',
}

export default function ReposCard({ repos, health, onToggleReview, onUnwatch }: {
  repos: DevRepo[]
  health?: DevHealth[]
  onToggleReview: (repo: DevRepo) => void
  onUnwatch: (repo: string) => void
}) {
  if (!repos.length && !health?.length) return null
  return (
    <section className="card dev-card" aria-labelledby="dev-repos-title">
      {repos.length > 0 && (
        <>
          <div className="dev-card-head">
            <h2 id="dev-repos-title">Watched repositories</h2>
            <span className="muted dev-count">{repos.length}</span>
          </div>
          <div className="dev-table-wrap">
            <table className="dev-table dev-repos" aria-label="Watched repositories">
              <colgroup><col /><col className="c-state" /><col className="c-runners" /><col className="c-review" /><col className="c-action" /></colgroup>
              <thead><tr><th>Repository</th><th>CI</th><th>Runners</th><th>AI review</th><th><span className="sr-only">Unwatch</span></th></tr></thead>
              {repos.map((r) => <RepoRows key={r.repo} repo={r} onToggleReview={() => onToggleReview(r)} onUnwatch={() => onUnwatch(r.repo)} />)}
            </table>
          </div>
        </>
      )}
      {!!health?.length && (
        <>
          {repos.length > 0 ? <h3>Health checks</h3> : <h2 id="dev-repos-title">Health checks</h2>}
          <div className="dev-health">
            {health.map((h) => (
              <span key={h.name} title={h.error || `HTTP ${h.status} in ${h.ms} ms`}>
                <Status tone={h.ok ? 'success' : 'failure'}>{h.name}{!h.ok && <span className="muted">{h.error || h.status}</span>}</Status>
              </span>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

function RepoRows({ repo: r, onToggleReview, onUnwatch }: { repo: DevRepo; onToggleReview: () => void; onUnwatch: () => void }) {
  const [open, setOpen] = useState(false)
  const ci = ciSummary(r)
  const [owner, name] = r.repo.split('/')
  const missing = r.setup?.missing || []
  return (
    <tbody className="dev-repo" aria-label={r.repo}>
      <tr>
        <td className="dev-main">
          <ChatAbout of={() => devRepoContext(r)} host=".dev-repo" />
          <button type="button" className="dev-fold-toggle" aria-expanded={open} aria-label={`Details of ${r.repo}`} onClick={() => setOpen((o) => !o)}>
            <Hi icon={open ? ChevronDownIcon : ChevronRightIcon} size={13} />
          </button>
          <a href={`https://github.com/${r.repo}`} target="_blank" rel="noreferrer" title={r.repo}><span className="muted">{owner}/</span>{name}</a>
        </td>
        <td data-label="CI"><Status tone={ci.tone}>{ci.label}</Status></td>
        <td data-label="Runners">{runnerSummary(r)}</td>
        <td data-label="AI review">
          <span className="dev-inline">
            {r.setup?.reviewWorkflow && (
              <button type="button" role="switch" aria-checked={r.aiReview === 'on'} aria-label={`AI review on ${r.repo}`}
                className={`switch ${r.aiReview === 'on' ? 'on' : ''}`} disabled={!r.aiReview} onClick={onToggleReview}
                title={r.aiReview === 'off' ? 'Paused: the repo variable AI_REVIEW is off' : 'On: AI_REVIEW is unset'}><span /></button>
            )}
            {missing.length > 0 && <button type="button" className="link-btn inline" onClick={() => setOpen(true)}>{r.setup?.reviewWorkflow ? 'Finish setup' : 'Set up'}</button>}
          </span>
        </td>
        <td className="dev-action"><button type="button" className="btn compact" onClick={onUnwatch} aria-label={`Unwatch ${r.repo}`}>Unwatch</button></td>
      </tr>
      {open && (
        <tr className="dev-repo-details"><td colSpan={5}>
          {r.error && <p className="muted">Could not read it: {r.error}</p>}
          {missing.length > 0 && <SetupMissing repo={r.repo} missing={missing} />}
          {!r.error && (
            <>
              <h3>CI on {r.defaultBranch || 'main'}</h3>
              {r.ci.length === 0 ? <div className="muted dev-none">No workflow runs yet.</div> : r.ci.map((run) => (
                <div className="dev-row" key={run.workflow}>
                  <Dot tone={(RUN_STATE[run.state] || RUN_STATE.neutral).tone} />
                  <a href={run.url} target="_blank" rel="noreferrer" className="dev-grow">{run.workflow}</a>
                  <span className="muted">{(RUN_STATE[run.state] || RUN_STATE.neutral).label}</span>
                  <span className="muted dev-time">{ago(run.createdAt)}</span>
                </div>
              ))}
              {(r.runners.length > 0 || r.runnersError) && <h3>Runners</h3>}
              {r.runnersError && r.runners.length === 0 && <div className="muted dev-none">{r.runnersError}</div>}
              {r.runners.map((runner) => (
                <div className="dev-row" key={runner.name}>
                  <Dot tone={runner.status !== 'online' ? 'failure' : runner.busy ? 'pending' : 'success'} />
                  <span className="dev-grow">{runner.name}</span>
                  <span className="muted">{runner.status !== 'online' ? 'Offline' : runner.busy ? 'Busy' : 'Idle'}</span>
                </div>
              ))}
            </>
          )}
        </td></tr>
      )}
    </tbody>
  )
}

// What a watched repo still needs before AI review works on it, and the one
// command that sets it up (the review-ci-setup skill, run on the dev box).
function SetupMissing({ repo, missing }: { repo: string; missing: string[] }) {
  const command = `/review-ci-setup ${repo}`
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command)
      pushToast('Copied.', 'success', { duration: 2000 })
    } catch {
      pushToast('Could not copy; select the line instead.')
    }
  }
  return (
    <div className="dev-setup">
      <h3>AI review still needs</h3>
      <ul>{missing.map((m) => <li key={m}>{SETUP_MISSING[m] || m}</li>)}</ul>
      <div className="dev-setup-command">
        <code>{command}</code>
        <button type="button" className="btn compact" onClick={copy}>
          <Hi icon={ClipboardDocumentIcon} size={13} /> Copy
        </button>
      </div>
      <p className="muted">Run this in a T3 thread on the dev box.</p>
    </div>
  )
}
