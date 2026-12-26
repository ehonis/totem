import type { TrendingLine } from '../types'
import type { BodyProps } from './index'

const stars = (n: number | null) => (n == null ? null : n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n))

/** GitHub trending in the owner's stack: a few new repositories, each linked, with stars and language. */
export default function TrendingBody({ card, onOpened }: BodyProps) {
  const lines: TrendingLine[] = Array.isArray(card.data.lines) ? card.data.lines : []
  return (
    <ul className="feed-repos">
      {lines.map((l) => (
        <li key={l.itemId}>
          <div className="feed-repo-head">
            {l.url && /^https:\/\/github\.com\//i.test(l.url)
              ? <a href={l.url} target="_blank" rel="noopener noreferrer" onClick={() => onOpened(card)}>{l.name}</a>
              : <span>{l.name}</span>}
            <span className="feed-repo-meta">{[l.language, stars(l.stars) && `★ ${stars(l.stars)}`].filter(Boolean).join(' · ')}</span>
          </div>
          {l.description && <p>{l.description}</p>}
        </li>
      ))}
    </ul>
  )
}
