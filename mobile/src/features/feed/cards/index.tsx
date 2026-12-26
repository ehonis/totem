// The app's card renderers, one file per card type (feed/cards/ on the bridge
// registers the types; the web's twins are web/src/feed/cards/). A new type adds
// its file here and a line in BODIES, plus its name in CARD_TYPE_NAMES
// (lib/feed/types.ts, the web's copy); a type with no renderer draws as a post.
import type React from 'react'
import { cardKind } from '../../../lib/feed/model'
import type { FeedCard, GameAnswer, KnownCardType } from '../../../lib/feed/types'
import type { NavTarget } from '../../../shell/routes'
import FactBody from './FactBody'
import YouBody from './YouBody'
import QuizBody from './QuizBody'
import GuessBody from './GuessBody'
import DuelBody from './DuelBody'
import SpotBody from './SpotBody'
import PostBody from './PostBody'
import ReadBody from './ReadBody'
import RoundupBody from './RoundupBody'
import VideoBody from './VideoBody'
import WildcardBody from './WildcardBody'
import DesignBody from './taste/DesignBody'
import WritingBody from './taste/WritingBody'
import TrendingBody from './TrendingBody'
import DigestBody from './DigestBody'

export interface BodyProps {
  card: FeedCard
  onRead: (card: FeedCard) => void
  onOpened: (card: FeedCard) => void
  /** Opens the chips; a body's own tap targets pass it on so a long press anywhere on the card works. */
  onMenu: () => void
  /** Say something on a taste card (design, writing): POST /api/feed/cards/:id/taste. */
  onTaste?: (card: FeedCard, kind: 'verdict' | 'pick' | 'note' | 'region', value: unknown) => Promise<void> | void
  /** A deck card's own top line (its kind), which it places itself; in another colour on a fact's back. */
  head: (color?: string) => React.ReactNode
  /** The card on screen, not the one above or below it. */
  active: boolean
  /** Something is over the deck: the reader, a wrap, another page. */
  covered: boolean
  dayKey: string
  onWatchedHalf: (card: FeedCard) => void
  /** Scored by the bridge; the first answer counts. Rejects when it was not counted. */
  onAnswer: (card: FeedCard, answer: GameAnswer) => Promise<void>
  /** Turned over for the first time. */
  onTurned: (card: FeedCard) => void
  onPage: (page: NavTarget) => void
}

const BODIES: Record<KnownCardType, React.ComponentType<BodyProps>> = {
  post: PostBody,
  read: ReadBody,
  video: VideoBody,
  roundup: RoundupBody,
  wildcard: WildcardBody,
  design: DesignBody,
  writing: WritingBody,
  trending: TrendingBody,
  digest: DigestBody,
  fact: FactBody,
  onthisday: FactBody,
  you: YouBody,
  quiz: QuizBody,
  guess: GuessBody,
  duel: DuelBody,
  spot: SpotBody,
}

export const bodyFor = (type: string) => BODIES[cardKind(type)]
