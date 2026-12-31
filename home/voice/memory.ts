// home/voice/memory.ts — "remember that…" on the speaker, written straight to the notes
// repo (docs/home.md → Voice → Saving to memory).
//
// The lane's `remember` tool writes one dated line, in the notes' own format, to a file
// picked here by kind: a fact, a preference or something that happened. The model words
// the line; it never names a path. Append only, through the bridge's note writer, and
// nothing that reads like a password, a code or a card is ever kept. The line is left for the
// notes' next commit, like every line the bridge writes there: a commit from here would race the
// agents working in that repository.
import { redactTokens } from '../../chat/redact.ts'
import { todayKey } from '../../dates/day-keys.ts'

export const MEMORY_KINDS = Object.freeze(['fact', 'preference', 'event'])
export const MEMORY_MAX = 500
const TOPIC_MAX = 40

export const SECRET_REFUSED = 'That sounds like a password, a code or a card number, and those are never kept in the notes. Tell him it was not saved.'

// Said out loud, a secret has no token shape to match, so the words around it decide, one
// sentence at a time. It errs towards refusing: a refused fact can be typed, while a code in
// the notes ends up in their git history. Every repeat is bounded, so a long text costs no more than its length.
const NUMBER_WORD = '(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)'
const ORDINARY_CODE = String.raw`(?<!\b(?:zip|area|postal|post|error|status|exit|promo|discount|country|dress|source|morse)\s)`
const FEW = String.raw`(?:\d(?:[ -]?\d){2}|\b${NUMBER_WORD}(?:[\s,-]{1,3}${NUMBER_WORD}){2}\b)`
const ANY_NUMBER = String.raw`(?:\d|\b${NUMBER_WORD}\b)`
const KEY = String.raw`(?:pin(?:\s+(?:number|code))?|log[- ]?in(?!\s+(?:page|screen|form|button|error|flow|bug)s?\b)|credentials?|pass\s?key|wi[- ]?fi\s+pass|(?:api|secret|private|access|recovery|encryption|wi-?fi|network|security)\s+(?:key|token|phrase|code)s?|cvv|cvc|seed\s+phrase|ssn|social(?:\s+security)?(?:\s+number)?)`
const PLACE = String.raw`\b(?:door|gate|garage|alarm|lock|lockbox|locker|safe|entry|access|building|unlock|keypad|shed|house|apartment|vault|padlock|bike|gym)\b`
// "Is on Friday", "is with Sam" says where or when, not what.
const NOT_A_VALUE = String.raw`(?!(?:on|in|at|with|under|behind|by|near|from|due|the same|not|changing|expir\w*|reset\w*|written|stored|saved|kept)\b)`
const SECRET_SAID = [
  // However it is put ("I use sunshine for my wifi password"), so any mention of one but these.
  String.raw`\bpass\s?(?:word|code|phrase)s?\b(?!\s+(?:manager|reset|policy|field|page|prompt)\b)`,
  // "The wifi key is sunshine42", "my pin's 4411".
  String.raw`\b${KEY}\b[^.!?]{0,60}?(?:\s(?:is|are|was)|['’]s|\s?[=:])\s+${NOT_A_VALUE}\S`,
  // "My new PIN 1234", "4411 is my PIN".
  String.raw`\b${KEY}\b[^.!?]{0,60}${FEW}`,
  String.raw`${FEW}[^.!?]{0,40}\b${KEY}\b`,
  // "The garage code is 4411", "the code for the garage is 4411", "4411 opens the garage code box".
  String.raw`${PLACE}[^.!?]{0,40}\b(?:code|combination|combo)\b[^.!?]{0,40}${ANY_NUMBER}`,
  String.raw`\b(?:code|combination|combo)\b[^.!?]{0,40}${PLACE}[^.!?]{0,40}${ANY_NUMBER}`,
  // "The gate code is open sesame".
  String.raw`${PLACE}\s+(?:code|combination|combo)(?:\s(?:is|was)|['’]s)\s+${NOT_A_VALUE}\S`,
  // "I use sunshine for my wifi key".
  String.raw`\b(?:use|used|using|set|put)\s+(?:\S{1,60}\s+){1,4}?for\s+(?:my|the|our|his|her|their)\s+(?:[\w'’-]+\s+){0,4}?${KEY}\b`,
  // "Sunshine is my wifi key", "twenty two eleven is my gate code".
  String.raw`\S\s+(?:is|as|was)\s+(?:my|the|our|his|her|their)\s+(?:[\w'’-]+\s+){0,4}?${KEY}\b`,
  String.raw`\S\s+(?:is|as|was)\s+(?:my|the|our|his|her|their)\s+(?:[\w'’-]+\s+){0,4}?${ORDINARY_CODE}(?:code|combination)\b`,
  // A code or combination of nothing in particular, but not a zip, area or error code.
  String.raw`${ORDINARY_CODE}\b(?:code|combination|combo)\b[^.!?]{0,40}${FEW}`,
  String.raw`${FEW}[^.!?]{0,20}\b(?:the|my|our)\s+(?:\w+\s+)?${ORDINARY_CODE}(?:code|combination)\b`,
  String.raw`\b(?:account|routing|card|passport|licen[cs]e)\s+(?:number|no)\b[^.!?]{0,40}${FEW}`,
  // A social security number, or a card number read out digit by digit.
  String.raw`\b\d{3}[ -]\d{2}[ -]\d{4}\b`,
  String.raw`\b${NUMBER_WORD}(?:[\s,-]{1,3}${NUMBER_WORD}){11}\b`,
  // 13 digits or more is a card; a phone number written with its country has at most 15 and a plus.
  String.raw`(?<![+\d][\d -]{0,3})\d(?:[ -]?\d){12}`,
].map((re) => new RegExp(re, 'i'))

/** Whether text reads like something the notes must never hold. */
export function holdsSecret(text) {
  const t = String(text ?? '')
  return redactTokens(t) !== t || SECRET_SAID.some((re) => re.test(t))
}

// One line, and no `|`, which separates the fields of a note line.
const field = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').replace(/\s*\|\s*/g, ', ').trim().slice(0, max).trim()

/** The line to write and the note it goes to: `{ path, title, line, text }`, or `{ error }`. */
export function memoryEntry({ text, topic, kind }: { text?: any; topic?: any; kind?: any }, { at, tz }: { at: number; tz: string }) {
  if (String(text ?? '').trim().length > MEMORY_MAX) return { error: `too long to keep as one memory: ${MEMORY_MAX} characters at most` }
  const said = field(text, MEMORY_MAX)
  if (said.length < 3) return { error: 'say what to remember' }
  if (!MEMORY_KINDS.includes(kind)) return { error: `kind is ${MEMORY_KINDS.join(', ')}` }
  const about = field(topic, TOPIC_MAX).toLowerCase() || 'note'
  const day = todayKey(new Date(at), tz)
  if (kind !== 'event') {
    return { path: kind === 'preference' ? 'profile/preferences.md' : 'profile/facts.md', title: kind === 'preference' ? '# Preferences' : '# Facts', line: `- ${day} | ${about} | ${said}`, text: said }
  }
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).formatToParts(new Date(at)).map((p) => [p.type, p.value]))
  return { path: `events/${day.slice(0, 7)}.md`, title: `# ${day.slice(0, 7)} Events`, line: `${day} ${parts.hour}:${parts.minute} ${parts.timeZoneName} | voice | ${about} | reported | ${said}`, text: said }
}

/**
 * A note with `line` added at its end: right under a line of the same kind, after a blank
 * line otherwise, and under `title` when the note is new. Null when it already says that.
 */
export function withLine(note, line, title) {
  const prev = String(note ?? '').replace(/\s*$/, '')
  if (!prev) return `${title}\n\n${line}\n`
  const rows = prev.split('\n')
  if (rows.some((row) => row.trim() === line)) return null
  const last = rows[rows.length - 1]
  const entry = /^(?:- )?\d{4}-\d{2}-\d{2}\b.*\|/
  return `${prev}\n${entry.test(last) && last.startsWith('- ') === line.startsWith('- ') ? '' : '\n'}${line}\n`
}

/**
 * `append(path, line, title)`: adds the line to a note (withLine), serialised per note;
 * answers `{ added }`. `audit(entry)`: one action-log line per memory saved, without its words.
 */
export function createVoiceMemory({ append, audit = () => {}, tz = 'UTC', now = () => Date.now() }: {
  append: (path: string, line: string, title: string) => Promise<{ added: boolean }>
  audit?: (entry: Record<string, any>) => void; tz?: string; now?: () => number
}) {
  async function save({ text, topic, kind, heard = '' }: { text?: any; topic?: any; kind?: any; heard?: string }) {
    // His own words too: the model may have reworded a password into something that passes.
    if (holdsSecret(text) || holdsSecret(topic) || holdsSecret(heard)) return { error: SECRET_REFUSED }
    const entry = memoryEntry({ text, topic, kind }, { at: now(), tz })
    if ('error' in entry) return entry
    const { path, line, title } = entry
    const { added } = await append(path, line, title)
    if (!added) return { ok: true, saved: entry.text, already: true }
    audit({ action: 'note.write', target: path, status: 'ok', summary: `Voice added a memory to ${path}` })
    return { ok: true, saved: entry.text }
  }

  return { save }
}

// Where a request can begin: the start, a new sentence, or after "and". So "did you save that
// to memory" and "do not save anything to memory" ask for nothing.
const REQUEST = String.raw`(?:^|[.?!;,:]\s*|\b(?:and|but|then|also|so)\s+)(?:(?:please|just|hey|totem|okay|ok|can you|could you|will you|would you|i(?:['’]d| would) like you to|i (?:want|need) you to|go ahead and)[\s,]+)*`
// "Remember that…", "add this to my memory", "make a note that…": he asked for a memory.
// "Remember to call Sam" is a reminder.
const ASKS = [
  String.raw`remember\b(?!\s+(?:to|when|how|what|where|who|why|the time)\b)`,
  String.raw`(?:note|jot down|write down|keep in mind|don['’]?t forget|save)\s+(?:down\s+)?(?:that|this|my)\b`,
  String.raw`(?:add|save|put|store|commit|write|log)\b[^.?!]{0,200}\b(?:to|in|into)\s+(?:my\s+|your\s+|the\s+)?(?:long[- ]term\s+)?memor(?:y|ies)\b`,
  String.raw`(?:make|take)\s+a\s+(?:mental\s+)?note\s+(?:that|of)\b`,
].map((re) => new RegExp(REQUEST + re, 'i'))
export const asksToRemember = (heard) => ASKS.some((re) => re.test(String(heard ?? '').trim()))

const KEPT = /\b(?:saved|noted|recorded|stored|remembered|added|written (?:it |that )?down|made a (?:mental )?note|(?:i['’]ll|i will) (?:remember|keep|note|make a note))\b|\bin (?:my|your|the) (?:memory|notes)(?: now)?[.!]*$/i
// Said to a request, these mean it was done, unless a real question follows ("Got it. Whose key?").
const YES_SIR = /^(?:got it|done|okay|ok|sure|will do|you got it|all set|consider it done)\b/i
// "It was not saved", but not "I'll remember that you don't like cilantro".
const NOT_KEPT = /(?:\b(?:not|never|cannot|unable to)|n['’]t)\s+(?:\w+\s+){0,2}?(?:sav|stor|keep|kept|not(?:e|ing)\b|remember|add|writ|record)/i
const ASKING = /^(?:should|shall|do|does|did|is|are|was|were|can|could|would|will|want|which|what|where|who|whose|when|how|anything)\b/i
/** Whether an answer to such a request says it was kept, a part at a time ("I saved it, but I didn't add a task"). */
export function claimsRemembered(speech) {
  const said = String(speech ?? '').trim().split(/(?<=[.!?])\s+/)
  const asks = said.some((s) => s.endsWith('?') && !/^(?:is there )?anything else\b/i.test(s))
  const parts = (s) => s.split(/[,;:]\s+|\s+(?:[-–—]+|but|and|though|although)\s+/i)
  const kept = (s) => !NOT_KEPT.test(s) && KEPT.test(s)
  // What it says before it starts asking.
  const before = (list) => { const at = list.findIndex((p) => ASKING.test(p)); return list.slice(0, at < 0 ? -1 : at) }
  return said.some((s) => s.endsWith('?')
    // "I saved it, anything else?", but not "Should it be added to a list, or saved as a note?".
    ? before(parts(s)).some(kept)
    : parts(s).some(kept) || (!asks && YES_SIR.test(s) && !NOT_KEPT.test(s)))
}
