// Wrapped's parts (docs/feed.md → Wrapped): what each one reads, the minimum it needs
// before it shows at all, and the slides it becomes. Pure, so every threshold is
// tested without a bridge.
//
// No data, no wrap: a part whose numbers are under its bar never renders, and a part
// whose source could not be read (`null`) is not a part with zeros, it is no part.
// Krakatoa is not a part (it is not in use), and nothing here reads it.
import { clip } from '../cards/registry.ts'

export const PART_IDS = ['dev', 'prompting', 'life', 'fitness', 'ai', 'taste'] as const
export type PartId = (typeof PART_IDS)[number]

/** The Sunday wrap appears only when at least this many parts clear their bars. */
export const MIN_WEEK_PARTS = 3

export interface DevStats {
  /** Pull requests merged in the week; null when GitHub could not be read. */
  mergedPrs: number | null
  repos: { name: string; count: number }[]
  titles: string[]
  /** T3 Code threads worked in during the week; null when T3 Code could not be read. */
  threads: number | null
  /** `threads` is a floor: its list was capped, or a machine was out of reach. */
  threadsAtLeast?: boolean
  /** Orchestrated runs the Dev tab saw in the week; null when unread. */
  runs: number | null
  busiestDay: string | null
}

export interface PromptingStats {
  /** Messages the owner wrote to an agent in Totem's chats. */
  messages: number
  chats: number
  medianChars: number
  /** Share of messages that ask a question, 0–1. */
  questionShare: number
  /** Messages that carried a file or picture. */
  withFiles: number
  /** The words he opens with most, e.g. "can you". */
  openers: string[]
  /** The local hour he wrote the most in, 0–23. */
  busiestHour: number | null
  /** T3 Code threads he worked in; null when T3 Code could not be read. */
  t3Threads: number | null
  /** `t3Threads` is a floor (see DevStats.threadsAtLeast). */
  t3AtLeast?: boolean
}

export interface LifeStats {
  /** Days with at least one habit logged; null when the habits could not be read. */
  habitDays: number | null
  habitEntries: number | null
  bestHabit: { name: string; days: number } | null
  /** Null when the task list could not be read. */
  tasksDone: number | null
}

export interface FitnessStats {
  /** Strava activities; null when Strava could not be read. */
  activities: number | null
  distanceKm: number
  movingMinutes: number
  longest: { name: string; km: number } | null
  /** Nights with WHOOP sleep; null when WHOOP could not be read. */
  sleepNights: number | null
  avgSleepHours: number | null
}

export interface AiStats {
  /** Agent runs Totem recorded in the week. */
  runs: number
  /** Days with at least one run. */
  days: number
  byProvider: { name: string; runs: number }[]
  byChannel: { name: string; runs: number }[]
}

export interface TasteStats {
  ratings: number
  likes: number
  dislikes: number
  days: number
  minutes: number
  topics: string[]
  sources: string[]
}

export interface PartStats {
  dev: DevStats | null
  prompting: PromptingStats | null
  life: LifeStats | null
  fitness: FitnessStats | null
  ai: AiStats | null
  taste: TasteStats | null
}

export interface Slide {
  part: PartId | 'intro' | 'best' | 'suggestions' | 'outro'
  /** A small label over the slide. */
  kicker: string
  /** The one big number or word. */
  big: string
  /** What the big number counts. */
  unit?: string
  /** One sentence. */
  line: string
  facts?: { label: string; value: string }[]
  list?: string[]
  card?: { title: string; source: string | null; url: string | null; reason: string | null }
}

export interface PartDef<S> {
  id: PartId
  label: string
  /** The bar, in words, for the one-line refusal and the docs. */
  minimum: string
  qualifies: (s: S) => boolean
  slides: (s: S) => Slide[]
}

const n = (v: number | null | undefined) => (Number.isFinite(v) ? Number(v) : 0)
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
const fmt = (v: number, digits = 0) => (Math.round(v * 10 ** digits) / 10 ** digits).toLocaleString('en-US')
const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`
/** A count that may be a floor reads "40+". */
const count = (v: number, atLeast?: boolean) => `${fmt(v)}${atLeast ? '+' : ''}`
const facts = (pairs: [string, string | null | false][]) => pairs.filter(([, v]) => v).map(([label, value]) => ({ label, value: value as string }))

const dev: PartDef<DevStats> = {
  id: 'dev',
  label: 'Dev',
  minimum: 'at least 3 merged pull requests or 5 T3 Code threads',
  qualifies: (s) => n(s.mergedPrs) >= 3 || n(s.threads) >= 5,
  slides: (s) => {
    const top = s.repos[0]
    const lead = n(s.mergedPrs) >= 3
    return [{
      part: 'dev',
      kicker: 'Dev',
      big: lead ? fmt(s.mergedPrs) : count(n(s.threads), s.threadsAtLeast),
      unit: lead ? (s.mergedPrs === 1 ? 'pull request merged' : 'pull requests merged') : 'T3 Code threads worked in',
      line: [
        lead && top ? `Most of them in ${clip(top.name, 40)}.` : '',
        s.busiestDay ? `${s.busiestDay} was your busiest day.` : '',
      ].filter(Boolean).join(' ') || 'A week of building.',
      facts: facts([
        ['Merged', lead ? null : s.mergedPrs ? fmt(s.mergedPrs) : null],
        ['T3 Code threads', lead && s.threads != null ? count(s.threads, s.threadsAtLeast) : null],
        ['Repos', s.repos.length > 1 ? fmt(s.repos.length) : null],
        ['Orchestrated runs', s.runs ? fmt(s.runs) : null],
      ]),
      list: s.titles.slice(0, 3).map((t) => clip(t, 90)),
    }]
  },
}

const prompting: PartDef<PromptingStats> = {
  id: 'prompting',
  label: 'How you prompt',
  minimum: 'at least 10 messages to an agent',
  qualifies: (s) => n(s.messages) >= 10,
  slides: (s) => [{
    part: 'prompting',
    kicker: 'How you prompt',
    big: fmt(s.messages),
    unit: 'messages to an agent',
    line: [
      `Usually about ${plural(Math.round(s.medianChars), 'character')}.`,
      s.questionShare >= 0.5 ? 'Most of them were questions.' : s.questionShare <= 0.15 ? 'Almost all of them were instructions.' : '',
      s.busiestHour != null ? `You wrote the most around ${hourLabel(s.busiestHour)}.` : '',
    ].filter(Boolean).join(' '),
    facts: facts([
      ['Chats', fmt(s.chats)],
      ['T3 Code threads', s.t3Threads ? count(s.t3Threads, s.t3AtLeast) : null],
      ['With a file', s.withFiles ? fmt(s.withFiles) : null],
      ['Questions', `${Math.round(s.questionShare * 100)}%`],
    ]),
    list: s.openers.slice(0, 3).map((o) => `“${clip(o, 40)}…”`),
  }],
}

const life: PartDef<LifeStats> = {
  id: 'life',
  label: 'Habits and tasks',
  minimum: 'habits logged on at least 4 days, or at least 5 tasks done',
  qualifies: (s) => n(s.habitDays) >= 4 || n(s.tasksDone) >= 5,
  slides: (s) => {
    const habitsLead = n(s.habitDays) >= 4
    return [{
      part: 'life',
      kicker: 'Habits and tasks',
      big: habitsLead ? `${s.habitDays}/7` : fmt(s.tasksDone),
      unit: habitsLead ? 'days with a habit logged' : 'tasks done',
      line: [
        s.bestHabit ? `${clip(s.bestHabit.name, 40)} on ${plural(s.bestHabit.days, 'day')}.` : '',
        habitsLead && s.tasksDone ? `${plural(s.tasksDone, 'task')} done.` : '',
      ].filter(Boolean).join(' ') || 'You kept at it.',
      facts: facts([
        ['Days with a habit', !habitsLead && s.habitDays ? `${s.habitDays}/7` : null],
        ['Habit check-ins', s.habitEntries ? fmt(s.habitEntries) : null],
      ]),
    }]
  },
}

const fitness: PartDef<FitnessStats> = {
  id: 'fitness',
  label: 'Fitness',
  minimum: 'at least 2 activities, or WHOOP sleep on at least 4 nights',
  qualifies: (s) => n(s.activities) >= 2 || n(s.sleepNights) >= 4,
  slides: (s) => {
    const moved = n(s.activities) >= 2
    // A week of workouts with no distance (lifting, yoga) leads with the minutes.
    const byKm = moved && s.distanceKm > 0
    return [{
      part: 'fitness',
      kicker: 'Fitness',
      big: !moved ? fmt(n(s.avgSleepHours), 1) : byKm ? fmt(s.distanceKm, 1) : fmt(s.movingMinutes),
      unit: !moved ? 'hours of sleep a night' : byKm ? 'km moved' : 'minutes moving',
      line: [
        moved ? (byKm ? `${plural(s.activities, 'activity', 'activities')}, ${plural(Math.round(s.movingMinutes), 'minute')} moving.` : `${plural(s.activities, 'activity', 'activities')}.`) : '',
        moved && s.longest ? `The longest: ${clip(s.longest.name, 50)}, ${fmt(s.longest.km, 1)} km.` : '',
        !moved && s.sleepNights ? `WHOOP saw ${plural(s.sleepNights, 'night')} of sleep.` : '',
      ].filter(Boolean).join(' '),
      facts: facts([
        ['Sleep', moved && s.avgSleepHours ? `${fmt(s.avgSleepHours, 1)} h a night` : null],
        ['Nights tracked', moved && s.sleepNights ? fmt(s.sleepNights) : null],
      ]),
    }]
  },
}

const ai: PartDef<AiStats> = {
  id: 'ai',
  label: 'AI usage',
  minimum: 'agent runs on at least 3 days, 5 runs in all',
  qualifies: (s) => n(s.days) >= 3 && n(s.runs) >= 5,
  slides: (s) => {
    const top = s.byProvider[0]
    return [{
      part: 'ai',
      kicker: 'AI usage',
      big: fmt(s.runs),
      unit: 'agent runs',
      line: [
        `On ${plural(s.days, 'day')} of 7.`,
        top ? `Mostly ${clip(top.name, 30)}.` : '',
      ].filter(Boolean).join(' '),
      facts: s.byChannel.slice(0, 3).map((c) => ({ label: clip(c.name, 30), value: fmt(c.runs) })),
    }]
  },
}

const taste: PartDef<TasteStats> = {
  id: 'taste',
  label: 'Feed taste',
  minimum: 'at least 5 ratings in the Feed',
  qualifies: (s) => n(s.ratings) >= 5,
  slides: (s) => [{
    part: 'taste',
    kicker: 'Feed taste',
    big: fmt(s.likes),
    unit: s.likes === 1 ? 'card liked' : 'cards liked',
    line: [
      s.topics.length ? `You leaned into ${s.topics.slice(0, 2).map((t) => clip(t, 24)).join(' and ')}.` : '',
      s.minutes ? `${plural(s.minutes, 'minute')} in the Feed, and then it ended.` : '',
    ].filter(Boolean).join(' ') || 'The Feed learned a little more.',
    facts: facts([
      ['Not for you', s.dislikes ? fmt(s.dislikes) : null],
      ['Days opened', fmt(s.days)],
      ['Top source', s.sources[0] ? clip(s.sources[0], 30) : null],
    ]),
  }],
}

export const PARTS: Record<PartId, PartDef<any>> = { dev, prompting, life, fitness, ai, taste }

export const isPartId = (v: unknown): v is PartId => typeof v === 'string' && (PART_IDS as readonly string[]).includes(v)

/** The parts that clear their bars, in order. A part whose source was unreadable never does. */
export function qualifying(stats: Partial<PartStats>): PartId[] {
  return PART_IDS.filter((id) => {
    const s = stats[id]
    return s != null && PARTS[id].qualifies(s)
  })
}

/** The one line an on-demand wrap with too little says. */
export function refusalLine(id: PartId | 'week', count = 0): string {
  if (id === 'week') return `Not enough this week for a wrap yet: it needs ${MIN_WEEK_PARTS} parts with enough in them, and ${count === 0 ? 'none has' : `only ${count} ${count === 1 ? 'has' : 'have'}`}.`
  return `Not enough ${PARTS[id].label.toLowerCase()} this week for a wrap: it needs ${PARTS[id].minimum}.`
}
