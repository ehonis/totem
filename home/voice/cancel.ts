import { addDays, todayKey } from '../../dates/day-keys.ts'
import { WEEKDAYS } from '../alarms/spec.ts'
import { alarmCommand, clauses, command, ONES, plain, ringClauses, TENS, withoutDurations } from './alarms.ts'

// Which alarms a spoken cancel means, read from his words and never from the model's. Every
// word of the request has to be one known here: a word that is not ("for work", "next week")
// might leave some out, so it cancels nothing and Totem asks. A cancel is one alarm, one group
// ("my morning alarms") or all of them, said on its own: with "and" in it, whose day or time is
// whose, and what else he wants, is a guess.

interface Pick {
  all: boolean // "all", "every" or "alarms": each one that fits, rather than the only one
  pointing: boolean // "those", "both": the ones just spoken of, which the words do not say
  count: number | null // "all three"
  time: { hour: number; minute: number; half: 'a' | 'p' | null } | null
  day: string | null // today, tomorrow, tonight, or a WEEKDAYS name
  part: string | null // morning, afternoon, evening, night
  once: boolean
  repeating: boolean
  justSet: boolean // "the alarm I just set": never the one ringing
}
export interface CancelRequest {
  pick: Pick
  except: Pick | null
  stop: boolean // "stop" or "turn off", which for an alarm going off means that ring
}

const MINUTE_WORDS = [...Object.keys(TENS).slice(0, 4).map((t) => `${t}(?: (?:${ONES.slice(1, 10).join('|')}))?`), ...ONES.slice(10).reverse(), `(?:oh|o) (?:${ONES.slice(1, 10).join('|')})`].join('|')
const HOUR_WORDS = ONES.slice(1, 13).reverse().join('|')
const HALF = '(?: ?([ap]) ?m)?'
const TIME = new RegExp(`^(?:(\\d{1,2}):(\\d\\d)|(\\d{1,2})(\\d\\d)|(\\d{1,2})|(${HOUR_WORDS})(?: (${MINUTE_WORDS}))?)(?: oclock)?${HALF}(?= |$)`)
// "Two morning alarms" are two of them, not one at 2 AM.
const SORT = '(?: (?:morning|afternoon|evening|night|repeating|recurring|scheduled|active|set))*'
const COUNT = new RegExp(`^(?:all (?:of )?(?:(?:the|my|these|those) )?([2-9]|${ONES.slice(2, 10).join('|')})(?= of\\b|${SORT} alarms\\b)|(?:(?:the|my|these|those) )?([2-9]|${ONES.slice(2, 10).join('|')})(?=${SORT} alarms\\b))`)
const SOME_OF = new RegExp(`^(?:\\d{1,2}|${ONES.join('|')}) of\\b`)
const DAY = new RegExp(`^(today|tonight|tomorrow|(?:${WEEKDAYS.join('|')})(?:s|nes|rs|ur)?day)s?(?= |$)`)

const numberIn = (words: string) => words.split(' ').reduce((sum, w) => sum + (TENS[w] ?? Math.max(0, ONES.indexOf(w))), 0)

function readPick(words: string): Pick | null {
  const pick: Pick = { all: false, pointing: false, count: null, time: null, day: null, part: null, once: false, repeating: false, justSet: false }
  let rest = words.trim()
  let last = '' // the small word before this one
  let noun = false
  const take = (pattern: RegExp) => {
    const m = pattern.exec(rest)
    if (m) rest = rest.slice(m[0].length).trimStart()
    return m
  }
  const count = take(COUNT)
  if (count) Object.assign(pick, { all: true, count: numberIn(count[1] || count[2]) || Number(count[1] || count[2]) })
  while (rest) {
    let m
    const before = last
    last = ''
    // "One of my alarms" is some of them, and not which.
    if (SOME_OF.test(rest)) return null
    // "The seven o'clock one": a "one" with no time after it is an hour only in "at one".
    if (!/^(?:at|for)$/.test(before) && take(new RegExp(`^ones?(?= |$)(?! (?:oclock|[ap] ?m|${MINUTE_WORDS})\\b)`))) noun = true
    else if ((m = take(TIME))) {
      const hour = Number(m[1] ?? m[3] ?? m[5] ?? numberIn(m[6]))
      const minute = Number(m[2] ?? m[4] ?? (m[7] ? numberIn(m[7]) : 0))
      if (pick.time || hour > 23 || minute > 59 || (m[8] && (hour > 12 || !hour))) return null
      pick.time = { hour, minute, half: m[8] || null }
    } else if ((m = take(/^(noon|midnight)(?= |$)/))) {
      if (pick.time) return null
      pick.time = { hour: 12, minute: 0, half: m[1] === 'noon' ? 'p' : 'a' }
    } else if ((m = take(DAY))) {
      if (pick.day) return null
      pick.day = /^to/.test(m[1]) ? m[1] : m[1].slice(0, 3)
    } else if ((m = take(/^(morning|afternoon|evening|night)s?(?= |$)/))) {
      if (pick.part) return null
      pick.part = m[1]
    } else if (take(/^(?:all|every|each|everything)(?: (?:single )?one)?(?= |$)/)) pick.all = true
    else if (take(/^(?:alarms|them)(?= |$)/)) pick.all = noun = true
    else if (take(/^alarm(?= |$)/)) noun = true
    else if (take(/^(?:these|those|both)(?= |$)/)) pick.pointing = true
    else if (take(/^once(?= |$)/)) pick.once = true
    else if (take(/^(?:repeating|recurring)(?= |$)/)) pick.repeating = true
    else if (noun && take(/^(?:that )?(?:i|ive|i have|you|youve)(?: only)? just (?:set|made|added|created)(?= |$)/)) pick.justSet = true
    // "Set" says which alarms only as in "my set alarms" or "the alarm I have set for 7".
    else if (take(noun ? /^(?:(?:i have|ive)(?: got)? )?set(?= (?:for|at|on)\b|$)/ : /^set(?= alarms?\b)/)) continue
    else if ((m = take(/^(the|my|a|an|that|this|for|at|on|in|of|single|scheduled|active|just)(?= |$)/))) last = m[1]
    else return null
  }
  // Which ones those are, Totem does not know: with several set, he is asked.
  if (pick.justSet) pick.all = false
  return pick
}

const named = (p: Pick) => Boolean(p.time || p.day || p.part || p.once || p.repeating)

const EXCEPT = / (?:except|except for|but not|apart from|besides|other than)(?= )/
const VERB = 'cancel|delete|remove|clear|erase|disable|get rid of|stop|(?:turn|switch|shut) off'
const LEAD = new RegExp(`^(?:(?:good ?(?:night|morning)|no(?= (?:(?:actually|just|go ahead and) )*(?:${VERB})\\b)|yes|yeah|actually|just|go ahead and|i (?:want|need|would like)(?: you)? to|id like(?: you)? to) )+`)
const SURE = /^(?:cancel|delete|remove|clear|erase|disable|get rid of)$/
// "Cancel my alarm. Set for 8.": a new request, not more about the one before it.
const SET_ANEW = /(?:[.,;!?]|\b(?:and|then))\s+set\b/i

/** One clause that is a cancel and nothing else. `bare`: an answer needs no verb and no "alarm"; `turnOff`: it answers "turn off". */
function readClause(text: string, bare: boolean, turnOff = false): CancelRequest | null {
  if (SET_ANEW.test(text)) return null
  // "No, all of them" corrects; "no alarms" does not.
  const said = command(text.replace(/^\s*no\s*[,.!]\s*/i, '')).replace(LEAD, '').replace(/ for me$/, '')
  let m = new RegExp(`^(${VERB})(?: (.*))?$`).exec(said)
  let [verb, target] = m ? [m[1], m[2] || ''] : ['', '']
  if (!m && (m = /^(?:turn|switch|shut) (.*) off$/.exec(said))) [verb, target] = ['off', m[1]]
  if (!m) {
    if (!bare) return null
    target = said
  }
  if (!bare && !/\balarms?\b/.test(target)) return null
  const [wanted, ...left] = target.split(EXCEPT)
  const pick = readPick(wanted)
  const except = left.length ? readPick(left[0]) : null
  if (!pick || left.length > 1 || (left.length && !(except && named(except)))) return null
  const stop = verb ? !SURE.test(verb) : turnOff
  // "Turn off the alarm" with nothing ringing may be about the one just stopped.
  if (stop && !pick.all && !named(pick) && !pick.justSet) return null
  return { pick, except, stop }
}

const YES = /^(?:(?:yes|yeah|yep|yup|sure|correct|right|do it|go ahead|please do|thats right|please)(?: |$))+$/

/**
 * What he asked to cancel, or null when his words are not a cancel Totem can be sure of.
 * `question`: what Totem just asked about alarms, which "yes", "seven" or "all of them" answers.
 */
export function cancelRequest(said: string, question = ''): CancelRequest | null {
  const heard = String(said || '').replace(/\b([ap])\.m\b\.?/gi, '$1m').trim()
  if (heard.length > 200) return null
  const asked = plain(String(question).split(/(?<=[.!?])\s+/).at(-1))
  if (asked && YES.test(plain(heard))) {
    return readClause(asked.replace(/^(?:so )?(?:do you want|would you like|should i|shall i|want)(?: me)?(?: to)? /, '').replace(/\byours?\b/g, 'my'), false)
      ?? readClause(asked.replace(/\byour\b/g, 'my'), /^(?:cancel|delete|remove|turn off)\b/.test(asked))
  }
  return readClause(heard, Boolean(asked) && /\b(?:cancel|delete|remove|turn off)\b/.test(asked), /\bturn off\b/.test(asked))
}

const weekdayOf = (day: string) => WEEKDAYS[new Date(day).getUTCDay()]

/** The alarms of `on` that fit; `repeats` holds repeating ones he named a single day of. */
function fitting(pick: Pick, on, today: string) {
  const tomorrow = addDays(today, 1)
  const { time, day, part } = pick
  const fits = []
  const repeats = []
  for (const alarm of on) {
    const [hour, minute] = alarm.time.split(':').map(Number)
    if (time && !(time.minute === minute
      && (time.half ? time.hour % 12 + (time.half === 'p' ? 12 : 0) === hour : time.hour > 12 || !time.hour ? time.hour === hour : time.hour % 12 === hour % 12))) continue
    const small = hour < 5
    if (part && !{ morning: hour < 12, afternoon: hour >= 12 && hour < 18, evening: hour >= 17, night: hour >= 18 || small }[part]) continue
    if (pick.repeating && !alarm.days?.length) continue
    if (alarm.days?.length) {
      const weekday = day && (day === 'today' || day === 'tonight' ? weekdayOf(today) : day === 'tomorrow' ? weekdayOf(tomorrow) : day)
      if (weekday && !alarm.days.includes(weekday)) continue
      // "My Monday alarm" is all of one that rings only on Mondays; "tomorrow's" is one ring of it.
      if (pick.once || (day && (alarm.days.length > 1 || /^to/.test(day)))) repeats.push(alarm)
      else fits.push(alarm)
    } else if (!day || (day === 'today' ? alarm.date === today : day === 'tomorrow' ? alarm.date === tomorrow
      : day === 'tonight' ? (alarm.date === today && (hour >= 17 || small)) || (alarm.date === tomorrow && small) : weekdayOf(alarm.date) === day)) fits.push(alarm)
  }
  return { fits, repeats }
}

/**
 * Of the alarms going off, the ones a "stop the 7 AM alarm" is about: it ends that ring, never the
 * schedule. "My morning alarms" are also the ones still to come, so those are a cancel.
 */
export function stopsRing(request: CancelRequest | null, going, today: string) {
  if (!request?.stop || request.except || request.pick.all || request.pick.justSet) return []
  const { day } = request.pick
  if (day && day !== 'today' && day !== 'tonight' && day !== weekdayOf(today)) return []
  const { fits, repeats } = fitting(request.pick, going, today)
  return [...fits, ...repeats]
}

/** A clause gives the time of one of the alarms going off: "keep the 7 AM alarm ringing". */
function saysTimeOf(clause: string, going, today: string) {
  const words = plain(clause).split(' ')
  return words.some((_, i) => {
    const pick = /^(?:noon|midnight)\b/.exec(words.slice(i).join(' ')) || TIME.exec(words.slice(i).join(' '))
    const found = pick && readPick(pick[0])
    return Boolean(found?.time) && fitting(found, going.map((a) => ({ ...a, days: null })), today).fits.length > 0
  })
}

const AT_ONE = new RegExp(`\\b(at|for|to|by) one(?= |,|$)(?! (?:${MINUTE_WORDS}|oclock|[ap] ?m)\\b)`, 'g')
const PAST = { five: 5, ten: 10, quarter: 15, twenty: 20, half: 30 }
const PAST_OR_TO = new RegExp(`\\b(${Object.keys(PAST).join('|')}) (past|to|till|of) (\\d{1,2}|${HOUR_WORDS})\\b(?!:)`, 'g')
const pastOrTo = (_, part: string, way: string, said: string) => {
  const hour = Number(said) || numberIn(said)
  return way === 'past' ? `${hour}:${String(PAST[part]).padStart(2, '0')}` : `${(hour + 11) % 12 || 12}:${60 - PAST[part]}`
}
/** He said this "HH:MM" himself, "8 30", "half past eight", "quarter to nine" and "at one" included, in either half of the day when he named none. */
export const saysClock = (heard: string, time: string) => /^\d{1,2}:\d\d$/.test(time)
  && saysTimeOf(withoutDurations(heard).replace(/(\d)ish\b/g, '$1').replace(PAST_OR_TO, pastOrTo).replace(/\b(\d{1,2}) (\d\d)\b/g, '$1$2').replace(AT_ONE, '$1 1'), [{ time }], '2000-01-01')

const THIS_RING = /^(?:(?:just|only|yes|yeah) )*(?:(?:the|this|that) )?(?:ringing|current) (?:one|alarm)$|^(?:(?:just|only|yes|yeah) )*(?:this|that|the) (?:one|alarm)(?: (?:thats |that is )?(?:ringing|going off))?$/
// "The ringing one", "this one": an answer to WHICH_OFF, with no verb of its own.
const ringWords = (heard: string, question: string) => (/\bturn off\b/i.test(question) && THIS_RING.test(plain(heard)) ? 'turn off the alarm' : heard)
/** His words hold a stop an alarm going off could be the object of: worth asking Home Assistant whether one is. */
export const mayStopRing = (heard: string, question = '') => clauses(ringWords(heard, question)).some((part) => alarmCommand(part)?.kind === 'stop' || cancelRequest(part)?.stop)
  || Boolean(ringClauses(ringWords(heard, question), () => [], true)?.stop)
/**
 * What of the alarms going off his whole request lets a stop end, whatever the model chose: `ids`
 * (null for all of them), or null when it spares an alarm, or names one Totem cannot place.
 * `stop`: he said the stop itself. `more`: he also asked to cancel others.
 */
export const ringAsked = (heard: string, going, today: string, lone = going.length < 2, question = '', sounding = going) =>
  ringClauses(ringWords(heard, question),
    (clause) => stopsRing(cancelRequest(clause), going, today).map((a) => a.id), lone, (clause) => saysTimeOf(clause, sounding, today))

export const WHICH_ALARM = 'Which alarm should I cancel: the time of one, or all of them?'
// While one rings, "the 7 one" in answer ends that ring and keeps its schedule.
export const WHICH_OFF = 'Which alarm should I turn off: the time of one, or all of them?'
// Beside a new alarm it is never a question: "all of them" would take the new one too.
export const CANCEL_ALONE = "I haven't canceled any alarms. Ask me for that on its own."
export const ONE_AT_A_TIME = "I haven't canceled or set any alarms. Ask me for one at a time."
const NO_SUCH_ALARM = "I don't see an alarm like that, so I canceled nothing."

/**
 * The alarms a request means: `ids` (null for every one), `say` when only he can tell, or
 * `oneDay` when it is a single day of a repeating alarm.
 */
export function resolveCancel(request: CancelRequest | null, on, today: string): { ids: string[] | null } | { say: string } | { oneDay: true } {
  if (!request) return { say: WHICH_ALARM }
  const { pick, except } = request
  // Nothing is set: a named one is not whatever may still be ringing.
  if (!on.length) return { ids: named(pick) ? [] : null }
  if (!named(pick)) {
    if (pick.pointing || (pick.count && pick.count !== on.length) || (except && !pick.all)) return { say: WHICH_ALARM }
    if (pick.all && !except) return { ids: null }
  }
  const { fits, repeats } = fitting(pick, on, today)
  const kept = except ? fitting(except, on, today) : null
  if (kept && (kept.repeats.length || !kept.fits.length)) return { say: WHICH_ALARM }
  const which = (some) => ({ say: `You have ${new Intl.ListFormat('en').format(some.slice(0, 4).map((a) => describe(a, today)))}. Which alarm should I cancel?` })
  if (repeats.length) return !fits.length || pick.all || pick.once ? { oneDay: true } : which([...fits, ...repeats])
  const picked = fits.filter((a) => !kept?.fits.includes(a))
  if (!picked.length) return { say: NO_SUCH_ALARM }
  if (!pick.all && picked.length > 1) return which(picked)
  if (pick.count && pick.count !== picked.length) return { say: WHICH_ALARM }
  return { ids: picked.map((a) => a.id) }
}

function describe(alarm, today: string) {
  const clock = new Date(`2000-01-01T${alarm.time}:00Z`).toLocaleTimeString('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' })
  if (alarm.days?.length) return `a repeating ${clock} alarm`
  const day = alarm.date === today ? 'today' : alarm.date === addDays(today, 1) ? 'tomorrow'
    : `on ${new Date(alarm.date).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' })}`
  return `one at ${clock} ${day}`
}
