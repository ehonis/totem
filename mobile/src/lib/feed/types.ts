// The Feed's answers (feed/http.ts), one copy for the web and the iPhone app:
// mirrored byte for byte to mobile/src/lib/feed/types.ts
// (mobile/src/features/feed/shared.test.ts checks it). Extend, never rename.

/**
 * Every card type the bridge registers (feed/cards/). A new type adds its name
 * here and a renderer on each client (web/src/feed/cards/,
 * mobile/src/features/feed/cards/); a type a client does not know is drawn as a post.
 */
export const CARD_TYPE_NAMES = ['post', 'read', 'video', 'roundup', 'wildcard', 'design', 'writing', 'trending', 'digest', 'fact', 'quiz', 'guess', 'duel', 'spot', 'onthisday', 'you'] as const
export type KnownCardType = (typeof CARD_TYPE_NAMES)[number]

export type ChipKind = 'less_topic' | 'too_long' | 'already_knew'

export type SignalKind =
  | 'like' | 'unlike' | 'dislike' | 'undislike'
  | ChipKind
  | 'seen' | 'opened' | 'turned' | 'read_end' | 'watched_half' | 'dwell' | 'reroll'

export interface PostData { text?: string; handle?: string | null; platform?: string | null }
export interface ReadData { site?: string | null; minutes?: number | null; points?: number | null; discussion?: string | null }
export interface VideoData { provider?: 'youtube'; videoId?: string | null; channel?: string | null; durationSec?: number | null; worthFrom?: number | null }
export interface RoundupLine { itemId: string; outlet: string | null; title: string; url: string | null }
export interface RoundupData { label?: string; lines?: RoundupLine[]; icon?: string; discovery?: boolean; coverItem?: string }
/** The same story seen on another platform (feed/sources/dedupe.ts): a link on this card, never a second card. */
export interface AlsoOn { platform: string; url: string }
export interface TrendingLine { itemId: string; name: string; description: string | null; url: string | null; stars: number | null; language: string | null }
export interface TrendingData { label?: string; lines?: TrendingLine[] }
export interface DigestLine { itemId: string; from: string; subject: string; snippet: string | null; url: string | null; messageId: string | null; archivable?: boolean }
export interface DigestData { label?: string; summary?: string; lines?: DigestLine[]; archives?: boolean }

/** How much of a day is fun and how much is news (Settings → Feed). */
export type FeedMix = 'fun' | 'balanced' | 'news'

/** Where a card's facts come from: always a page he can open. */
export interface DeckSource {
  label: string
  /** Null while a game is unanswered: the link names the answer. */
  url: string | null
  /** "CC BY-SA 4.0" on Wikipedia's words, shown beside the link. */
  license: string | null
  /** The words were changed from the source's. */
  adapted?: boolean
}
/** A picture behind GET /api/feed/cards/:id/picture (never the site's own address). */
export interface DeckPicture {
  width: number
  height: number
  /** For a screen reader. It never names what an unanswered `spot` shows. */
  alt: string
  /** The file's page, where its author and licence are. Null while a game is unanswered. */
  creditUrl: string | null
}
/** One surprising fact. `title` is the fact; `text` is what an older app draws under it. */
export interface FactData { text?: string; site?: string; story?: string | null; source?: DeckSource; picture?: DeckPicture | null }
export interface OnThisDayData extends FactData { year?: number }
/** A line from his own data. `page` is a dashboard route ("/chat"). */
export interface YouData { text?: string; site?: string; page?: string; pageLabel?: string }

/** What every game holds. Its answer is not here until it is answered: see GameResult. */
export interface GameData {
  text?: string
  site?: string
  question?: string
  /** The sentence the question is about, with the answer taken out of it ("_____"). */
  prompt?: string | null
  /** The day he first saw this fact, on a question that comes back ("You learned this last week"). */
  learnedOn?: string | null
  source?: DeckSource
  picture?: DeckPicture | null
  /** Null until he answers; then the same on every device. */
  result?: GameResult | null
}
export interface QuizData extends GameData { options?: string[] }
export interface GuessData extends GameData {
  min?: number; max?: number; step?: number
  /** "m", "%", "year"… `year` is drawn without a unit or a thousands comma. */
  unit?: string
}
export interface DuelData extends GameData { options?: { label: string; note: string | null }[] }
export interface SpotData extends GameData {
  options?: string[]
  /** How far in the picture starts and each step out, widest last: [5, 2.5, 1]. */
  zoom?: number[]
  /** Where to zoom, 0–1 across and down. */
  focus?: { x: number; y: number }
}
/** POST /api/feed/cards/:id/answer: `choice` for quiz, duel and spot (with the zoom step), `value` for guess. */
export interface GameAnswer { choice?: number; value?: number; zoom?: number }
export interface GameResult {
  answer: GameAnswer
  right: boolean
  points: number
  /** The right option (quiz, duel, spot) or the real value (guess). */
  truth: { choice?: number; value?: number }
  /** One or two sentences: what is true, and why. */
  why: string
  /** Each side's value on a duel, in the options' order. */
  values?: string[]
  at: number
}

/** The day's deck on GET /api/feed, for the page and its end card. */
export interface DeckState {
  mix: FeedMix
  /** The card he was on when he last stopped, on whichever device. */
  place: string | null
  games: { total: number; played: number; right: number; points: number }
  /** Right answers in a row: now, and the most ever. */
  run: { now: number; best: number }
  /** Facts turned over or kept, and games answered. */
  learned: { today: number; total: number }
  kept: number
  /** One line to look forward to, or null. */
  next: string | null
}
/** GET /api/feed/kept?q=: the facts he liked, newest first. */
export interface KeptFacts { total: number; cards: FeedCard[] }

/** What the owner said on a taste card (POST /api/feed/cards/:id/taste). */
export interface TasteState {
  verdict: 'up' | 'down' | null
  pick: 'a' | 'b' | null
  note: string | null
  /** Spots tapped on a design's picture, 0–1 across and down. */
  regions: { x: number; y: number; note: string | null }[]
}
/** A design card: a real example found on the web, or a variation Totem made (labelled). */
export interface DesignData {
  tasteId?: string; origin?: 'real' | 'generated'; image?: string; width?: number | null; height?: number | null
  title?: string; site?: string | null; pageUrl?: string | null; notice?: string | null; changed?: string | null
  taste?: TasteState
}
/** A writing card: one channel, one audience, two drafts. */
export interface WritingData {
  tasteId?: string; origin?: 'real' | 'generated'
  channel?: 'imessage' | 'teams' | 'email'; audience?: 'friend_family' | 'colleague' | 'manager' | 'client'
  situation?: string | null; situationLabel?: string | null; from?: string | null
  /** What he received: his own message (real), or an invented one. */
  incoming?: string | null; scenario?: string | null
  drafts?: { id: 'a' | 'b'; text: string }[]
  /** What the variant does differently; `variant` names its letter once he has picked. */
  differs?: string | null; variant?: 'a' | 'b' | null
  taste?: TasteState
}
export interface TasteSettings { enabled: boolean }

export interface FeedCard {
  id: string
  /** A name from CARD_TYPE_NAMES, or one a newer bridge added. */
  type: string
  title: string | null
  summary: string | null
  summarizing?: boolean
  /** The Curator's one line on why this card is here. */
  reason: string | null
  url: string | null
  author: string | null
  source: { id: string; label: string } | null
  publishedAt: number | null
  data: Record<string, any>
  liked: boolean
  disliked: boolean
  chips: ChipKind[]
  opened: boolean
  /** The card's extras (feed/extras/): what it offers and what was already asked of it. */
  extras?: CardExtras
}

/** Explain, the three key points and the owner's saves on one card (docs/feed.md → Extras). */
export interface CardExtras {
  offers: { explain: boolean; collapse: boolean }
  explain: string | null
  points: string[] | null
  saved: { memory: boolean; task: boolean }
}

export interface FeedEdition {
  id: string
  kind: 'edition' | 'refresh' | 'prompt'
  prompt: string | null
  curated: boolean
  createdAt: number
  cards: FeedCard[]
}

export interface FeedRefreshes { perDay: number; used: number; left: number; nextReset: number }

export interface FeedStats { cards: number; liked: number; minutes: number }

export interface FeedPrompt { id: string; text: string }

/** GET /api/feed: everything the page draws. */
export interface FeedState {
  enabled: boolean
  dayKey: string
  nextEditionAt: number
  refreshes: FeedRefreshes
  /** A refreshes-per-day change waiting for its day. */
  pending: { perDay: number; from: string } | null
  editions: FeedEdition[]
  prompts: FeedPrompt[]
  stats: FeedStats
  building: boolean
  summarizing?: boolean
  briefRetryAt?: number | null
  /** Absent on an older bridge. */
  deck?: DeckState
}

export interface FeedSettings { enabled: boolean; refreshesPerDay: number; pending: { perDay: number; from: string } | null; mix?: FeedMix }

export interface FeedProfile { text: string; by: 'owner' | 'curator' | null; at: number | null }

export interface CardState { id: string; liked: boolean; disliked: boolean; chips: ChipKind[]; opened: boolean }

export interface ReaderDoc {
  title: string
  site: string
  url: string
  blocks: { kind: 'h' | 'p' | 'li'; text: string }[]
  minutes: number
}

/** GET /api/feed/sources (feed/sources/http.ts): Settings → Feed › Sources. */
export interface FeedSourcesConfig {
  youtube: { on: boolean; likes: boolean }
  rss: { on: boolean; feeds: string[] }
  trending: { on: boolean; languages: string[]; minStars: number }
  newsletters: { on: boolean; query: string; archive: boolean }
  x: { on: boolean; profiles: string[] }
  editionPush: boolean
}
export interface FeedSourceRun { lastAt: number; ok: boolean; error: string | null; added: number }
export interface FeedSourcesView {
  sources: FeedSourcesConfig
  /** Whether the world, good-news, creator and Hacker News pushes are cards now. */
  news: { toFeed: boolean; on: boolean; feedOn: boolean }
  youtube: { configured: boolean; accounts: { label: string; channel: string; status: string; error: string }[] }
  gmail: { connected: boolean }
  x: { connected: boolean; state: string; nextStep: string | null; signedInAt: string | null; signedOutAt: string | null; pagesLastHour: number; pageLimit: number | null } | null
  runs: Record<string, FeedSourceRun>
}
