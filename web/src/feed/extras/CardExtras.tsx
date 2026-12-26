import { useState } from 'react'
import IconBolt from '@tabler/icons-react/dist/esm/icons/IconBolt.mjs'
import IconListDetails from '@tabler/icons-react/dist/esm/icons/IconListDetails.mjs'
import { ApiError, AuthError } from '../../api'
import { TI } from '../../chat/ui'
import { pushError } from '../../toast'
import type { CardExtras as Extras, FeedCard } from '../types'
import { collapseCard, explainCard } from './api'
import { COLLAPSE_LABEL, EXPLAIN_LABEL, extraErrorText, extrasOf, showsExtras } from './model'
import './extras.css'

interface Props {
  card: FeedCard
  onExtras: (card: FeedCard, extras: Extras) => void
  onAuthError?: () => void
}

/**
 * Under a card's body: "Explain like I'm busy" (one paragraph) and, on a long post,
 * thread, read or video, "3 key points". Each is asked once, on a tap, and kept on
 * the card; neither spends a refresh (docs/feed.md → Extras).
 */
export default function CardExtras({ card, onExtras, onAuthError }: Props) {
  const x = extrasOf(card)
  const [busy, setBusy] = useState<null | 'explain' | 'collapse'>(null)
  if (!showsExtras(x)) return null

  const ask = async (kind: 'explain' | 'collapse') => {
    if (busy) return
    setBusy(kind)
    try {
      onExtras(card, await (kind === 'explain' ? explainCard(card.id) : collapseCard(card.id)))
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError?.()
      else pushError(extraErrorText(e instanceof ApiError ? e.code : undefined, e?.message || String(e)))
    } finally {
      setBusy(null)
    }
  }

  const offerExplain = x.offers.explain && !x.explain
  const offerCollapse = x.offers.collapse && !x.points?.length
  return (
    <div className="feed-x" data-feed-extras>
      {x.points && x.points.length > 0 && (
        <ol className="feed-x-points" aria-label="Key points">
          {x.points.map((p, i) => <li key={i}>{p}</li>)}
        </ol>
      )}
      {x.explain && <p className="feed-x-explain">{x.explain}</p>}
      {(offerExplain || offerCollapse) && (
        <div className="feed-x-row">
          {offerCollapse && (
            <button type="button" className="feed-x-btn" disabled={Boolean(busy)} onClick={() => void ask('collapse')}>
              <TI icon={IconListDetails} size={14} />{busy === 'collapse' ? 'Reading…' : COLLAPSE_LABEL}
            </button>
          )}
          {offerExplain && (
            <button type="button" className="feed-x-btn" disabled={Boolean(busy)} onClick={() => void ask('explain')}>
              <TI icon={IconBolt} size={14} />{busy === 'explain' ? 'Thinking…' : EXPLAIN_LABEL}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
