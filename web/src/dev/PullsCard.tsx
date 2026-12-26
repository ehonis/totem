import React, { useState } from 'react'
import { requestDevReview, type DevPull, type DevRepo } from '../api'
import { pushToast } from '../toast'
import { WarnIcon } from '../icons'
import { CHECKS, openPulls, REVIEW } from './attention'
import { repoMarks } from './issues'
import { Status } from './Status'
import './dev.css'

// Every open pull request in the watched repos, in one table: the ones that fail first.
const PAGE = 10

export default function PullsCard({ repos, onAuth }: { repos: DevRepo[]; onAuth: (e: unknown) => boolean }) {
  const [shown, setShown] = useState(PAGE)
  const [queued, setQueued] = useState<Set<string>>(new Set())
  if (!repos.length) return null
  const pulls = openPulls(repos)
  const marks = repoMarks(repos.map((r) => r.repo))
  const unread = repos.filter((r) => r.error)
  const keyOf = (repo: string, pr: DevPull) => `${repo}#${pr.number}`
  const unqueue = (key: string) => setQueued((q) => { const next = new Set(q); next.delete(key); return next })

  // "Queued" for a few seconds; the run itself shows on the next refresh.
  const review = async (repo: string, pr: DevPull) => {
    const key = keyOf(repo, pr)
    setQueued((q) => new Set(q).add(key))
    try {
      await requestDevReview(repo, pr.number)
      setTimeout(() => unqueue(key), 5000)
    } catch (e: any) {
      unqueue(key)
      if (!onAuth(e)) pushToast(`Could not start a review of #${pr.number}: ${e.message}`)
    }
  }

  return (
    <section className="card dev-card" aria-labelledby="dev-pulls-title">
      <div className="dev-card-head">
        <h2 id="dev-pulls-title">Open pull requests</h2>
        <span className="muted dev-count">{pulls.length || ''}</span>
      </div>
      {unread.map((r) => <div key={r.repo} className="muted inline-warn dev-warn"><WarnIcon /> Could not read {r.repo}: {r.error}</div>)}
      {pulls.length === 0 ? (unread.length < repos.length && <div className="muted dev-none">None open.</div>) : (
        <div className="dev-table-wrap">
          <table className="dev-table dev-pulls" aria-label="Open pull requests">
            <colgroup><col /><col className="c-state" /><col className="c-state" /><col className="c-state" /><col className="c-action" /></colgroup>
            <thead><tr><th>Pull request</th><th>Checks</th><th>Claude review</th><th>Codex review</th><th><span className="sr-only">Review now</span></th></tr></thead>
            <tbody>
              {pulls.slice(0, shown).map(({ repo: r, pr }) => {
                const key = keyOf(r.repo, pr)
                const claude = <Status tone={REVIEW[pr.claude].tone}>{REVIEW[pr.claude].label}</Status>
                return (
                  <tr key={key}>
                    <td className="dev-main">
                      <a href={pr.url} target="_blank" rel="noreferrer" title={pr.title}>
                        <span className="muted">{marks.get(r.repo)} #{pr.number}</span> {pr.title}
                      </a>
                      {pr.draft && <span className="muted"> Draft</span>}
                    </td>
                    <td data-label="Checks"><Status tone={CHECKS[pr.checks].tone}>{CHECKS[pr.checks].label}</Status></td>
                    <td data-label="Claude">{pr.claudeUrl ? <a href={pr.claudeUrl} target="_blank" rel="noreferrer">{claude}</a> : claude}</td>
                    <td data-label="Codex"><Status tone={pr.codex ? 'success' : 'neutral'}>{pr.codex ? 'Done' : 'None'}</Status></td>
                    <td className="dev-action">
                      {r.setup?.reviewWorkflow && (
                        <button type="button" className="btn compact" disabled={queued.has(key)} onClick={() => review(r.repo, pr)}
                          aria-label={`Review ${marks.get(r.repo)} #${pr.number}`}
                          title="Run the Claude review now, even with AI review off">{queued.has(key) ? 'Queued' : 'Review'}</button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {pulls.length > shown && (
        <button type="button" className="btn compact dev-more" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, pulls.length - shown)} more{pulls.length - shown > PAGE && ` of ${pulls.length - shown}`}
        </button>
      )}
    </section>
  )
}
