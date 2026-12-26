import type { AlsoOn as AlsoOnLink, FeedCard } from '../types'

/** "Also on YouTube": the same story from another source, a link on this card rather than a second card. */
export default function AlsoOn({ card, onOpened }: { card: FeedCard; onOpened: (card: FeedCard) => void }) {
  const links: AlsoOnLink[] = Array.isArray(card.data.alsoOn) ? card.data.alsoOn.filter((a) => a && /^https?:\/\//i.test(a.url)) : []
  if (!links.length) return null
  return (
    <div className="feed-also">
      Also on{' '}
      {links.map((a, i) => (
        <span key={a.url}>
          {i > 0 && (i === links.length - 1 ? ' and ' : ', ')}
          <a href={a.url} target="_blank" rel="noopener noreferrer" onClick={() => onOpened(card)}>{a.platform}</a>
        </span>
      ))}
    </div>
  )
}
