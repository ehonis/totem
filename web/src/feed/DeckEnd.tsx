import IconHeartFilled from '@tabler/icons-react/dist/esm/icons/IconHeartFilled.mjs'
import IconRefresh from '@tabler/icons-react/dist/esm/icons/IconRefresh.mjs'
import { TI } from '../chat/ui'
import { dayText, deckLines, isFact, isGame, lookOf } from './deck'
import { endCard, liveStats } from './model'
import { answeredLine } from './stageInput'
import type { FeedCard, FeedState } from './types'

/** How many of today's kept facts, and of the games he missed, the end card shows. */
const HERE = 3

/**
 * The last card: today's score set large, the best run, what he learned and kept, and
 * one line about tomorrow. Another round costs a refresh and says so; games he passed
 * over are offered once, never counted against him.
 */
export default function DeckEnd({ state, cards, busy, onRound, onKept, onMove }: {
  state: FeedState; cards: FeedCard[]; busy: boolean; onRound: () => void; onKept: () => void; onMove: (i: number) => void
}) {
  const end = endCard(liveStats(state), state.refreshes, state.nextEditionAt)
  const deck = state.deck
  const lines = deck ? deckLines(deck) : null
  const kept = cards.filter((c) => isFact(c.type) && c.liked)
  const missed = cards.filter((c) => isGame(c.type) && c.data.result && !c.data.result.right)
  const skipped = cards.findIndex((c) => isGame(c.type) && !c.data.result)
  const left = deck ? deck.games.total - deck.games.played : 0
  return (
    <section className="deck-end" aria-label="End of today's feed" data-deck-end tabIndex={-1}>
      <div className="deck-end-score">
        {deck?.games.played ? (
          <p className="deck-score"><b>{deck.games.right}</b> <span>of {deck.games.played} right today</span></p>
        ) : deck?.learned.today ? (
          <p className="deck-score"><b>{deck.learned.today}</b> <span>{deck.learned.today === 1 ? 'fact' : 'facts'} learned today</span></p>
        ) : null}
        <h2>{end.title}</h2>
        <p>{end.line}</p>
      </div>
      <div className="deck-end-side">
        <ul className="deck-end-lines">
          {lines?.run && <li>{lines.run}</li>}
          {lines?.learned && (!!deck?.games.played || !deck?.learned.today) && <li>{lines.learned}</li>}
          {left > 0 && skipped >= 0 && <li><button type="button" onClick={() => onMove(skipped)}>{left === 1 ? 'One game' : `${left} games`} still to play</button></li>}
        </ul>
        {missed.length > 0 && (
          <div className="deck-end-list">
            <h3>The ones you missed</h3>
            {missed.slice(0, HERE).map((c) => <Mini key={c.id} card={c} text={answeredLine(c)} onOpen={() => onMove(cards.indexOf(c))} />)}
          </div>
        )}
        {deck && deck.kept > 0 && (
          <div className="deck-end-list">
            {kept.length > 0 && <h3>Kept today</h3>}
            {kept.slice(0, HERE).map((c) => <Mini key={c.id} card={c} text={dayText(c.title, c.data.year)} onOpen={() => onMove(cards.indexOf(c))} />)}
            <button type="button" className="deck-end-all" onClick={onKept}><TI icon={IconHeartFilled} size={15} />All {deck.kept} kept</button>
          </div>
        )}
        <div className="deck-end-foot">
          {lines?.next && <p className="deck-tomorrow">{lines.next}</p>}
          <button type="button" className="deck-next" disabled={!end.canRefresh || busy} onClick={onRound}>
            <TI icon={IconRefresh} size={17} />{busy ? 'Dealing…' : 'Another round'}
          </button>
          <p className="deck-end-small">{end.canRefresh ? `Uses one refresh, ${state.refreshes.left} left today.` : 'No refreshes left.'}{lines?.next ? '' : ` ${end.next}.`}</p>
        </div>
      </div>
    </section>
  )
}

/** One card of today's, small enough for a line: opens it on the stage. */
const Mini = ({ card, text, onOpen }: { card: FeedCard; text: string; onOpen: () => void }) => (
  <button type="button" className="deck-mini" style={{ '--kind': lookOf(card.type).color } as React.CSSProperties} title={text} onClick={onOpen}>{text}</button>
)
