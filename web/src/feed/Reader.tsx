import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import IconX from '@tabler/icons-react/dist/esm/icons/IconX.mjs'
import IconExternalLink from '@tabler/icons-react/dist/esm/icons/IconExternalLink.mjs'
import { AuthError } from '../api'
import { TI } from '../chat/ui'
import { getReader } from './api'
import type { FeedCard, ReaderDoc } from './types'

/**
 * The in-app reader: the page's text as the bridge extracted it (feed/reader.ts),
 * with the card's summary while it loads. Reaching the end is the "read to the
 * end" signal. The site itself is a deliberate tap away.
 */
export default function Reader({ card, onClose, onReadEnd, onAuthError }: {
  card: FeedCard
  onClose: () => void
  onReadEnd: (card: FeedCard) => void
  onAuthError: () => void
}) {
  const [doc, setDoc] = useState<ReaderDoc | null>(null)
  const [error, setError] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const ended = useRef(false)
  const closeBtn = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    let live = true
    getReader(card.id)
      .then((d) => { if (live) setDoc(d) })
      .catch((e) => { if (!live) return; if (e instanceof AuthError) onAuthError(); else setError(e?.message || String(e)) })
    return () => { live = false }
  }, [card.id, onAuthError])

  useEffect(() => {
    closeBtn.current?.focus()
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose() } }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [onClose])

  const onScroll = () => {
    const el = scroller.current
    if (!el || ended.current || !doc) return
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 80) { ended.current = true; onReadEnd(card) }
  }

  // A page short enough to fit is read the moment it is shown.
  useEffect(() => {
    if (!doc) return
    const el = scroller.current
    if (el && el.scrollHeight <= el.clientHeight + 80 && !ended.current) { ended.current = true; onReadEnd(card) }
  }, [doc, card, onReadEnd])

  return createPortal(
    <div className="feed-reader-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="feed-reader" role="dialog" aria-modal="true" aria-label={card.title || 'Reader'}>
        <div className="feed-reader-bar">
          <span className="feed-reader-site">{doc?.site || card.data.site || ''}{doc ? ` · ${doc.minutes} min` : ''}</span>
          <div className="feed-reader-tools">
            {card.url && /^https?:\/\//i.test(card.url) && (
              <a href={card.url} target="_blank" rel="noopener noreferrer" className="feed-open"><TI icon={IconExternalLink} size={14} />Open site</a>
            )}
            <button ref={closeBtn} type="button" className="feed-icon-btn" aria-label="Close reader" onClick={onClose}><TI icon={IconX} size={18} /></button>
          </div>
        </div>
        <div className="feed-reader-body" ref={scroller} onScroll={onScroll}>
          <h1>{doc?.title || card.title}</h1>
          {!doc && !error && (
            <>
              {card.summary && <p className="feed-reader-lede">{card.summary}</p>}
              <p className="feed-muted" aria-busy>Loading the page…</p>
            </>
          )}
          {error && (
            <>
              {card.summary && <p className="feed-reader-lede">{card.summary}</p>}
              <p className="feed-error">{error}</p>
            </>
          )}
          {doc?.blocks.map((b, i) => (b.kind === 'h' ? <h2 key={i}>{b.text}</h2> : b.kind === 'li' ? <p key={i} className="feed-li">• {b.text}</p> : <p key={i}>{b.text}</p>))}
          {doc && doc.blocks.length === 0 && <p className="feed-muted">This page has no text the reader could find. Open the site to read it.</p>}
        </div>
      </div>
    </div>,
    document.body,
  )
}
