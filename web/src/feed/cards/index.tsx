// The web's card renderers, one file per card type (feed/cards/ on the bridge
// registers the types). A new type adds its file here and a line in BODIES, plus
// its name in CARD_TYPE_NAMES (../types.ts); a type with no renderer draws as a post.
import type React from 'react'
import { cardKind } from '../model'
import type { FeedCard, GameAnswer, KnownCardType } from '../types'
import PostBody from './PostBody'
import ReadBody from './ReadBody'
import RoundupBody from './RoundupBody'
import VideoBody from './VideoBody'
import WildcardBody from './WildcardBody'
import DesignBody from '../taste/DesignBody'
import WritingBody from '../taste/WritingBody'
import TrendingBody from './TrendingBody'
import DigestBody from './DigestBody'
import FactBody from './FactBody'
import YouBody from './YouBody'
import QuizBody from './QuizBody'
import GuessBody from './GuessBody'
import DuelBody from './DuelBody'
import SpotBody from './SpotBody'

export interface BodyProps {
  card: FeedCard
  /** Open the in-app reader (a read card). */
  onRead: (card: FeedCard) => void
  /** Note a deliberate open: a link tapped, the player started. */
  onOpened: (card: FeedCard) => void
  /** The player has been on for past half the video. */
  onWatchedHalf: (card: FeedCard) => void
  /** Say something on a taste card (design, writing): POST /api/feed/cards/:id/taste. */
  onTaste?: (card: FeedCard, kind: 'verdict' | 'pick' | 'note' | 'region', value: unknown) => Promise<void> | void
  /** A deck card's own top line (its kind): each of its sides carries it. */
  head?: React.ReactNode
  /** This card is the one on the stage: only it plays, and only it takes keys. */
  active: boolean
  /** Something fills the page over it (the reader, a wrap): nothing on it plays on underneath. */
  covered?: boolean
  /** The Feed's day, for "302 years ago today". */
  dayKey: string
  /** Lock in a game's answer. Rejects when it did not reach the bridge, so the card stays playable. */
  onAnswer: (card: FeedCard, answer: GameAnswer) => Promise<void>
  /** A fact was turned over. */
  onTurned: (card: FeedCard) => void
  /** On to the next card. */
  onNext: () => void
  /** Open a page of the dashboard ("/chat"). */
  onPage: (path: string) => void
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
