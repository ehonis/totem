// Facts and games made in code from Wikipedia's words and fields (docs/feed.md → The
// deck): no model, so a deck builds with no Claude account. Pure and repeatable: the
// same day of the feed always makes the same entries.
//
// Every entry passes the checks in ./check.ts before it is returned. A fact is the
// source's own sentence; a game takes one thing out of such a sentence, or compares a
// field two articles both have (a year, a year of birth, a latitude).
import { createHash } from 'node:crypto'

import type { DeckPicture, DeckSource, DuelData, FactData, GuessData, QuizData, SpotData } from '../../web/src/feed/types.ts'
import { valueLabel } from '../../web/src/feed/deck.ts'
import { claimProblem, fingerprint, fold, gameProblem, gives, grim, mentions, neat, numbersIn, plain, sameFact } from './check.ts'
import type { Found } from './check.ts'
import { LICENSE, SITE, isPerson, sentences } from './wikipedia.ts'
import type { Page, Picture, WikipediaDay } from './wikipedia.ts'

export type DeckKind = 'fact' | 'quiz' | 'guess' | 'duel' | 'spot' | 'onthisday' | 'you'

/** What a game keeps back until it is answered. */
export interface Secret {
  choice?: number
  value?: number
  why: string
  values?: string[]
  url: string | null
  creditUrl?: string | null
}

/** One thing the pool holds: a card's fields, what it keeps back, and what it is about. */
export interface Entry {
  type: DeckKind
  /** The same thing made twice has the same id. */
  id: string
  /** Reads well on its own: an older app draws a type it does not know as a post. */
  title: string
  topics: string[]
  /** The facts it tells, by name. None is ever told twice. */
  keys: string[]
  /** Its sentence's fingerprint, to know a reworded repeat ('' when it has no sentence). */
  words: string
  /** Its subjects: two cards on one subject never share a day. */
  about: string[]
  quality: number
  /** MM-DD, for something that happened on that date. */
  onDay?: string | null
  /** The last Feed day it is true on. */
  goodUntil?: string | null
  /** The card's own fields (feed/cards/ picks from these). */
  data: Record<string, any>
  secret?: Secret
  /** The article's link, for a card with nothing to give away. */
  url: string | null
  /** The question that may bring this fact back in a week. */
  recall?: Entry | null
  /** Where its picture is, never sent to a client. */
  pictureUrls?: string[]
  /** A game that names people: the year they were last checked against (diedLately). See `outdated`. */
  peopleAsOf?: number
}

export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
/** 0–1, the same every time for the same words. */
export const chance = (s: string) => parseInt(hash(s).slice(0, 8), 16) / 0x1_0000_0000
const shuffled = <T>(xs: T[], seed: string, name: (x: T) => string) =>
  xs.map((x) => ({ x, r: chance(`${seed}|${name(x)}`) })).sort((a, b) => a.r - b.r).map((e) => e.x)

/* --------------------------------------------------------------- topics */

const TOPICS: [string, RegExp][] = [
  ['space', /\b(?:astronaut|cosmonaut|space|moon|planet|comet|orbit|astronom|galaxy|nasa)/i],
  ['music', /\b(?:music|song|album|composer|opera|cantata|singer|band|orchestra|symphony|carol|musician|hymn)/i],
  ['film', /\b(?:film|television|actor|actress|animat|sitcom|cartoon)/i],
  ['art', /\b(?:painter|painting|sculpt|artist|museum|architect|photograph|fresco)/i],
  ['books', /\b(?:novel|book|author|poet|writer|comic|literature|fictional)/i],
  ['nature', /\b(?:animal|species|bird|fish|insect|plant|tree|mammal|reptile|crab|flower|forest|whale)/i],
  ['science', /\b(?:scien|physic|chemi|biolog|mathemat|invent|engineer|laborator|experiment|reactor|computer|software|browser)/i],
  ['mountains', /\b(?:mountain|peak|alpinis|climb|summit|volcano)/i],
  ['sport', /\b(?:football|olympic|tennis|cricket|championship|world cup|athlet|baseball|basketball|cycling|racing)/i],
  ['places', /\b(?:city|town|village|island|country|river|lake|capital|bridge|castle|tower|church|cathedral|region)/i],
  ['history', /\b(?:king|queen|emperor|empire|century|medieval|ancient|dynasty|kingdom)/i],
]
export function topicsOf(...texts: string[]): string[] {
  const s = texts.join(' ')
  return TOPICS.filter(([, re]) => re.test(s)).map(([t]) => t).slice(0, 2)
}

/* ---------------------------------------------------------------- pages */

const PLACE = /\b(?:city|town|village|capital|municipality|commune|country|island|region|province|county|port)\b/i
const LANDMARK = /\b(?:tower|church|cathedral|basilica|abbey|temple|mosque|bridge|castle|palace|museum|mountain|volcano|lake|citadel|stadium|monument|lighthouse|observatory|library|waterfall|canyon|theatre|zoo|fort)\b/i
/** Pages whose first paragraph is a table of results, a cast list or a product page. */
const DULL = /\b(?:list of|wrestl|season|tournament|championships?|pay-per-view|television series|web series|upcoming|video game|football team|national team|company|channel|network|conference|league|ranking|census|given name|surname|disambiguation)\b/i

type Kind = 'person' | 'landmark' | 'place' | 'work' | null
export function kindOf(p: Page): Kind {
  const d = p.description.replace(/\([^)]*\)/g, '')
  // What it is, not where: "Venue in New York City" is no city.
  const what = d.split(/\b(?:in|of|on|near|at|by|from|between|off|that)\b/i)[0]
  if (isPerson(p)) return 'person'
  if (p.at && LANDMARK.test(what) && !/\b(?:city|town|country) and\b/i.test(what)) return 'landmark'
  if (p.at && PLACE.test(what)) return 'place'
  if (/\b(?:opera|song|carol|hymn|cantata|album|symphony|novel|book|poem|play|film|painting|sculpture|comic|musical|magazine|newspaper)\b/i.test(d) && /\bby\b|\d{4}/.test(p.description)) return 'work'
  return null
}

/** A title without its "(opera)" or "(1954 film)": how a card names it. */
export const nameOf = (p: { title: string }) => p.title.replace(/\s*\([^()]*\)$/, '') || p.title

const cleanPage = (p: Page) => !grim(p.title, p.description) && !/^list of/i.test(p.title)

/** Whether one place may be the other's: its article names it, or it stands within some fifty kilometres. */
const overlaps = (a: Page, b: Page) => mentions(`${b.title} ${b.description} ${b.extract}`, a.title) || mentions(`${a.title} ${a.description} ${a.extract}`, b.title)
  || Boolean(a.at && b.at && Math.abs(a.at.lat - b.at.lat) < 0.5 && Math.abs(a.at.lon - b.at.lon) < 0.5)

/** A sentence the feed's plain text broke: half a bracket, or a gap where a formula was. */
const garbled = (s: string) => (s.match(/[([]/g) || []).length !== (s.match(/[)\]]/g) || []).length || /[;,(]\s*[;,)]|\s;|[⋅{}]/.test(s)

/** The paragraph's opening sentences that are fine to show, at most three and 420 letters. */
export function storyOf(page: Page, skip = ''): string | null {
  const out: string[] = []
  let size = 0
  let lost = false
  for (const s of sentences(page.extract)) {
    if (garbled(s)) { lost = true; continue }
    // "He united most of Europe" with the sentence that says who left out.
    if (lost && !out.length && /^(?:He|She|It|They|His|Her|Its|Their|This|These)\b/.test(s)) continue
    if (skip && sameFact(fingerprint(s), fingerprint(skip))) continue
    if (grim(s) || size + s.length > 420 || out.length === 3) break
    out.push(s)
    size += s.length + 1
  }
  return out.length ? out.join(' ') : null
}

export const wikiSource = (page: Page | { url: string }, adapted = false): DeckSource => ({ label: SITE, url: page.url, license: LICENSE, ...(adapted ? { adapted: true } : {}) })
const pictureFor = (p: Picture | null, alt: string, creditUrl = p?.page ?? null): DeckPicture | null => (p ? { width: p.width, height: p.height, alt, creditUrl } : null)
/** The same on a question: the file's name would say the answer, so its page waits in the secret. */
const questionPicture = (p: Picture | null) => pictureFor(p, 'The picture for this question', null)

/* ---------------------------------------------------------------- facts */

function factEntry({ type = 'fact', text, page, id, keys, quality, adapted = false, year, onDay = null, topics }: {
  type?: 'fact' | 'onthisday'; text: string; page: Page; id: string; keys: string[]; quality: number; adapted?: boolean; year?: number; onDay?: string | null; topics?: string[]
}): Entry {
  const story = storyOf(page, text)
  const data: FactData & { year?: number } = {
    text: story || text,
    site: SITE,
    story,
    source: wikiSource(page, adapted),
    picture: pictureFor(page.picture, page.title),
    ...(year == null ? {} : { year }),
  }
  return {
    type, id, title: year == null ? text : `${yearLabel(year)}: ${text}`, topics: topics || topicsOf(text, page.description), keys, words: fingerprint(text), about: [page.title],
    quality: quality + (page.picture ? 0.2 : 0) + (story ? 0.2 : 0), onDay, data, url: page.url, pictureUrls: page.picture?.urls,
  }
}

const yearLabel = (y: number) => (y < 0 ? `${-y} BC` : String(y))

const STRIKING = /\b(?:first|only|largest|tallest|oldest|longest|highest|smallest|deepest|fastest|heaviest|northernmost|southernmost|never|last surviving|world's|per cent|percent)\b|%/i
const MEASURE = new Set(['m', 'km', 'ft', 'mi', 'kg', 't', 'lb', '%', 'cm'])

/** A sentence of the article that stands on its own as a surprising fact, or null. */
function strikingSentence(page: Page): { text: string; adapted: boolean } | null {
  if (DULL.test(`${page.title} ${page.description}`)) return null
  const all = sentences(page.extract)
  const the = new RegExp(`^(the\\s+)?${escape(nameOf(page).replace(/,.*$/, ''))}\\b`, 'i').exec(all[0] || '')
  if (!the) return null
  const name = the[0]
  for (const s of all) {
    const striking = STRIKING.test(s)
    const measured = numbersIn(s).some((n) => n.unit && MEASURE.has(n.unit))
    if ((!striking && !measured) || s.length > 230 || s.length < 40 || garbled(s) || grim(s)) continue
    if (/\b(?:census|as of|currently|recent(?:ly)?|population|county|province|governorate|municipality|gross|turnover|located|situated)\b|\b(?:km|mi|miles)\b[^,.]{0,30}\b(?:north|south|east|west|from)\b/i.test(s)) continue
    const says = (rest: string) => mentions(rest, nameOf(page).replace(/,.*$/, ''))
    if (fold(s).startsWith(fold(name))) {
      // "The Gaiety Theatre became known as the Gaiety Theatre" says nothing.
      if (says(s.slice(name.length))) continue
      return { text: s, adapted: false }
    }
    // "At 98.6 metres in height, it is the tallest…": the article's "it" is its subject.
    const it = /^(?:(?:At|With|In|On|Standing)\b[^.;]{3,60},\s+)?(it)\b/i.exec(s)
    if (!it || isPerson(page)) continue
    const at = it[0].length - 2
    if (says(`${s.slice(0, at)} ${s.slice(at + 2)}`)) continue
    const subject = at === 0 ? name[0].toUpperCase() + name.slice(1) : name.replace(/^The /, 'the ')
    return { text: `${s.slice(0, at)}${subject}${s.slice(at + 2)}`, adapted: true }
  }
  return null
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/* ---------------------------------------------------------------- games */

interface GameBase { id: string; keys: string[]; words?: string; about: string[]; topics: string[]; quality: number; page: Page; source: string; title: string }

/** Names hold commas ("Arco, Idaho"), so the answers are kept apart by a dot. */
export const answersLine = (options: string[]) => options.join(' · ')

function gameEntry(type: 'quiz' | 'guess' | 'duel' | 'spot', base: GameBase, data: QuizData | GuessData | DuelData | SpotData, secret: Omit<Secret, 'url'> & { url?: string }): Entry {
  return {
    type, id: base.id, title: base.title, topics: base.topics, keys: base.keys, words: base.words ?? '', about: base.about, quality: base.quality,
    data: { site: SITE, prompt: null, ...data, source: { label: SITE, url: null, license: LICENSE } },
    secret: { ...secret, url: secret.url || base.page.url }, url: null, ...(data.picture ? { pictureUrls: base.page.picture?.urls } : {}),
  }
}

/** Three wrong years for a right one, further apart the longer ago it was, in order. */
function yearOptions(year: number, thisYear: number, seed: string): { options: string[]; right: number } {
  const step = Math.max(4, Math.round((thisYear - year) * 0.13))
  // Where the right one stands among the four is chance, but never past this year.
  let below = Math.floor(chance(`${seed}|below`) * 4)
  while (below < 3 && year + (3 - below) * step > thisYear) below += 1
  const nudge = (i: number) => Math.round((chance(`${seed}|${i}`) - 0.5) * step * 0.5)
  const options = [0, 1, 2, 3].map((i) => (i === below ? year : year + (i - below) * step + nudge(i)))
  return { options: options.map(String), right: below }
}

/** "In which year?" on something that happened. */
function yearQuiz(e: { year: number; text: string; page: Page; keys: string[] }, thisYear: number, source: string, idBase: string): Entry | null {
  if (e.year < 1000) return null
  const { options, right } = yearOptions(e.year, thisYear, idBase)
  const question = 'In which year was this?'
  const src = `${e.year}: ${source}`
  if (/\b\d{3,4}s?\b|\bcentur/i.test(e.text)) return null
  if (gameProblem({ question: `${e.text} ${question}`, options, right, source: src, counts: [4] })) return null
  return gameEntry('quiz', { id: `year:${idBase}`, keys: e.keys, words: fingerprint(e.text), about: [e.page.title], topics: topicsOf(e.text, e.page.description), quality: 1, page: e.page, source: src, title: `${e.text} In which year was this?` },
    { text: answersLine(options), question, prompt: e.text, options, picture: questionPicture(e.page.picture) },
    { choice: right, why: `It was ${e.year}. ${storyOf(e.page, e.text) || e.text}`, creditUrl: e.page.picture?.page })
}

/** The sentence with a name taken out of it, or null when the name is not in it once. */
function blank(text: string, name: string): string | null {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, 'giu')
  const found = [...text.matchAll(re)]
  if (found.length !== 1) return null
  const out = `${text.slice(0, found[0].index)}_____${text.slice(found[0].index + found[0][0].length)}`
  // "Bach" left behind by "Johann Sebastian Bach" would say it.
  return gives(out, name) ? null : out
}

/** What a description says someone or something is: not a nationality, not "former". */
const trade = (p: Page) => new Set(fingerprint(p.description.replace(/\([^)]*\)/g, '').replace(/\p{Lu}[\p{L}-]*/gu, '').replace(/\b(?:former|professional|early|late|born)\b/g, '')).split(' ').filter(Boolean))
const near = (a: Page, b: Page) => {
  const x = trade(a)
  const same = [...trade(b)].filter((w) => x.has(w)).length
  // Of an age only sorts them: it does not make a singer pass for an astronaut.
  return same + (same && a.born && b.born && Math.abs(a.born - b.born) <= 60 ? 0.5 : 0)
}
/** The pages most like this one first (the same trade, the same age), then by chance. */
const alike = (page: Page, others: Page[], seed: string) =>
  shuffled(others, seed, (p) => p.title).map((p) => ({ p, near: near(page, p) })).sort((a, b) => b.near - a.near)

/** "Which name goes in the gap?", with wrong names of the same sort. */
function nameQuiz(text: string, page: Page, others: Page[], source: string, keys: string[], idBase: string): Entry | null {
  const kind = kindOf(page)
  const name = nameOf(page)
  const prompt = blank(text, name)
  if (!kind || !prompt || prompt.length < 45) return null
  const wrong = alike(page, others.filter((p) => kindOf(p) === kind && p.title !== page.title && cleanPage(p) && p.title.length <= 60 && (kind === 'person' || kind === 'work' || !overlaps(page, p))), idBase)
  const options = [name]
  for (const { p, near } of wrong) {
    // A wrong answer nothing like the right one ("a composer or an astronaut?") answers itself.
    if (options.length === 4 || (kind !== 'place' && !near)) break
    // "Pierre and _____" is not Pierre Curie: a wrong name the sentence half says rules itself out.
    if (gives(prompt, nameOf(p))) continue
    if (!gameProblem({ question: prompt, options: [...options, nameOf(p)], right: 0, source, counts: [2, 3, 4] })) options.push(nameOf(p))
  }
  if (options.length < 3) return null
  const order = shuffled(options, `${idBase}|order`, (o) => o)
  const right = order.indexOf(name)
  const question = kind === 'person' ? WHO : kind === 'work' ? 'What goes in the gap?' : 'Which place goes in the gap?'
  if (gameProblem({ question: `${prompt} ${question}`, options: order, right, source })) return null
  return gameEntry('quiz', { id: `name:${idBase}`, keys, words: fingerprint(text), about: [page.title], topics: topicsOf(text, page.description), quality: 1.1, page, source, title: `${prompt} ${question}` },
    { text: answersLine(order), question, prompt, options: order, picture: null },
    { choice: right, why: `${name}. ${storyOf(page) || text}` })
}

const nice = (n: number) => {
  const p = 10 ** Math.floor(Math.log10(Math.max(n, 1e-9)))
  const m = n / p
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p
}

/** A slider the real value sits on, away from the middle so the middle is no answer. */
export function slider(value: number, seed: string, cap = Infinity): { min: number; max: number; step: number } | null {
  if (!(value > 0)) return null
  const step = Number.isInteger(value) ? Math.max(1, nice(value / 100) >= 10 && value % nice(value / 100) === 0 ? nice(value / 100) : 1) : 0.1
  const r = chance(`${seed}|place`)
  const at = r < 0.5 ? 0.2 + r * 0.4 : 0.6 + (r - 0.5) * 0.4
  const tick = nice(value / 10)
  const min = Math.max(0, Math.floor((value * 0.3) / tick) * tick)
  let max = Math.ceil((min + (value - min) / at) / tick) * tick
  if (max > cap) max = cap
  return max - min >= step * 10 && value > min && value < max ? { min, max, step } : null
}

const UNIT_WORDS: Record<string, string> = { m: 'm', km: 'km', ft: 'ft', mi: 'miles', kg: 'kg', t: 'tonnes', '%': '%', cm: 'cm' }

/** "Guess the number" on a sentence with one measure in it. */
function numberGuess(text: string, page: Page, source: string, keys: string[], idBase: string): Entry | null {
  // The bracketed conversion ("(323 ft)") would give the number away.
  const bare = neat(text.replace(/\s*\([^()]*\d[^()]*\)/g, ''))
  const measured = numbersIn(bare).filter((n) => n.unit && UNIT_WORDS[n.unit] && n.value >= 3)
  if (measured.length !== 1) return null
  const n = measured[0]
  const shown = fold(bare).length === bare.length ? bare : fold(bare)
  const written = shown.slice(n.at, n.end)
  // Digits only: "ninety-eight" and "2.3 million" read badly with a gap in them.
  if (!/^[\d,.]+$/.test(written)) return null
  const prompt = `${shown.slice(0, n.at)}_____${shown.slice(n.end)}`
  if (mentions(prompt, String(n.value))) return null
  const range = slider(n.value, idBase, n.unit === '%' ? 100 : Infinity)
  if (!range || !numbersIn(source).some((f: Found) => f.value === n.value && f.unit === n.unit)) return null
  const unit = UNIT_WORDS[n.unit]
  const question = 'What number goes in the gap?'
  return gameEntry('guess', { id: `number:${idBase}`, keys, words: fingerprint(text), about: [page.title], topics: topicsOf(text, page.description), quality: 1.4, page, source, title: `${prompt} ${question}` },
    { text: `Somewhere between ${valueLabel(range.min, unit)} and ${valueLabel(range.max, unit)}.`, question, prompt, ...range, unit, picture: questionPicture(page.picture) },
    { value: n.value, why: `${valueLabel(n.value, unit)}. ${text}`, creditUrl: page.picture?.page })
}

/** The same question with a slider of years. */
function yearGuess(e: { year: number; text: string; page: Page; keys: string[] }, thisYear: number, idBase: string): Entry | null {
  if (e.year < 1200 || /\b\d{3,4}s?\b|\bcentur/i.test(e.text)) return null
  const width = Math.max(50, Math.ceil((thisYear - e.year) * 0.9 / 10) * 10)
  const r = chance(`${idBase}|place`)
  const at = r < 0.5 ? 0.15 + r * 0.5 : 0.6 + (r - 0.5) * 0.5
  const max = Math.min(thisYear, Math.ceil((e.year + width * (1 - at)) / 10) * 10)
  const min = Math.floor((max - width) / 10) * 10
  if (!(e.year > min && e.year < max)) return null
  const question = 'Which year was this?'
  return gameEntry('guess', { id: `when:${idBase}`, keys: e.keys, words: fingerprint(e.text), about: [e.page.title], topics: topicsOf(e.text, e.page.description), quality: 1, page: e.page, source: e.text, title: `${e.text} ${question}` },
    { text: `Somewhere between ${min} and ${max}.`, question, prompt: e.text, min, max, step: 1, unit: 'year', picture: questionPicture(e.page.picture) },
    { value: e.year, why: `It was ${e.year}. ${storyOf(e.page, e.text) || e.text}`, creditUrl: e.page.picture?.page })
}

interface Side { label: string; note: string | null; value: number; shown: string; page: Page; key: string; topics: string[] }

/** Two things and one question. The one with the lower (or higher) value is right; never a tie. */
function duelEntry(question: string, a: Side, b: Side, wins: 'lower' | 'higher', why: string, quality: number): Entry | null {
  if (a.value === b.value || a.page.title === b.page.title) return null
  const [x, y] = chance(`${a.key}|${b.key}`) < 0.5 ? [a, b] : [b, a]
  const right = (x.value < y.value) === (wins === 'lower') ? 0 : 1
  const visible = [x.label, x.note, y.label, y.note, question].filter(Boolean).join(' ')
  if (/\b\d{3,4}\b/.test(visible) || mentions(x.label, y.label) || mentions(y.label, x.label)) return null
  const winner = right ? y : x
  return gameEntry('duel', { id: `duel:${x.key}|${y.key}`, keys: [x.key, y.key], about: [x.page.title, y.page.title], topics: [...new Set([...x.topics, ...y.topics])].slice(0, 2), quality, page: winner.page, source: '', title: question },
    { text: x.label.length + y.label.length <= 60 ? `${x.label}, or ${y.label}?` : `A: ${x.label}. B: ${y.label}.`, question, options: [{ label: x.label, note: x.note }, { label: y.label, note: y.note }], picture: null },
    { choice: right, values: [x.shown, y.shown], why: why.replace('%w', winner.label).replace('%a', `${x.label}: ${x.shown}`).replace('%b', `${y.label}: ${y.shown}`), url: winner.page.url })
}

/** Neighbours in a list sorted by value, no closer than `min` and no further than `max`, each used once. */
function pairsOf(sides: Side[], min: number, max: number, fits: (a: Side, b: Side) => boolean = () => true): [Side, Side][] {
  const out: [Side, Side][] = []
  const left = shuffled(sides, 'pairs', (s) => s.key)
  while (left.length > 1) {
    const a = left.shift()
    const i = left.findIndex((b) => Math.abs(a.value - b.value) >= min && Math.abs(a.value - b.value) <= max && fits(a, b))
    if (i >= 0) out.push([a, left.splice(i, 1)[0]])
  }
  return out
}

/** Two people with one surname are often parent and child, which is no question. */
const surname = (s: Side) => fold(s.label).replace(/[, ]+(?:jr|sr|ii|iii|iv)\.?$/, '').split(' ').at(-1)
const notFamily = (a: Side, b: Side) => surname(a) !== surname(b)

const NOT_A_PHOTO = /flag|\bmap|locat|logo|seal|coat|arms|montage|collage|diagram|plan\b|chart|poster|cover|svg|banner|emblem|wappen|karte|carte|aerial_view_of_districts/i

/** A picture that starts close in: what or where is this? */
function spotEntry(page: Page, others: Page[]): Entry | null {
  const kind = kindOf(page)
  const pic = page.picture
  if (!pic || !page.at || (kind !== 'landmark' && kind !== 'place') || !cleanPage(page)) return null
  const file = decodeURIComponent(pic.page.split('File:')[1] || '')
  if (NOT_A_PHOTO.test(file) || pic.width < 960 || pic.width / pic.height > 2.2 || pic.height / pic.width > 1.8) return null
  const source = `${page.title}. ${page.description}. ${page.extract}`
  const seed = `spot:${page.title}`
  const options = [nameOf(page)]
  for (const { p } of alike(page, others.filter((p) => kindOf(p) === kind && cleanPage(p) && !overlaps(page, p)), seed)) {
    if (options.length === 4) break
    if (!gameProblem({ question: 'Where is this?', options: [...options, nameOf(p)], right: 0, source, counts: [2, 3, 4] })) options.push(nameOf(p))
  }
  if (options.length < 3) return null
  const order = shuffled(options, `${seed}|order`, (o) => o)
  const question = kind === 'place' ? 'Where is this?' : 'What is this?'
  return gameEntry('spot', { id: seed, keys: [seed], about: [page.title], topics: topicsOf(page.description), quality: kind === 'landmark' || /\b(?:capital|largest|country)\b/i.test(page.description) ? 1.5 : 0.8, page, source, title: question },
    { text: `A picture to name: ${answersLine(order)}`, question, options: order, zoom: [5, 2.5, 1], focus: { x: 0.5, y: 0.45 }, picture: { width: pic.width, height: pic.height, alt: 'A picture to name, shown close up', creditUrl: null } },
    { choice: order.indexOf(nameOf(page)), why: `${nameOf(page)}: ${page.description.replace(/\s*\([^)]*\)/g, '')}. ${storyOf(page) || ''}`.trim(), creditUrl: pic.page })
}

/* --------------------------------------------------------------- people */

const WHO = 'Who goes in the gap?'
const BORN_FIRST = 'Who was born first?'
/** Someone who died this year or last: too soon to be an answer in a game. "(1957-2026)". */
export const diedLately = (p: Page, thisYear: number): boolean =>
  kindOf(p) === 'person' && Number(/(?:-|\bdied\b[^()]*\s)\s*(\d{4})\)/.exec(plain(p.description))?.[1]) >= thisYear - 1

/**
 * A game with people for answers, marked with the year they were checked in. The year is
 * in its id too: made again in a new year, it is another entry, not the old one's repeat.
 */
const ofPeople = (e: Entry | null, thisYear: number): Entry | null => e && { ...e, id: e.id.replace(':', `@${thisYear}:`), peopleAsOf: thisYear }

/**
 * Whether a waiting game may name someone who died this year or last: one made before
 * people were checked, or checked in an earlier year, which says nothing of who has died
 * since. It is never dealt and takes no room in the pool.
 */
export const outdated = (question: unknown, peopleAsOf: unknown, thisYear: number): boolean =>
  (question === WHO || question === BORN_FIRST) && !(Number(peopleAsOf) >= thisYear)

/* ----------------------------------------------------------------- days */

/** "Apollo 8" is one thing's name; "Christmas carol" is a kind of thing. */
const isName = (title: string) => !/\s\p{Ll}\S*$/u.test(title)

/** The page a line is about: one it names, whose article is about that year, with a story to tell. */
function mainPage(text: string, year: number | null, pages: Page[]): Page | null {
  const score = (p: Page, i: number) => (p.picture ? 1 : 0) + (storyOf(p) ? 1 : 0) + (year && mentions(p.extract, String(year)) ? 2 : 0)
    + (kindOf(p) === 'place' ? -2 : 0) + (DULL.test(p.description) ? -1 : 0) + (mentions(text.slice(0, 60), p.title) ? 1.5 : 0) + (isName(p.title) && mentions(text.slice(0, p.title.length + 5), p.title) ? 2 : 0) - i * 0.1
  return [...pages].map((p, i) => ({ p, s: score(p, i) })).sort((a, b) => b.s - a.s)[0]?.p || null
}

const LIMITS: Partial<Record<DeckKind, number>> = { fact: 9, quiz: 5, guess: 4, duel: 4, spot: 4, onthisday: 6 }

const grimEvent = (e: WikipediaDay['events'][number]) => grim(e.text, ...e.pages.flatMap((p) => [p.title, p.description]))

/**
 * The events' pages a game may use. A place known here only for what happened to it is
 * not one to play with; a landmark or a capital a grim event merely touched still is.
 */
const pagesOf = (events: WikipediaDay['events']): Page[] => events.flatMap((e) => (grimEvent(e)
  ? e.pages.filter((p) => !grim(p.extract) && (kindOf(p) === 'landmark' || (kindOf(p) === 'place' && /\bcapital\b/i.test(p.description))))
  : e.pages)).filter(cleanPage)

/** A day's pages a later day may take its wrong answers from. */
export const playPages = (day: WikipediaDay): Page[] => uniquePages([...pagesOf(day.events), ...day.articles.filter(cleanPage)])

/**
 * Everything one day of the feed makes. `onDay` is the MM-DD its events belong to;
 * `extra` are pages from days read before, for more to choose wrong answers from.
 * `hookPages` are the articles behind "Did you know", by address.
 */
export function makeEntries(day: WikipediaDay, { onDay, thisYear, extra = [], hookPages = new Map() }: { onDay: string; thisYear: number; extra?: Page[]; hookPages?: Map<string, Page> }): Entry[] {
  const out: Entry[] = []
  const add = (e: Entry | null | undefined) => { if (e && !out.some((x) => x.id === e.id)) out.push(e) }

  const events = day.events
    .filter((e) => !grimEvent(e) && e.text.length <= 260)
    .map((e) => ({ ...e, page: mainPage(e.text, e.year, e.pages) }))
    .filter((e) => e.page && e.year > 0)
    .map((e) => ({ ...e, key: `event:${e.year}:${e.page.title}` }))
  const articles = day.articles.filter(cleanPage)
  const eventPages = pagesOf(day.events)
  const known = uniquePages([...eventPages, ...[...hookPages.values()].filter(cleanPage), ...articles, ...extra.filter(cleanPage)])
  // What a game may name, as the right answer or a wrong one.
  const playable = known.filter((p) => !diedLately(p, thisYear))
  const nameGame = (text: string, page: Page, source: string, keys: string[], idBase: string) => {
    const quiz = diedLately(page, thisYear) ? null : nameQuiz(text, page, playable, source, keys, idBase)
    return kindOf(page) === 'person' ? ofPeople(quiz, thisYear) : quiz
  }

  for (const e of events) {
    const source = `${e.text} ${e.page.extract}`
    const facts = { year: e.year, text: e.text, page: e.page, keys: [e.key] }
    const otd = factEntry({ type: 'onthisday', text: e.text, page: e.page, id: e.key, keys: [e.key], quality: 1, year: e.year, onDay })
    const quiz = yearQuiz(facts, thisYear, source, e.key)
    otd.recall = quiz
    add(otd)
    add(quiz)
    add(yearGuess(facts, thisYear, e.key))
    // One name to a sentence: the first that makes a fair question.
    add(e.pages.map((p) => nameGame(e.text, p, source, [e.key], `${e.key}:${p.title}`)).find(Boolean))
  }

  for (const h of day.hooks) {
    const page = hookPages.get(h.url)
    // Without its article there is nothing on the back of the card, and nothing to check it by.
    if (!page || !cleanPage(page) || grim(h.text, h.title) || h.text.length > 240) continue
    const key = `hook:${h.title}`
    const fact = factEntry({ text: h.text, page, id: key, keys: [key], quality: 2.2 })
    const source = `${h.text} ${page.extract}`
    fact.recall = nameGame(h.text, page, source, [`${key}:recall`], key) || numberGuess(h.text, page, source, [`${key}:recall`], key)
    add(fact)
  }

  for (const page of uniquePages([...eventPages, ...articles.slice(0, 1), ...articles.slice(1).filter((p) => kindOf(p) === 'place' || kindOf(p) === 'landmark')])) {
    const s = strikingSentence(page)
    if (!s) continue
    const source = `${page.title}. ${page.extract}`
    if (claimProblem(s.text, source)) continue
    const key = `page:${page.title}:${hash(fingerprint(s.text)).slice(0, 10)}`
    // A fact turns over to its story, so one with nothing more to say is not a card.
    if (!storyOf(page, s.text) || /\bis (?:also )?the (?:national )?capital\b/i.test(s.text)) continue
    const fact = factEntry({ text: s.text, page, id: key, keys: [key], quality: (STRIKING.test(s.text) ? 1.2 : 0.7) + (kindOf(page) === 'person' ? -0.3 : 0), adapted: s.adapted })
    const guess = numberGuess(s.text, page, source, [key], key)
    fact.recall = guess || nameGame(s.text, page, source, [key], key)
    add(fact)
    add(guess)
  }

  // "The first World Cup" against a later one answers itself.
  const eventSides: Side[] = events.filter((e) => e.text.length <= 120 && !/\d{3}|^the first\b/i.test(e.text)).map((e) => ({
    label: e.text.replace(/\.$/, ''), note: null, value: e.year, shown: String(e.year), page: e.page, key: e.key, topics: topicsOf(e.text, e.page.description),
  }))
  for (const [a, b] of pairsOf(eventSides, 4, 200)) add(duelEntry('Which came first?', a, b, 'lower', '%a. %b.', 1.2))
  const people = playable.filter((p) => p.born && kindOf(p) === 'person').map((p) => ({
    label: nameOf(p), note: p.description.replace(/\s*\([^)]*\)/g, ''), value: p.born, shown: `born ${p.born}`, page: p, key: `born:${p.title}`, topics: topicsOf(p.description),
  }))
  for (const [a, b] of pairsOf(people.slice(0, 12), 4, 120, notFamily)) add(ofPeople(duelEntry(BORN_FIRST, a, b, 'lower', '%a. %b.', 1), thisYear))
  const places = known.filter((p) => p.at && kindOf(p) === 'place' && !/\b(?:country|region|province|county|state)\b/i.test(p.description.split(/\bin\b/)[0])).map((p) => ({
    label: nameOf(p), note: p.description, value: Math.round(p.at.lat * 10) / 10, shown: latitude(p.at.lat), page: p, key: `latitude:${p.title}`, topics: ['places'],
  }))
  for (const [a, b] of pairsOf(places.slice(0, 12), 3, 40)) add(duelEntry('Which is further north?', a, b, 'higher', '%a. %b.', 1.3))

  for (const p of known) add(spotEntry(p, known))

  const kept: Entry[] = []
  const per = new Map<string, number>()
  for (const e of out.sort((a, b) => b.quality - a.quality || a.id.localeCompare(b.id))) {
    const n = per.get(e.type) || 0
    if (n >= (LIMITS[e.type] ?? 4)) continue
    per.set(e.type, n + 1)
    kept.push(e)
  }
  return kept
}

export const latitude = (lat: number) => `${Math.abs(Math.round(lat * 10) / 10).toFixed(1)}° ${lat < 0 ? 'S' : 'N'}`

const uniquePages = (pages: Page[]) => [...new Map(pages.map((p) => [p.title, p])).values()]
