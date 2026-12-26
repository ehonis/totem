import { useState } from 'react'
import IconNote from '@tabler/icons-react/dist/esm/icons/IconNote.mjs'
import IconCheck from '@tabler/icons-react/dist/esm/icons/IconCheck.mjs'
import { TI } from '../../chat/ui'
import type { WritingData } from '../types'
import type { BodyProps } from '../cards'
import { cleanNote, contextLine, originLabel, pickPrompt, realDraftsLine, tasteOf, writingNotePlaceholder } from './model'
import NoteBox from './NoteBox'

/**
 * A writing context to train: the channel and who it is to, what came in (one of
 * his own messages, or a made-up one), and two drafts to pick from or note on.
 */
export default function WritingBody({ card, onTaste }: BodyProps) {
  const d = card.data as WritingData
  const taste = tasteOf(card)
  const [noting, setNoting] = useState(false)
  const drafts = Array.isArray(d.drafts) ? d.drafts : []
  // Rejects when the save fails, which the page has already shown: a tap lets it go.
  const rate = (kind: 'pick' | 'note', value: unknown) => Promise.resolve(onTaste?.(card, kind, value))
  return (
    <div className="taste">
      <div className="taste-origin">
        <span className="taste-badge ctx">{contextLine(d) || 'Writing'}</span>
        <span className="taste-changed">{originLabel('writing', d)}</span>
      </div>
      {d.scenario && <p className="taste-scenario">{d.scenario}</p>}
      {d.incoming && (
        <div className="taste-in">
          {d.from && <span className="taste-from">{d.from}</span>}
          <p>{d.incoming}</p>
        </div>
      )}
      {realDraftsLine(d) && <p className="taste-tip">{realDraftsLine(d)}</p>}
      {!d.incoming && d.situationLabel && <p className="taste-scenario">{d.situationLabel}.</p>}
      <div className="taste-drafts" role="radiogroup" aria-label="Which would you send?">
        {drafts.map((x) => (
          <button key={x.id} type="button" role="radio" aria-checked={taste.pick === x.id} className={`taste-draft${taste.pick === x.id ? ' on' : ''}`}
            onClick={() => { rate('pick', x.id).catch(() => {}) }}>
            <span className="taste-letter">{taste.pick === x.id ? <TI icon={IconCheck} size={13} /> : x.id.toUpperCase()}</span>
            <span className="taste-text">{x.text}</span>
          </button>
        ))}
      </div>
      {noting && <NoteBox initial={taste.note || ''} placeholder={writingNotePlaceholder(d)} onSave={(t) => rate('note', cleanNote(t))} onClose={() => setNoting(false)} />}
      {!noting && taste.note && <p className="taste-said">“{taste.note}”</p>}
      <div className="taste-acts">
        <span className="taste-hint">{pickPrompt(d, taste)}</span>
        <button type="button" className={noting ? 'on' : ''} aria-label="Add a note" onClick={() => setNoting(!noting)}>
          <TI icon={IconNote} size={16} />Note
        </button>
      </div>
    </div>
  )
}
