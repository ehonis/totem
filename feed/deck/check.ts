// The checks that keep the deck honest (docs/feed.md → The deck). Code, never a
// model: a fact or a game that fails one is dropped.
//
// What a check proves is that a sentence's names, dates, numbers, units and
// superlatives are all in the source, that most of its other words are too, and
// that a game's right answer stands in a quoted span of the source while no wrong
// one is anywhere in it. It cannot prove the sentence puts them together the way
// the source does ("A beat B" and "B beat A" hold the same words): docs/feed.md
// says so, and every card links its source.

/** Straight quotes, plain spaces and hyphens, so two spellings of one text compare equal. Never shown. */
export const plain = (s: unknown) => String(s ?? '')
  .normalize('NFC')
  .replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"')
  .replace(/[‐‑‒–—−]/g, '-')
  .replace(/\s+/g, ' ').trim()

/** A text as it is shown: its own quotes and dashes, only the spacing tidied. */
export const neat = (s: unknown) => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim()

/** Lower case without accents. */
export const fold = (s: unknown) => plain(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** A text's words, folded. A possessive is its owner: "Halley's" and "James'" are "halley" and "james". */
const wordsOf = (s: unknown): string[] => (fold(s).match(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu) || []).map((w) => w.replace(/'s$/, ''))

const COMMON = new Set(('a about above across after again against all almost along already also although always am among an and another any are around as at away '
  + 'back be became because become been before began behind being below best better between both but by called came can could did do does done down during '
  + 'each either enough even ever every few for from full gave get gets given go goes got had half has have he her here him his how however if in instead into is it its '
  + 'just keep kept knew know known last later least less let like little long made make makes many may meet might more most much must name named nearly need never new next no nor not now '
  + 'of off often on once one only onto or other our out over own part people perhaps put rather really said same saw say says see she should show shows since so some someone something still such '
  + 'take takes than that the their them then there these they thing things this those though through to today together too took toward turned turns under unlike until up upon us use used uses usually '
  + 'very want was way we well went were what when where whether which while who whole whose why will with within without word words work would yet you your').split(' '))

/** A word cut to what its forms share, enough to match "climbers" to "climber". */
const stem = (w: string) => w.replace(/'s$|'$/, '').replace(/(?:ies|ied)$/, 'y').replace(/(?:ings?|edly|ed|es|ly|s|e)$/, '').slice(0, 7)

const contentWords = (s: unknown) => wordsOf(s).filter((w) => w.length > 3 && !COMMON.has(w) && !/^\d/.test(w))

/* -------------------------------------------------------------- numbers */

const UNITS: [RegExp, string][] = [
  [/^(?:km|kilomet(?:re|er)s?)\b/, 'km'], [/^(?:cm|centimet(?:re|er)s?)\b/, 'cm'], [/^(?:mm|millimet(?:re|er)s?)\b/, 'mm'],
  [/^(?:m|met(?:re|er)s?)\b/, 'm'], [/^(?:mi|miles?)\b/, 'mi'], [/^(?:ft|feet|foot)\b/, 'ft'], [/^inch(?:es)?\b/, 'in'],
  [/^(?:kg|kilograms?|kilos?)\b/, 'kg'], [/^(?:lbs?|pounds?)\b/, 'lb'], [/^(?:tonnes?|tons?)\b/, 't'],
  [/^(?:%|per ?cent\b)/, '%'], [/^(?:°|degrees?\b)/, 'deg'],
  [/^years?\b/, 'year'], [/^months?\b/, 'month'], [/^weeks?\b/, 'week'], [/^days?\b/, 'day'], [/^hours?\b/, 'hour'], [/^minutes?\b/, 'minute'], [/^seconds?\b/, 'second'],
  [/^(?:st|nd|rd|th)\b/, 'th'],
]
const SCALE: Record<string, number> = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12 }
const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const WORD_VALUE = new Map<string, number>([...ONES.map((w, i) => [w, i] as [string, number]), ...TENS.map((w, i) => [w, (i + 2) * 10] as [string, number])])
const NUMBER_WORD = [...ONES, ...TENS].join('|')
const NUMBER = new RegExp(`([$£€])?(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)|\\b(${NUMBER_WORD})\\b(?:[- ](${ONES.slice(1, 10).join('|')})\\b)?`, 'g')

export interface Found { value: number; unit: string | null; at: number; end: number }

/** Every number in a text, digits or words, with the unit after it and any "million". */
export function numbersIn(text: unknown): Found[] {
  const s = fold(text)
  const out: Found[] = []
  for (const m of s.matchAll(NUMBER)) {
    let value = m[2] ? Number(m[2].replace(/,/g, '')) : (WORD_VALUE.get(m[3]) ?? 0) + (m[4] && TENS.includes(m[3]) ? WORD_VALUE.get(m[4]) ?? 0 : 0)
    let end = m.index + m[0].length
    let rest = s.slice(end, end + 40)
    const scale = /^[- ]?(hundred|thousand|million|billion|trillion)\b/.exec(rest)
    if (scale) { value *= SCALE[scale[1]]; end += scale[0].length; rest = s.slice(end, end + 40) }
    const after = rest.replace(/^[- ]/, '')
    const unit = m[1] || UNITS.find(([re]) => re.test(after))?.[1] || null
    // "one" is a pronoun far more often than a count.
    if (m[3] === 'one' && !m[4] && !scale && !unit) continue
    out.push({ value: Math.round(value * 1e6) / 1e6, unit, at: m.index, end })
  }
  return out
}

const sameUnit = (claim: Found, source: Found[], sourceText: string) => source.some((f) => f.value === claim.value
  && (!claim.unit || f.unit === claim.unit || (!f.unit && UNITS.some(([re, u]) => u === claim.unit && wordsOf(sourceText).some((w) => re.test(w))))))

/* --------------------------------------------------------------- claims */

const MAX_CLAIM = 2_000
const MAX_SOURCE = 20_000

const SUPERLATIVE = /\b(?:first|last|only|never|always|none|nobody|second|third|half|twice|double|triple|quarter|dozen|best|worst|most|least|record|\p{L}{2,}est)\b/gu
const NOT_SUPERLATIVE = new Set('west east forest guest interest harvest request quest chest nest rest test contest protest priest arrest honest modest invest suggest northwest northeast southwest southeast midwest budapest everest'.split(' '))
const NEGATION = /\b(?:not|no|never|without|nor|cannot|failed|refused)\b|n't\b/

/**
 * Why a sentence is not carried by its source, or null when it is: every name,
 * date, number (with its unit), superlative and "not" in it must be in the source,
 * and most of its other words too.
 */
export function claimProblem(claim: string, source: string): string | null {
  if (claim.length > MAX_CLAIM) return 'too long'
  // Only the start of a very long source is read: what it leaves out can refuse a claim, never pass one.
  source = source.slice(0, MAX_SOURCE)
  const text = plain(claim)
  const have = new Set(wordsOf(source))
  const stems = new Set([...have].map(stem))
  for (const m of text.matchAll(/[\p{L}\p{M}][\p{L}\p{M}'-]*/gu)) {
    if (!/\p{Lu}/u.test(m[0])) continue
    const starts = /(?:^|[.!?:]["')]?\s+["'(]?|^["'(])$/.test(text.slice(0, m.index))
    for (const part of m[0].split('-')) {
      if (!/\p{Lu}/u.test(part)) continue
      const w = fold(part).replace(/'s$|'$/, '')
      if (!w || have.has(w)) continue
      if (starts && (COMMON.has(w) || WORD_VALUE.has(w) || stems.has(stem(w)))) continue
      if (w === 'i') continue
      return `name not in the source: ${part}`
    }
  }
  const numbers = numbersIn(source)
  for (const n of numbersIn(text)) if (!sameUnit(n, numbers, source)) return `number not in the source: ${n.value}${n.unit ? ` ${n.unit}` : ''}`
  const said = fold(text)
  for (const [w] of said.matchAll(SUPERLATIVE)) if (!NOT_SUPERLATIVE.has(w) && !have.has(w)) return `claim not in the source: ${w}`
  if (NEGATION.test(said) && !NEGATION.test(fold(source))) return 'the source does not say "not"'
  const content = contentWords(text)
  const known = content.filter((w) => have.has(w) || stems.has(stem(w))).length
  if (content.length >= 3 && known / content.length < 0.6) return 'too little of it is in the source'
  return null
}

/** Whether a quoted span stands in the source, word for word. */
export const quoted = (quote: unknown, source: string) => plain(quote).length >= 20 && fold(source).includes(fold(quote))

/* ---------------------------------------------------------------- games */

/** A text's words with every number as its value: "ten months" and "10 months" are one. */
function valued(text: string): string {
  const s = fold(text)
  let out = ''
  let from = 0
  for (const n of numbersIn(s)) {
    out += `${s.slice(from, n.at)} ${String(n.value).replace('.', 'point')} `
    from = n.end
  }
  return ` ${wordsOf(out + s.slice(from)).join(' ')} `
}

/** Whether `needle` stands in `text` as whole words; a number by its value. */
export function mentions(text: string, needle: string): boolean {
  const n = numbersIn(needle)
  if (n.length === 1 && !contentWords(needle).length) return numbersIn(text).some((f) => f.value === n[0].value)
  const words = valued(needle)
  return words.trim() !== '' && valued(text).includes(words)
}

/**
 * Why a game with options is not fair, or null: one right answer and no second one,
 * the right one in the quoted span, no wrong one in the source, nothing in the
 * question that gives it away.
 */
export function gameProblem({ question, options, right, source, quote = source, counts = [3, 4] }: {
  question: string; options: string[]; right: number; source: string; quote?: string; counts?: number[]
}): string | null {
  if (!counts.includes(options.length)) return 'wrong number of answers'
  if (!Number.isInteger(right) || !options[right]) return 'no right answer'
  if (options.some((o) => !plain(o) || plain(o).length > 160)) return 'an answer is empty or too long'
  const answer = options[right]
  for (let i = 0; i < options.length; i += 1) {
    for (let j = i + 1; j < options.length; j += 1) {
      if (mentions(options[i], options[j]) || mentions(options[j], options[i])) return 'two answers are the same'
    }
  }
  if (!mentions(quote, answer)) return 'the answer is not in the source'
  const numeric = (o: string) => numbersIn(o).length > 0 && !contentWords(o).length
  if (options.some((o) => numeric(o) !== numeric(answer))) return 'the answers are of different kinds'
  for (const [i, o] of options.entries()) if (i !== right && mentions(source, o)) return 'two answers are in the source'
  const tells = gives(question, answer, options)
  return tells ? `the question gives the answer away: ${tells}` : null
}

/** Places whose own adjective is not the name with an ending: "French" says France. */
const OWN_ADJECTIVE: Record<string, string[]> = {
  france: ['french'], spain: ['spanish', 'spaniard'], britain: ['british', 'briton'], england: ['english'], wales: ['welsh'], scotland: ['scottish', 'scots', 'scot'],
  ireland: ['irish'], netherlands: ['dutch'], holland: ['dutch'], flanders: ['flemish'], belgium: ['belgian'], switzerland: ['swiss'], portugal: ['portuguese'],
  denmark: ['danish', 'dane'], sweden: ['swedish', 'swede'], norway: ['norwegian'], finland: ['finnish', 'finn'], poland: ['polish'], czechia: ['czech'], slovakia: ['slovak'],
  croatia: ['croat'], serbia: ['serb'], greece: ['greek'], cyprus: ['cypriot'], turkey: ['turkish', 'turk'], lebanon: ['lebanese'], thailand: ['thai'], philippines: ['filipino', 'filipina'],
  myanmar: ['burmese'], laos: ['laotian', 'lao'], kazakhstan: ['kazakh'], uzbekistan: ['uzbek'], tajikistan: ['tajik'], turkmenistan: ['turkmen'], kyrgyzstan: ['kyrgyz'], afghanistan: ['afghan'],
  monaco: ['monegasque'], cornwall: ['cornish'], troy: ['trojan'], byzantium: ['byzantine'], thebes: ['theban'], venice: ['venetian'], florence: ['florentine'], naples: ['neapolitan'],
  moscow: ['muscovite'], manchester: ['mancunian'], liverpool: ['liverpudlian'], glasgow: ['glaswegian'],
}
/** A four-letter place and its adjective: Cuba and Cuban, Rome and Roman, Iran and Iranian, Peru and Peruvian. */
const shortAdjective = (asked: string, word: string) => word.length === 4 && !/^\d/.test(word)
  && [word, word.replace(/[aeiou]$/, '')].some((w) => asked.startsWith(w) && /^(?:i|n|an|ian|ean|vian|ese|nese|ish)$/.test(asked.slice(w.length)))
/** "Parisian" says Paris and "French" France: the same place or name in another form, either way round. */
const saysWord = (asked: string, word: string) => asked === word
  || (word.length >= 5 && !/^\d/.test(word) && asked.startsWith(word.slice(0, -1)))
  || shortAdjective(asked, word) || shortAdjective(word, asked)
  || !!OWN_ADJECTIVE[word]?.includes(asked) || !!OWN_ADJECTIVE[asked]?.includes(word)

/** The word of the answer a question gives away, or null. A word every answer shares gives nothing away. */
export function gives(question: string, answer: string, options: string[] = []): string | null {
  if (mentions(question, answer)) return answer
  const asked = [...new Set(wordsOf(question))]
  // "Lee" in "Lee's first film" says Bruce Lee: three letters are enough here.
  for (const w of wordsOf(answer).filter((x) => x.length > 2 && !COMMON.has(x) && !/^\d/.test(x))) {
    if (asked.some((a) => saysWord(a, w)) && !(options.length && options.every((o) => wordsOf(o).includes(w)))) return w
  }
  for (const n of numbersIn(answer)) if (numbersIn(question).some((q) => q.value === n.value)) return String(n.value)
  return null
}

/* ----------------------------------------------------------- left out */

// This is the fun part of his day: atrocities, deaths, disasters, medical claims and
// party politics are left out whole, a harmless entry now and then with them.
// Each line starts at the start of a word, so a prefixed form ("imprisoned", "enslaved")
// is written out; one with no end mark takes every ending.
const GRIM = new RegExp([
  // violence and death
  '\\b(?:kill|murder|massacr|assassinat|execut(?:ed|ions?)\\b|genocid|(?:homi|sui|patri|matri|fratri|infanti|regi|femi)cid|(?:man)?slaughter|slain\\b|slay|pogrom|bloodshed|bloodbath|blood(?:y|iest)\\b|behead|decapitat|guillotin|electrocut|gallows|firing squad|lynch|stabb|strangl|suffocat|asphyxi|poison|ambush|shoot(?:ings?|ers?|s)?\\b|shot\\b|shootdown|gun(?:m[ae]n|shot|fire|fight|point|ned)|(?:fire|car|dive|truck)?bomb|(?:un)?explo[sd]|(?:counter|bio|eco)?terror|hijack|hostage|kidnap|abduct|tortur|rap(?:es?|ed|ing|ists?)\\b|(?:homo|bi|trans)?sexual|incest|p(?:a)?edophil|prostitut|crucif|martyr|hanged|hanging|klan\\b|atroci|exterminat|annihilat|devastat|destr(?:oy|uct)|shelled|shelling|demolish|assault|abus(?:e[ds]?|ers?|ive|ing)\\b|harass|molest|corpse|cadaver|coffin|funeral|grave(?:s|yard)?\\b|cemeter|burial|cremat|tomb|buried)',
  '\\b(?:dead(?:ly|liest)?|deaths?|die[ds]?|dying|fatal|lethal|mortal(?:ity|ly|\\s+wound)|casualt|victim|mourn|perish|drown|wound|injur|maim|paraly[sz]|amputat|bodies|(?:unidentified|dead|headless) body|body\\b[^.]{0,60}\\bfound\\b|remains (?:were|was) found|burn(?:ed|t|ing)|starv|stillborn|miscarr)',
  // war and force
  '\\b(?:wars?|warfare|wartime|(?:post|pre|inter|anti)war\\b|battles?|ww(?:1|2|i|ii)\\b|conflict|ceasefire|combat|fought\\b|invasions?|invad|sieges?|besieg|blockad|troops|army|armies|(?:para|de)?militar|militant|militia|guerrilla|infantry|cavalry|artillery|regiment|battalion|garrison|torpedo|navy|naval|air ?(?:strikes?|raids?)|blitz|bombard|missile|nuclear weapon|weapon|firearm|soldier|(?:counter)?attack|(?:counter)?offensive|rebel|revolt|uprising|(?:counter)?insurg|insurrect|riots?|unrest\\b|mutin|coup|overthr[eo]w|depos(?:ed|ing)\\b|(?:french|russian|iranian|haitian|october|february|cultural|counter)[- ]?revolution|revolutionar(?:ies\\b|y (?:organi[sz]|group|war|guard|movement|army|leader|party))|jihad|(?:de)?nazi|holocaust|concentration camp|death camp|labou?r camp|gulag|intern(?:ed|ment)\\b|(?:anti|neo)?fascis|(?:en|anti)?slav(?:e|ing)|apartheid|segregat|racis|antisemit|supremac|ethnic cleansing|trail of tears|forced (?:labou?r|removals?|march)|expel|expuls|occup(?:ied by|ation)|surrender|captur|recaptur|(?:re)?conque(?:r|st)|crusad|persecut|(?:im)?prison|penitentiar|jail|incarcerat|detain|detention|(?:re)?arrest|dissident|subversi|treason|espionage|sp(?:y|ies)\\b|cia\\b|covert|(?:ex)?convict|sentenced|indict|acquit|manhunt|outlaw|robber|heist|theft|thieves|stole\\b|stolen|loot(?:ed|ing)|smuggl|fraud|embezzl|brib|crime|criminal|gang)',
  // disasters
  '\\b(?:disaster|crash|collaps|(?:ship)?wreck|sinks?\\b|sank|sunk\\b|sinking|capsiz|(?:ran|run) aground|founder(?:ed at|ing)\\b|(?:earth|sea|mega)?quakes?\\b|aftershock|tsunami|hurricane|tornado|cyclon|typhoon|flood|blizzard|drought|heat ?wave|wildfire|fires?\\b|arson|ablaze|inferno|avalanche|landslide|mudslide|lahar|famine|stampede|crowd crush|catastroph|accident|derail|evacuat|refugee|displaced|missing\\b|disappear|meltdown|contaminat|(?:oil|chemical|waste|ash) spill|slurry|ruptur)',
  // medicine
  '\\b(?:cancer|carcinom|melanom|leuka?em|lymphom|tumou?r|disease|epidemic|pandemic|plague|(?:corona|retro|entero|adeno)?virus|(?:un)?vaccin|(?:re)?infect|(?:neuro|micro|psycho)?surg(?:ery|ical|eon)|syndrome|disorder|medication|(?:chemo|radio|psycho|physio|immuno)?therap|clinical|(?:in|out)?patients?\\b|(?:mis|un)?diagnos|cure[sd]?\\b|symptom|diabet|heart (?:attack|failure)|stroke\\b|overdos|drugs?\\b|opioid|heroin\\b|cocaine|abortion|pregnan|dementia|alzheimer|parkinson|autis|(?:anti)?depress(?:ion|ant)|insan(?:e|ity)\\b|asylum|psychiatr|weight loss|supplement|cholera|malaria|tubercul|typhoid|typhus|ebola|measles|smallpox|polio\\b|leprosy|influenza|covid|hiv\\b|obes|addict|(?:bio|para)?medical|hospital)',
  // party politics
  '\\b(?:(?:re)?elect(?:ed|ions?|oral)\\b|referendum|plebiscite|president|prime minister|chancellor|parliament|congress|senat|(?:geo|a)?politic|republicans?\\b|democrats?\\b|conservative party|labour party|(?:anti)?communis|(?:anti)?socialis|marxis|part(?:y|ies) leader|legislat|impeach|resign|abdicat|dictator|regime|(?:inter)?government|minister|sanction|sedition|(?:im|e)migra(?:nt|tion)|deport|exiled?\\b|protest|(?:labou?r|general|hunger|organi[sz]ed) strikes?\\b|embargo|independent state|gaza\\b|demonstrators|annex|secession|secede|separatis|nationalis|sovereignty|independence|treaty|ceded|congressm[ae]n|cabinet\\b|conservatives?\\b|left-wing|right-wing|far-right|far-left|activis[tm]|partisan|gun control)',
].join('|'), 'i')

/** Whether a text is about something the deck leaves out. */
export const grim = (...texts: unknown[]) => texts.some((t) => t != null && GRIM.test(fold(t)))

/* -------------------------------------------------------------- repeats */

/** What a fact is about, order and small words gone: how a reworded repeat is known. */
export function fingerprint(text: string): string {
  return [...new Set([...contentWords(text).map(stem), ...numbersIn(text).map((n) => String(n.value))])].sort().join(' ')
}

/** Whether two fingerprints are the same fact told twice. */
export function sameFact(a: string, b: string): boolean {
  if (!a || !b) return false
  if (a === b) return true
  const x = a.split(' ')
  const y = new Set(b.split(' '))
  const shared = x.filter((w) => y.has(w)).length
  const small = Math.min(x.length, y.size)
  return shared / (x.length + y.size - shared) >= 0.6 || (small >= 5 && shared / small >= 0.8)
}
