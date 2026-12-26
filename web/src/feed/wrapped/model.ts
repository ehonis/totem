// Weekly Wrapped's pure logic (docs/feed.md → Wrapped), one copy for the web and the
// iPhone app: mirrored byte for byte to mobile/src/lib/feed/wrapped/model.ts
// (mobile/src/features/feed/shared.test.ts checks it). Asking for a wrap never spends a
// refresh and never makes a card, so it works at 0 refreshes too.

export type WrapPart = 'dev' | 'prompting' | 'life' | 'fitness' | 'ai' | 'taste'
export type WrapAsk = WrapPart | 'week'

export interface Slide {
  part: WrapPart | 'intro' | 'best' | 'suggestions' | 'outro'
  kicker: string
  big: string
  unit?: string
  line: string
  facts?: { label: string; value: string }[]
  list?: string[]
  card?: { title: string; source: string | null; url: string | null; reason: string | null }
}

export interface WrapSuggestion {
  id: string
  title: string
  body: string
  evidence: string
  effect: 'task' | 'note'
  decision: 'pending' | 'accepted' | 'declined' | 'deferred'
  applied: boolean
}

export interface Wrap {
  id: string | null
  kind: 'week' | 'part'
  part: WrapPart | null
  range: { from: string; to: string }
  parts: WrapPart[]
  slides: Slide[]
  suggestions: WrapSuggestion[]
  createdAt: number
}

/** GET /api/feed/wrapped */
export interface WrapState {
  week: Wrap | null
  parts: { id: WrapPart; label: string; minimum: string }[]
}

/** POST /api/feed/wrapped: the wrap, or one line saying there is too little. */
export type WrapAnswer = { wrap: Wrap } | { refused: string }

/** The chips under the prompt box, in order. */
export const WRAP_CHIPS: { ask: WrapAsk; label: string }[] = [
  { ask: 'week', label: 'Wrap my week' },
  { ask: 'dev', label: 'Dev' },
  { ask: 'prompting', label: 'How I prompt' },
  { ask: 'life', label: 'Habits & tasks' },
  { ask: 'fitness', label: 'Fitness' },
  { ask: 'ai', label: 'AI usage' },
  { ask: 'taste', label: 'Feed taste' },
]

// What each part can be called after "wrap" or "wrapped", whole: "wrap my dev",
// "fitness wrap", "wrapped: how I prompt". Nothing else counts.
const PART_NAMES: [WrapPart, string[]][] = [
  ['dev', ['dev', 'code', 'coding', 'prs', 'pull requests', 'github', 'threads', 'shipping']],
  ['prompting', ['prompting', 'prompts', 'how i prompt', 'my prompts', 'chats', 'messages']],
  ['life', ['life', 'habits', 'tasks', 'goals', 'todos', 'habits and tasks', 'habits & tasks', 'habits tasks and goals']],
  ['fitness', ['fitness', 'strava', 'whoop', 'sleep', 'workouts', 'training', 'exercise', 'rides', 'runs']],
  ['ai', ['ai', 'ai usage', 'usage', 'agents', 'agent runs', 'quotas']],
  ['taste', ['taste', 'feed', 'feed taste', 'my feed', 'cards']],
]
const partNamed = (words: string): WrapPart | null => {
  const w = words.replace(/^my /, '').replace(/ (this|for the|of the) week$/, '').trim()
  return PART_NAMES.find(([, names]) => names.includes(w) || names.includes(`my ${w}`))?.[0] || null
}

/**
 * A prompt that asks for a wrap rather than for cards. Only an explicit ask counts:
 * the whole prompt is "wrap my week", "weekly wrapped", "wrap it up", or a part named
 * beside "wrap"/"wrapped" ("dev wrap", "wrap my fitness", "wrapped: how I prompt").
 * Anything else ("individually wrapped snacks", "css word wrap", "wrapped bitcoin")
 * searches the web as before.
 */
export function wrapIntent(text: string): WrapAsk | null {
  const t = String(text || '').toLowerCase().replace(/[’']/g, '').replace(/[.!?]+$/, '').replace(/\s+/g, ' ').trim()
  if (!t || t.length > 60) return null
  if (/^((my|weekly|the) )?wrapped$|^(my |this |the )?week,? wrapped$|^wrap( it| me)?( up)?$|^wrap( up)? (my|this|the|last) week$|^(my )?weekly wrap(ped)?$/.test(t)) return 'week'
  const before = /^(.+?),? wrap(ped)?$/.exec(t)
  if (before) return partNamed(before[1])
  const after = /^(?:weekly )?(?:wrap(?: up)?|wrapped:?) (.+)$/.exec(t)
  if (after) return partNamed(after[1])
  return null
}

/** A wrap's days as the slides say them: "Dec 1 – Dec 7". */
export function rangeLabel(range: { from: string; to: string } | null | undefined): string {
  const day = (key: string) => {
    const [, m, d] = String(key).split('-').map(Number)
    return m >= 1 && m <= 12 && d ? `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${d}` : String(key)
  }
  return range ? `${day(range.from)} – ${day(range.to)}` : ''
}

/** What accepting a suggestion will do, said before he accepts. */
export const EFFECT_LABEL: Record<WrapSuggestion['effect'], string> = {
  task: 'Accept to make it a task',
  note: 'Accept to write it in your notes',
}

/** Where a suggestion stands, in a few words. */
export function suggestionStatus(s: WrapSuggestion): string {
  if (s.applied) return s.effect === 'task' ? 'Made a task' : 'Noted'
  switch (s.decision) {
    case 'accepted': return 'Accepted'
    case 'declined': return 'Declined'
    case 'deferred': return 'Later'
    default: return EFFECT_LABEL[s.effect]
  }
}

/** The Sunday wrap's banner line, or null when there is none to show. */
export function weekBanner(state: WrapState | null): string | null {
  const w = state?.week
  if (!w || !w.slides.length) return null
  return `Your week, wrapped · ${w.parts.length} part${w.parts.length === 1 ? '' : 's'}`
}

/** A slide index kept inside the deck. */
export const clampSlide = (i: number, slides: Slide[]) => Math.max(0, Math.min(slides.length - 1, i))

/** The colour pair each slide is drawn in, a name both clients map to palette variables. */
export function slideTone(part: Slide['part']): 'a' | 'b' | 'c' | 'd' {
  switch (part) {
    case 'intro': case 'outro': return 'a'
    case 'dev': case 'ai': return 'b'
    case 'prompting': case 'taste': case 'best': return 'c'
    default: return 'd'
  }
}
