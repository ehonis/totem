import React from 'react'
import type { DevHealth, DevRepo } from '../api'
import { failures } from './attention'
import { ago, Dot } from './Status'
import './dev.css'

// What is broken right now, first on the Dev tab and only there while something is.
export default function FailingCard({ repos, health }: { repos: DevRepo[]; health?: DevHealth[] }) {
  const list = failures(repos, health)
  if (!list.length) return null
  return (
    <section className="card dev-card dev-failing" aria-labelledby="dev-failing-title">
      <div className="dev-card-head">
        <h2 id="dev-failing-title">Failing now</h2>
        <span className="muted dev-count">{list.length}</span>
      </div>
      <ul className="dev-failing-list">
        {list.map((f) => (
          <li className="dev-row" key={f.key}>
            <Dot tone="failure" />
            <span className="dev-grow" title={`${f.where}: ${f.what}`}><span className="muted">{f.where}</span> {f.url ? <a href={f.url} target="_blank" rel="noreferrer">{f.what}</a> : f.what}</span>
            <span className="muted dev-time">{ago(f.at)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
