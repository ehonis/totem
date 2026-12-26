import { useCallback, useEffect, useRef, useState } from 'react'
import IconArrowLeft from '@tabler/icons-react/dist/esm/icons/IconArrowLeft.mjs'
import IconHeartFilled from '@tabler/icons-react/dist/esm/icons/IconHeartFilled.mjs'
import IconMessageCircle from '@tabler/icons-react/dist/esm/icons/IconMessageCircle.mjs'
import IconSearch from '@tabler/icons-react/dist/esm/icons/IconSearch.mjs'
import { ApiError, AuthError } from '../api'
import { feedCardContext } from '../chat/about/context'
import { chatAboutAuthError, startChatAbout } from '../chat/about/start'
import { TI } from '../chat/ui'
import { pushError } from '../toast'
import { getKept } from './api'
import { SourceLine, usePicture } from './cards/gameParts'
import { dayText, lookOf } from './deck'
import type { FeedCard, KeptFacts, OnThisDayData } from './types'

/** The facts he kept, as small cards: find one by a word, read its story, or start a chat from it. */
export default function KeptShelf({ onBack, onAuthError, onUnkeep }: { onBack: () => void; onAuthError: () => void; onUnkeep: (card: FeedCard) => Promise<void> }) {
  const [q, setQ] = useState('')
  const [kept, setKept] = useState<KeptFacts | null>(null)
  const [error, setError] = useState('')
  const [again, setAgain] = useState(0)
  const asked = useRef(0)
  const back = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const mine = ++asked.current
    const t = window.setTimeout(() => {
      getKept(q.trim()).then(
        (k) => { if (mine === asked.current) { setKept(k); setError('') } },
        (e) => { if (mine !== asked.current) return; if (e instanceof AuthError) onAuthError(); else setError(e instanceof ApiError ? e.message : 'Totem is not answering. Everything you kept is safe.') },
      )
    }, q ? 180 : 0)
    return () => window.clearTimeout(t)
  }, [q, again, onAuthError])
  useEffect(() => () => { asked.current = -1 }, [])
  useEffect(() => { back.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onBack() } }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [onBack])

  const drop = useCallback((card: FeedCard) => {
    onUnkeep(card).then(() => {
      setKept((k) => (k ? { total: k.total - 1, cards: k.cards.filter((c) => c.id !== card.id) } : k))
    }, (e) => { if (e instanceof AuthError) onAuthError(); else pushError('That did not save. It is still kept.') })
  }, [onAuthError, onUnkeep])

  return (
    <section className="kept" aria-label="Kept facts">
      <div className="kept-top">
        <button ref={back} type="button" className="pk-btn" onClick={onBack}><TI icon={IconArrowLeft} size={16} />Back to the deck</button>
        <label className="kept-search">
          <TI icon={IconSearch} size={16} />
          <input type="search" value={q} placeholder="Find a fact you kept" aria-label="Find a fact you kept" onChange={(e) => setQ(e.target.value)} />
        </label>
        <span className="kept-count" role="status">{kept && !error ? (q.trim() ? `${kept.total} found` : `${kept.total} kept`) : ''}</span>
      </div>
      {error ? (
        <div className="pk-card feed-notice" role="alert">
          <strong>Couldn't load what you kept</strong>
          <p>{error}</p>
          <button type="button" className="pk-btn" onClick={() => setAgain((n) => n + 1)}>Try again</button>
        </div>
      ) : !kept ? (
        <div className="kept-grid" aria-busy="true">{[0, 1, 2, 3].map((i) => <div key={i} className="kept-card feed-skel" aria-hidden><div className="feed-skel-line" /><div className="feed-skel-line" /><div className="feed-skel-line short" /></div>)}</div>
      ) : kept.cards.length === 0 ? (
        <div className="feed-notice">
          <strong>{q.trim() ? `Nothing kept matches “${q.trim()}”` : 'Nothing kept yet'}</strong>
          <p>{q.trim() ? 'Search looks at each fact and its story.' : 'Press Keep under a fact and it waits here, story and source included.'}</p>
        </div>
      ) : (
        <div className="kept-grid">{kept.cards.map((c) => <KeptCard key={c.id} card={c} onDrop={drop} />)}</div>
      )}
    </section>
  )
}

function KeptCard({ card, onDrop }: { card: FeedCard; onDrop: (card: FeedCard) => void }) {
  const d = card.data as OnThisDayData
  const [open, setOpen] = useState(false)
  const picture = usePicture(card, d.picture)
  const year = card.type === 'onthisday' ? d.year ?? null : null
  const chat = () => {
    startChatAbout(feedCardContext(card)).catch((e: any) => { if (e instanceof AuthError) chatAboutAuthError(); else pushError(e?.message || 'Could not start that chat') })
  }
  return (
    <article className="kept-card" style={{ '--kind': lookOf(card.type).color } as React.CSSProperties}>
      {picture.url && !picture.failed && <img src={picture.url} alt="" loading="lazy" onLoad={picture.onLoad} onError={picture.onError} />}
      <div className="kept-words">
        {year != null && <b className="kept-year">{year}</b>}
        <h3>{dayText(card.title || d.text, year)}</h3>
        {open && <><p>{d.story}</p><SourceLine source={d.source} creditUrl={d.picture?.creditUrl} /></>}
      </div>
      <div className="kept-acts">
        {d.story && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Less' : 'The story'}</button>}
        <button type="button" onClick={chat}><TI icon={IconMessageCircle} size={15} />Chat</button>
        <button type="button" className="kept-drop" aria-label="Stop keeping this fact" title="Stop keeping this" onClick={() => onDrop(card)}><TI icon={IconHeartFilled} size={16} /></button>
      </div>
    </article>
  )
}
