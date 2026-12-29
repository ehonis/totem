import React, { useEffect, useRef, useState } from 'react'
import type { MessageReaction } from './api'
import { badgeLabel, tapbackBadges, type TapbackBadge } from './format'
import { IconHeartFilled, IconThumbDownFilled, IconThumbUpFilled } from './icons'
import { Picture } from './Picture'

/** The mark inside a badge: Apple's glyphs, the emoji, or the sticker. */
export function TapbackGlyph({ type, emoji, stickerId }: { type: string; emoji?: string | null; stickerId?: number | null }) {
  switch (type) {
    case 'love': return <IconHeartFilled size={14} aria-hidden />
    case 'like': return <IconThumbUpFilled size={13} aria-hidden />
    case 'dislike': return <IconThumbDownFilled size={13} aria-hidden />
    case 'laugh': return <span className="msgs-tb-word is-haha" aria-hidden><span>HA</span><span>HA</span></span>
    case 'emphasize': return <span className="msgs-tb-word is-bang" aria-hidden>!!</span>
    case 'question': return <span className="msgs-tb-word is-q" aria-hidden>?</span>
    case 'sticker': {
      const star = <span className="msgs-tb-emoji" aria-hidden>★</span>
      return stickerId ? <Picture id={stickerId} className="msgs-tb-sticker" alt="" aria-hidden failed={star} /> : star
    }
    default: return <span className="msgs-tb-emoji" aria-hidden>{emoji || '•'}</span>
  }
}

const MAX_SHOWN = 3

/**
 * The tapback badges on a bubble's top corner: one per distinct reaction,
 * overlapping, the owner's in iMessage blue. A click opens who gave each.
 */
export function Tapbacks({ reactions, mine }: { reactions: MessageReaction[]; mine: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const badges = tapbackBadges(reactions)
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false) } }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', key) }
  }, [open])
  if (!badges.length) return null
  const shown = badges.slice(-MAX_SHOWN)
  const more = badges.length - shown.length
  const label = badges.map(badgeLabel).join('; ')
  return (
    <div ref={ref} className={`msgs-tapbacks ${mine ? 'on-mine' : 'on-theirs'}`}>
      <button type="button" className="msgs-tb-stack" onClick={() => setOpen((v) => !v)} aria-label={label} aria-expanded={open} title={label}>
        {shown.map((b, i) => <Badge key={b.key} b={b} z={i} />)}
        {more > 0 && <span className="msgs-tb is-more">+{more}</span>}
      </button>
      {open && (
        <div className="msgs-tb-pop" role="dialog" aria-label="Reactions">
          {badges.flatMap((b) => b.people.map((p, i) => (
            <div className="msgs-tb-row" key={`${b.key}-${i}`}>
              <span className={`msgs-tb ${b.mine && p === 'You' ? 'is-mine' : ''}`}><TapbackGlyph type={b.type} emoji={b.emoji} stickerId={b.stickerId} /></span>
              <span>{p}</span>
            </div>
          )))}
        </div>
      )}
    </div>
  )
}

function Badge({ b, z }: { b: TapbackBadge; z: number }) {
  return (
    <span className={`msgs-tb ${b.mine ? 'is-mine' : ''} ${b.type === 'emoji' || b.type === 'sticker' ? 'is-emoji' : ''}`} style={{ zIndex: z + 1 }}>
      <TapbackGlyph type={b.type} emoji={b.emoji} stickerId={b.stickerId} />
      {b.people.length > 1 && <span className="msgs-tb-count">{b.people.length}</span>}
    </span>
  )
}
