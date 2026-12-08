import { useEffect, useRef } from 'react'
import { folderQuestion, type NewFolder } from './destinationRows'
import type { Project } from './types'
import { TI } from './ui'
import { IconFolderPlus } from './icons'

/**
 * The `$` menu's "New folder …" row once picked: it asks before anything is made,
 * naming the folder and where it goes, with the name still editable for a typo.
 * Enter creates, Escape (the composer's dismiss) cancels. A name some place
 * already has offers that place instead of a second one.
 */
export default function NewFolderConfirm({ d, name, onName, existing, busy = false, held, onCreate, onCancel }: {
  d: NewFolder
  name: string
  onName: (name: string) => void
  existing?: Project
  /** Create is under way: the name and Cancel hold still until the folder lands or is refused. */
  busy?: boolean
  /** Why it cannot go yet (files still uploading). */
  held: string
  onCreate: () => void
  onCancel: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus(); input.current?.select() }, [])
  const { question, action, label, ready } = folderQuestion(d, name, existing, held)
  return (
    <div className="vc-newfolder" role="group" aria-label={question}>
      <span className="vc-cmd-icon"><TI icon={IconFolderPlus} size={16} /></span>
      <div className="vc-newfolder-body">
        <div className="vc-newfolder-q">{question}</div>
        <div className="vc-newfolder-row">
          <input ref={input} className="vc-newfolder-name" value={name} maxLength={80} aria-label={label}
            enterKeyHint="done" autoComplete="off" spellCheck={false} readOnly={busy} aria-busy={busy}
            onChange={(e) => onName(e.target.value)}
            onKeyDown={(e) => {
              // Safari commits an IME word with an Enter whose isComposing is false but keyCode 229.
              if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return
              e.preventDefault()
              if (ready) onCreate()
            }} />
          <span className="vc-newfolder-actions">
            <button type="button" className="vc-btn sm ghost" disabled={busy} onClick={onCancel}>Cancel</button>
            <button type="button" className="vc-btn sm primary" disabled={!ready} title={held || undefined} onClick={onCreate}>
              {action}
            </button>
          </span>
        </div>
        {held && <div className="vc-cmd-desc">{held}</div>}
      </div>
    </div>
  )
}
