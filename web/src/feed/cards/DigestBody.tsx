import { useState } from 'react'
import IconChevronDown from '@tabler/icons-react/dist/esm/icons/IconChevronDown.mjs'
import { TI } from '../../chat/ui'
import type { DigestLine } from '../types'
import { digestArchiveCue, digestToggleLabel } from '../model'
import type { BodyProps } from './index'

/**
 * The newsletter digest: one line that sums them up, opening into the list (sender,
 * subject, a line of it), each opening the email in Gmail. They are archived once
 * this card is shown (opened, when it folds some away), unless Settings → Feed says
 * not to, and the card says so under its toggle.
 */
export default function DigestBody({ card, onOpened }: BodyProps) {
  const [open, setOpen] = useState(false)
  const lines: DigestLine[] = Array.isArray(card.data.lines) ? card.data.lines : []
  const summary = card.data.summary || card.summary || `${lines.length} newsletters`
  const cue = digestArchiveCue(card.data)
  return (
    <>
      <button type="button" className="feed-digest-toggle" aria-expanded={open} onClick={() => { setOpen(!open); if (!open) onOpened(card) }}>
        <span className="feed-title">{summary}</span>
        <span className="feed-read-cue">{digestToggleLabel(open, lines.length)}<TI icon={IconChevronDown} size={13} className={open ? 'feed-flip' : undefined} /></span>
      </button>
      {cue && <p className="feed-digest-note">{cue}</p>}
      {open && (
        <ul className="feed-digest">
          {lines.map((l) => (
            <li key={l.itemId}>
              <b>{l.from}</b>
              {l.url && /^https:\/\/mail\.google\.com\//i.test(l.url)
                ? <a href={l.url} target="_blank" rel="noopener noreferrer">{l.subject}</a>
                : <span>{l.subject}</span>}
              {l.snippet && <p>{l.snippet}</p>}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
