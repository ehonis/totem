import React, { useState } from 'react'
// The Totems page's stylesheets, where the chat's import of that page used to put
// them: the chat draws this picker without loading the page (page-css.ts, pages.ts).
import '../components/TotemsView?page-css'
import { TotemIcon } from './shared'

/** Pick totems for a group chat. Only agent totems can talk. */
export function GroupPicker({ jobs, initial = [], title: heading = 'New group chat', action = 'Start group chat', named = false, allowEmpty = false, onCancel, onDone }: { jobs: any[]; initial?: string[]; title?: string; action?: string; named?: boolean; allowEmpty?: boolean; onCancel: () => void; onDone: (ids: string[], name: string) => Promise<void> | void }) {
  const askable = jobs.filter((j) => !j.runner && !j.skillId && String(j.prompt || '').trim())
  const [picked, setPicked] = useState<string[]>(initial)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  return (
    <div className="tm-group-pick">
      <div className="tm-group-pick-head">
        <strong>{heading}</strong>
        <span>The chat’s agent hosts it: it asks the totems you pick and pulls their answers together. Say “@name” to talk to one directly.</span>
      </div>
      {!askable.length && <p className="tm-empty-line">No agent totems yet. Make one first; built-in jobs can’t talk.</p>}
      {askable.length > 0 && (
        <div className="tm-group-list">
          {askable.map((j) => (
            <label key={j.id} className={`tm-group-opt${picked.includes(j.id) ? ' on' : ''}`}>
              <input type="checkbox" checked={picked.includes(j.id)} onChange={() => toggle(j.id)} />
              <span className="tm-icon sm"><TotemIcon name={j.iconName} size={14} /></span>
              <span className="tm-group-opt-text"><span>{j.name}</span>{j.description && <span>{j.description}</span>}</span>
            </label>
          ))}
        </div>
      )}
      {named && askable.length > 0 && <input className="tm-group-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional), e.g. Weekly planning" aria-label="Group chat name" />}
      <div className="tm-group-actions">
        <button type="button" className="btn compact ghost" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn compact primary" disabled={(!picked.length && !allowEmpty) || busy} onClick={async () => { setBusy(true); try { await onDone(picked, name.trim()) } finally { setBusy(false) } }}>{busy ? 'Working…' : action}</button>
      </div>
    </div>
  )
}
