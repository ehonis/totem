import { addDays, todayKey } from '../../dates/day-keys.ts'

export function alarmQuestion(text: string) {
  const q = text.toLowerCase().replace(/[.,!?]/g, '').replace(/\s+/g, ' ').trim()
    .replace(/^(?:hey )?(?:totem )?(?:(?:can|could|would) you (?:tell me )?)?(?:please )?/, '')
    .replace(/ please$/, '').replace(/\bcurrently /, '').replace(/ (?:right now|currently|now)$/, '')
  if (/^(?:when(?:'s| is)|what time is|what(?:'s| is)) (?:my |the )?next alarm(?: set for)?$/.test(q)) return 'next'
  if (/^are (?:any |my )?alarms (?:active|on|set|enabled)$/.test(q)
    || /^have i set (?:an |any )?alarms?$/.test(q)
    || /^(?:what|which|how many) (?:active |enabled )?alarms? (?:do i have|have i got|are there|are set|are active|are on)(?: set| on| active| enabled)?$/.test(q)
    || /^(?:do i have|are there) (?:any |an )?(?:active |enabled )?alarms?(?: set| on| active| enabled)?$/.test(q)
    || /^(?:(?:list|show|read|tell me) )?(?:my |all my )?(?:active |enabled )?alarms$/.test(q)
    || /^what (?:time )?are my (?:active |enabled )?alarms(?: set for)?$/.test(q)) return 'all'
  return null
}

// ---- alarm commands said whole --------------------------------------------------------
// Matched against the whole utterance and run without the model: stopping an alarm that is
// going off cannot wait on one, or be guessed at by one. Anything with more in it ("cancel
// all alarms except seven") matches nothing here and goes to the model.

export const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
  'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen']
export const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 }
const NUM = `(?:\\d{1,4}(?:point\\d{1,2})?|(?:${Object.keys(TENS).join('|')})(?: (?:${ONES.slice(1, 10).join('|')}))?|${ONES.slice(1).reverse().join('|')}|a couple(?: of)?|an?)`
const DURATION = `(?:(?:a )?half (?:an )?hour|${NUM} and a half hours?|${NUM} hours?(?: and a (?:half|quarter)| (?:and )?${NUM} min(?:ute)?s?)?|${NUM} min(?:ute)?s?)`

export const plain = (text) => String(text || '').normalize('NFKC').toLowerCase().replace(/['’]/g, '')
  .replace(/(?<!\d)\.(?=\d)/g, '0.').replace(/(\d)\.(\d)/g, '$1point$2').replace(/[.,!?;\s-]+/g, ' ').trim()
export const command = (text) => plain(text).replace(/^(?:(?:hey|ok|okay|alright|please|totem|i said|(?:can|could|would|will) you)\s+)+/, '')
  .replace(/(?:\s+(?:please|totem|(?<!from )(?:right )?now|thanks|thank you))+$/, '')

function numberOf(words) {
  if (/^\d/.test(words)) return Number(words.replace('point', '.'))
  if (words === 'a' || words === 'an') return 1
  if (words.startsWith('a couple')) return 2
  const [first, second] = words.split(' ')
  return Object.hasOwn(TENS, first) ? TENS[first] + (second ? ONES.indexOf(second) : 0) : ONES.indexOf(first)
}

/** What he said without the lengths of time in it, which are no times of day. */
export const withoutDurations = (text: string) => plain(text).replace(new RegExp(`\\b${DURATION}\\b`, 'g'), ',')
/** A DURATION in whole minutes, or null outside what an alarm takes (a minute to a day). */
function minutesOf(duration) {
  const hours = new RegExp(`^(${NUM}) (?:and a half )?hours?`).exec(duration)
  const minutes = new RegExp(`(${NUM}) min(?:ute)?s?$`).exec(duration)
  const total = /^(?:a )?half (?:an )?hour$/.test(duration) ? 30
    : Math.round((hours ? numberOf(hours[1]) * 60 : 0) + (/and a half/.test(duration) ? 30 : /and a quarter/.test(duration) ? 15 : 0) + (minutes ? numberOf(minutes[1]) : 0))
  return total >= 1 && total <= 1440 ? total : null
}

const ROUGHLY = '(?:(?:like|about|around) )?'
const SET = '(?:set|create|add|make|start|i need|i want|give me)(?: me)?(?: (?:an?|the|my|another|new))*'
const RELATIVE = [
  new RegExp(`^${SET} alarm (?:(?:to go off|to ring) )?(?:(?:for|in) )?${ROUGHLY}(${DURATION})(?: from now)?$`),
  new RegExp(`^(?:${SET} )?(${DURATION}) alarm$`),
  new RegExp(`^(?:an? )?alarm (?:for |in )?${ROUGHLY}(${DURATION})(?: from now)?$`),
  new RegExp(`^wake (?:me|us)(?: up)? (?:in )?${ROUGHLY}(${DURATION})(?: from now)?$`),
]

// "These", "those" and "both" mean the ones just spoken of, so only a stop takes them: which
// ones a cancel means is for the model, which has the conversation.
const EVERY = '(?:all|every|each)(?: (?:single|of))?(?: (?:the|my))?'
const BOTH = '(?:(?:all|both)(?: of)? (?:these|those)|both(?: of)?(?: (?:the|my))?)'
const THE = '(?:the|my|this|that|these|those)(?: (?:damn|stupid|freaking|goddamn))?'
const SET_ONES = '(?: (?:set|scheduled|active))?'
const EVERY_ALARM = `(?:${EVERY}${SET_ONES} alarms?)`
const THE_ALARMS = `(?:(?:(?:the|my) )?${SET_ONES.replace(' (', '(').replace('))?', ') )?')}alarms)`
const OFF = '(?:turn off|switch off|shut off|stop)'
// Only for good, whatever is ringing: a verb that means it, or every one of them.
const CANCEL_ALL = new RegExp(`^(?:(?:cancel|delete|clear|remove|erase|get rid of|disable) (?:${EVERY_ALARM}|${THE_ALARMS})|(?:turn off|switch off|shut off) ${EVERY_ALARM}|(?:turn|switch|shut) ${EVERY_ALARM} off)$`)
// The ones going off, or with nothing ringing, all of them.
const STOP_OR_CANCEL = new RegExp(`^(?:${OFF} (?:${EVERY_ALARM}|${THE_ALARMS})|(?:turn|switch|shut) ${THE_ALARMS} off)$`)
const STOP_ALARM = new RegExp(`^(?:(?:stop|dismiss|turn off|switch off|shut off|silence|mute|end|kill|cancel|delete)(?: (?:${EVERY}|${BOTH}|${THE}))?(?: ringing)? alarms?(?: (?:ringing|noise|sound))?`
  + `|(?:turn|shut|switch)(?: (?:${EVERY}|${BOTH}|${THE}))? alarms? off|alarms? (?:off|stop)|make ${THE} alarms? stop|shut ${THE} alarms? up`
  + `|${THE} alarms? (?:(?:wont|will not|doesnt|didnt|isnt|hasnt) (?:stop(?:ping|ped)?(?: ringing)?|shut (?:up|off)|turn off)|(?:is|are) still (?:ringing|going off|going)))$`)
const STOP = new RegExp('^(?:(?:stop|quiet|enough|shut up|off)(?: (?:stop|quiet|enough|shut up|off))*|(?:stop|cancel|dismiss|end|kill|silence|mute|shut off|turn off)(?: (?:it|that|this))?'
  + '|(?:turn|shut|switch) (?:it|that|this) off|make (?:it|that) stop|be quiet|thats enough|im (?:up|awake)|i am (?:up|awake)'
  + '|stop (?:ringing|beeping|playing)|(?:stop|turn off|shut off)(?: (?:the|that|this))? (?:music|sound|noise|ringing|beeping))$')

/**
 * A whole alarm command: `{ kind: 'set', minutes }`; `{ kind: 'cancel' }`, every alarm; or
 * `{ kind: 'stop', named, all, elseCancel }`, which counts only while one is going off.
 * `named`: it said "alarm". `elseCancel`: with nothing ringing it means cancel them all. Else null.
 */
export function alarmCommand(heard: string): { kind: 'set'; minutes: number } | { kind: 'cancel' } | { kind: 'stop'; named: boolean; all: boolean; elseCancel: boolean } | null {
  if (String(heard || '').length > 150) return null
  const said = command(heard)
  for (const pattern of RELATIVE) {
    const m = pattern.exec(said)
    const minutes = m && minutesOf(m[1])
    if (minutes) return { kind: 'set', minutes }
  }
  if (CANCEL_ALL.test(said)) return { kind: 'cancel' }
  const elseCancel = STOP_OR_CANCEL.test(said)
  if (elseCancel || STOP_ALARM.test(said)) return { kind: 'stop', named: true, all: /\balarms\b|\b(?:all|every|each|both)\b/.test(said), elseCancel }
  return STOP.test(said) ? { kind: 'stop', named: false, all: false, elseCancel: false } : null
}

// "In", "for" or "from now" has to say it counts from now: "an hour earlier" does not.
const ATTACHED = new RegExp(`\\b(?:alarm|wake (?:me|us)(?: up)?(?: again)?|(?:need|have|want) to (?:get|be|wake) up|get (?:me|us) up|set (?:me )?(?:one|another(?: one)?|a new one|it)) (?:(?:to go off|to ring) )?(?:(?:for|in) ${ROUGHLY}(${DURATION})|${ROUGHLY}(${DURATION})(?= from now\\b))\\b`
  + `(?! (?:before|after|past|to|till|until|or|earlier|early|sooner|later|late)\\b| from (?!now\\b)| (?:and )?(?:\\d|(?:${[...ONES, ...Object.keys(TENS)].join('|')})\\b))`)
// "In 30 minutes, wake me up again": said first, so it opens a sentence or a clause. "My flight is in 3 hours, wake me" does not.
const LEADING = new RegExp(`(?:^|[.,;!?]\\s*|\\b(?:and|then|but|so) )(?:in ${ROUGHLY}(${DURATION})|(${DURATION}) from now),? (?:(?:please|can you|could you|i need you to|i want you to) )?(?:wake (?:me|us)(?: up)?|(?:set|make) (?:me )?(?:an alarm|another(?: one| alarm)?|one))(?! (?:at|for|on)\\b)\\b`)
// A time the readers of a spoken clock do not know: "quarter past eight", "tomorrow morning".
const LOOSE_TIME = new RegExp(`\\b(?:quarter|half|[a-z0-9]+) (?:past|to|till?|after|of) (?:\\d{1,2}|${ONES.slice(1, 13).join('|')})\\b(?! (?:min|hour|sec))|(?<!\\bgood )\\b(?:tomorrow|morning|afternoon|evening|tonight|sunrise|dawn|usual)\\b`)

/**
 * The duration he gave the alarm itself ("an alarm in 30 minutes for the laundry"), or null when
 * there is none or it is not the only one. Checks a model that did the sum itself. `loosely`: also
 * beside a day or a time no reader here knows, which may be another alarm's or the forecast's.
 */
export function minutesFromNow(heard: string, loosely = false) {
  const said = plain(heard)
  const leading = LEADING.exec(String(heard || '').normalize('NFKC').toLowerCase().replace(/['’]/g, ''))
  const attached = leading || ATTACHED.exec(said)
  const durations = said.match(new RegExp(`\\b${DURATION}\\b`, 'g')) || []
  if (!attached || durations.length !== 1) return null
  // "Cancel my alarm in 30 minutes" sets none; "stop the alarm and wake me in 30 minutes" does.
  if (!leading && [...said.matchAll(new RegExp(TO_CANCEL, 'g'))].some((m) => m.index < attached.index + attached[0].length && m.index + m[0].length > attached.index)) return null
  // "Set a timer, set it for 30 minutes": the timer's.
  if (/\btimers?\b/.test(said) && /^set\b/.test(attached[0])) return null
  if (!loosely && LOOSE_TIME.test(said.replace(new RegExp(TO_CANCEL, 'g'), ' ').replace(durations[0], ' '))) return null
  // All of it: ATTACHED can back off to "an hour" in "an hour and a half before my flight".
  const duration = plain(attached[1] || attached[2])
  return duration === durations[0] ? minutesOf(duration) : null
}

// Each word once: one listed twice doubles the ways to read a repeated word, and the time with them.
const WHICH = `(?: (?:all|every|each|both|and|of|the|my|this|that|these|those|other|next|first|last|one|single|am|pm|a|p|m|o|clock|oclock|morning|evening|afternoon|night|daily|weekday|weekend|(?:today|tomorrow|tonight|(?:sun|mon|tues|wednes|thurs|fri|satur)day)s?|\\d{1,2}(?::\\d\\d)?(?:[ap]m?)?|${[...ONES.filter((n) => n !== 'one'), ...Object.keys(TENS)].join('|')}))*`
// What he calls it: "my work alarm".
const LABEL = '(?: (?!(?:lights?|lamps?|music|noise|set|wake|and|or|when|if|before|after|until|at|is|to|a|an)\\b)[a-z]+){0,2}'
const REMOVE = '(?:cancel|delete|remove|clear|erase|disable|get rid of|turn off|shut off|switch off|stop|dismiss|silence|kill|end|drop|scrap|ditch|trash|wipe(?: out)?)'
const TO_CANCEL = new RegExp(`\\b${REMOVE}${WHICH}(?: wake ?up)?${LABEL} alarms?\\b(?! (?:light|lamp|clock|panel|system|switch))|\\b(?:turn|shut|switch)${WHICH}(?: wake ?up)?${LABEL} alarms? off\\b`)
const NOT_A_CANCEL = /^(?:when|what|why|how|did|do|does|have|has|should|is|are|was|were)\b|\b(?:remind|reminder|dont|do not|never)\b/

/** His words, one request at a time. A list ("my 7 and 8 alarms") is cut too: no part of it is then a whole request. */
export const clauses = (heard: string) => String(heard || '').replace(/\b([ap])\.m\b\.?/gi, '$1m')
  .split(/[.,;!?]+(?:\s+|$)|\s+(?:and then|and|then)\s+|\s+(?=(?:but|without|unless|because|it['’]?s|it is|i['’]?m|i am|there['’]?s|there is)\s)|(?<=\balarm)\s+(?=(?:set (?:one|another|an|a new)|wake me|what['’]?s?|tell me|play|turn on)\s)|(?<!\b(?:but|why|do|if|or|its|is))\s+(?=not (?:the|my) )/i)
  .map((part) => part.replace(/^\s*(?:(?:and|then|also|so|oh|now|just(?=\s+(?:stop|turn|shut|switch|cancel|make)\b))\s+)+/i, '')).filter((part) => plain(part))

/** His request is to stop or cancel an alarm, not a question, a reminder or a "don't". */
export function asksToCancel(heard: string) {
  const parts = clauses(heard)
  return parts.some((part, i) => {
    const m = TO_CANCEL.exec(parts.slice(i).map(plain).join(' and '))
    // "Remind me to eat and turn off my alarm": what follows a reminder may be part of it.
    return m && m.index < plain(part).length && !NOT_A_CANCEL.test(command(part)) && !parts.slice(0, i).some((p) => /\bremind(?:er)?\b/i.test(p))
  })
}

// What a clause of a request to stop a ring says about which alarm. A clause that is a plain stop of
// one ("stop the alarm") stops the ring whatever else he adds: a refusal leaves it ringing, and a
// stop never touches the schedule. Only without one can a clause that spares or names an alarm refuse.
const NUMBER_WORDS = [...ONES.filter((n) => n !== 'one'), ...Object.keys(TENS)].join('|')
const NUMBER = `(?:\\d{1,2}(?::\\d\\d)?(?: ?[ap] ?m)?|${NUMBER_WORDS}|one (?:oclock|[ap] ?m|thirty|fifteen))(?![a-z0-9])`
const LENGTH = new RegExp(`\\b(?:(?:\\d+|a|an|one|few|couple|of|${NUMBER_WORDS}) ){1,4}(?:more )?(?:seconds?|secs?|minutes?|mins?|hours?|days?)\\b`, 'g')
const DAY_PART = '(?:morning|afternoon|evening|night|today|tonight|tomorrow|week(?:day|end)|(?:sun|mon|tues|wednes|thurs|fri|satur)day)s?'
const DEVICES = '(?:lights?|lamps?|music|songs?|playlist|noise|sounds?|volume|fans?|tv|television|speakers?|heat(?:er|ing)?|thermostat|blinds|curtains|doors?|timers?|plugs?|rain|ac)'
const DEVICE = new RegExp(`\\b${DEVICES}\\b`)
const NEW_ALARM = new RegExp(`^(?:(?:set|make|create|add|schedule|start|give|i need|i want)(?: me| us)?(?: up)? (?:an?|another|one|new|alarms?|${NUMBER}|(?:(?:the|my) alarm|it) (?:for|to|at|in))(?: |$)|wake (?:me|us)\\b)`)
const QUESTION = /^(?:whats?|whens?|wheres?|why|hows?|whos?|which|is|are|will|does|do (?:i|we)|did|have i)\b/
const THAT_ONE = `(?:the|my|this|that|these|those|them|it|at|others?|ones?|everything|${NUMBER})`
const SPARES = new RegExp([
  `\\b(?:except|excluding|besides|apart from|other than|unless)\\b`,
  `\\b(?:but(?: not| for)?|not|leave|leaving|keep|keeping|ignore|(?<!\\b(?:dont|not) )let|still (?:want|need)) ${THAT_ONE}\\b(?! (?:down|quiet))`,
  `\\b(?:only|just) (?!the alarms?\\b)${THAT_ONE}\\b`,
  `\\b(?:dont|do not|never) (?:${REMOVE}|touch|mess)\\b|\\b(?:dont|do not|never) (?:turn|shut|switch)\\b.*\\boff\\b|\\bwithout (?:stopping|cancell?ing|silencing|touching|(?:turning|shutting|switching)\\b.*\\boff)\\b`,
  '(?<!\\b(?:dont|not|you|it|alarm|to|still|stop) )(?:keep|go on) ringing\\b',
  '\\b(?<!\\b(?:dont|doesnt|not|no|longer) )needs? to keep ringing\\b',
  `\\bstay(?! (?:off|in|asleep|home|here))\\b|(?<!\\b(?:dont|not) )\\bwant (?:the|my|this|that) (?:[a-z]+ )?alarm(?!.*\\b(?:off|stop[a-z]*|gone|quiet|silent)\\b)`,
].join('|'))
// "The 7", "my 8 AM one", wherever he says it.
const NUMBERED = new RegExp(`\\b(?:the|my|these|those) ${NUMBER}(?! (?:[a-z]+ ){0,2}${DEVICES}\\b)|^${NUMBER}(?! (?:[a-z]+ ){0,2}${DEVICES}\\b)`)
const PICKS = new RegExp([
  `\\b(?:${NUMBER}|${DAY_PART}|daily|repeating|recurring|other|next|first|last|second|early|earlier|later?)(?: (?!(?:the|my|this|that|${REMOVE}|turn|shut|switch|make)\\b)[a-z]+){0,3} (?:alarms?|ones?)\\b`,
  `\\balarms? (?:(?!(?:dont|cant|because|please)\\b)[a-z]+ ){0,4}?(?:for|at|on|from|after|before|until|till|by|around|past) (?:the |my )?(?:${NUMBER}|${DAY_PART}\\b)`,
  `\\balarms? ${DAY_PART}\\b|\\b(?:others|the rest)\\b`,
].join('|'))
// "My gym alarm", "the alarm for work": which one that is, Totem does not know.
const LABELED = /\b(?:the|my|this|that|these|those|our) (?:(?!(?:the|my|this|that|these|those|our|set|active|alarms?|of|and)\b)[a-z]+ ){1,2}alarms?\b|\balarms? (?:called|named|labell?ed|(?:[a-z]+ ){0,4}?for (?!(?:me|us|now|good)\b)[a-z])/
const FOR_GOOD = /^(?:cancel|delete|remove|clear|erase|disable|get rid of|scrap|ditch|trash|wipe)\b/
const REMOVES = new RegExp(`^(?:${REMOVE}|(?:turn|shut|switch)\\b.*\\boff)\\b`)

// Left out of a clause this way, an alarm is kept whatever words follow.
const EXCEPTS = /\b(?:except|excluding|besides|apart from|other than|unless|but (?:not|for))\b/
/** "The one that's ringing", "my wake-up alarm" and "just this one" are the alarm; "already" and "right this second" say nothing about which. */
const tidy = (heard: string) => String(heard || '').replace(/\b(?:(?:the|this|that) )?(?:ringing (?:alarm|one)|(?:alarm|one) (?:(?:that['’]?s|that is|which is) )?(?:still |currently )?(?:ringing|going off|sounding))\b(?! (?:at|on|in|for|tomorrow|tonight)\b)/gi, 'the alarm')
  .replace(/\bwake[- ]?up (?=alarm\b)/gi, '')
  .replace(new RegExp(`\\b(${REMOVE}|turn|shut|switch) (?:just|only) (?:(?:the|my|this|that) alarm|(?:this|that) one)\\b`, 'gi'), '$1 the alarm')
  .replace(/\s+(?:already|right (?:this|that) (?:second|minute|instant)|this (?:second|instant)|for me)(?=\s*(?:[.,;!?]|$))/gi, '')

const ANY_TIME = new RegExp(`\\b${NUMBER}|\\b(?:noon|midnight)\\b`)
/** One clause of a request while an alarm rings: `stop`, the whole command; `cancel`, others it wants off too; `unclear` which; or `aside`. */
function clauseSays(part: string, namesAlarm: boolean, lone: boolean): 'stop' | 'cancel' | 'unclear' | 'aside' {
  const c = alarmCommand(part)
  if (c?.kind === 'stop' && c.named) return 'stop'
  const said = command(part).replace(/^(?:(?:and|then|also|but|just|go ahead and) )+(?=[a-z]+ )/, '').replace(LENGTH, ' ').replace(/ +/g, ' ').trim()
  const ofAlarms = /\b(?:alarms?|ones?)\b/.test(said)
  if (!said || QUESTION.test(said) || (DEVICE.test(said) && !ofAlarms && !NUMBERED.test(said))) return 'aside'
  const numbered = NUMBERED.test(said)
  // "I have to leave the house" and "let me rest" keep no alarm.
  if (SPARES.test(plain(part).replace(LENGTH, ' '))) {
    return ofAlarms || numbered || (namesAlarm && ANY_TIME.test(said.replace(/\b(?:to|gotta|should|must) leave\b.*/, ''))) || /\b(?:on|going|ring|ringing|alone)$|\b(?:leave|leaving|keep|keeping) (?:it|that|this) (?:on|going|ringing)\b|(?<!\b(?:dont|not|you|it|alarm|to|still|stop) )(?:keep|go on) ringing\b|\b(?<!\b(?:dont|doesnt|not|no|longer) )needs? to keep ringing\b|^(?:dont|do not|never) .*\b(?:it|that|this)\b/.test(said)
      || (namesAlarm && (EXCEPTS.test(said) || /\b(?:it|that|this|these|those|them|others?|the rest|everything)\b/.test(said))) ? 'unclear' : 'aside'
  }
  if (NEW_ALARM.test(said)) return 'aside'
  const removes = REMOVES.test(said)
  const picks = numbered || PICKS.test(said) || (removes && new RegExp(`\\b${NUMBER}`).test(said))
  if (picks || (LABELED.test(said) && !(lone && !FOR_GOOD.test(said)))) return removes ? 'cancel' : 'unclear'
  return FOR_GOOD.test(said) && ofAlarms ? 'cancel' : 'aside'
}

// "I have another alarm at 8", "leave the 8 AM on": about an alarm he tells apart from the one ringing.
const ANOTHER = /\b(?:another|others?|the rest|next|later?|second|last|tomorrows?)\b|^(?:just|only) (?:this|that|the) (?:one|alarm)$/
const RINGS = /\b(?:ringing|going off|sounding|beeping|loud|annoying)\b/
// "The 8 AM alarm": no more than a name, after "turn off the alarm and".
const JUST_NAMED = /^(?!.*\b(?:is|are|was|were|has|have|can|will|should|must|i|stays?|needs?|leave|keep|let|dont|not)\b)(?:(?:all|both|the|my|this|that|these|those)\b|\d)/

const FILLER = /^(?:oh|ah|ugh|um|uh|well|no|yes|yeah|hey|good morning|thanks|totem|please)$/

// "The coffee maker is still on, turn it off."
const LEFT_ON = /^(?:the|my) (?:[a-z]+ ){1,3}(?:is|are) (?:still )?(?:on|running)$/
/** Which clauses are a stop: `alarm` by name; `it`, no name but nothing else it could mean; `sound`, "stop the music", which an alarm comes before. */
function stopsIn(parts: string[]) {
  const about = parts.map((part) => {
    const said = command(part)
    return ((DEVICE.test(said) || LEFT_ON.test(said)) && !/\balarms?\b/.test(said)) || (!RINGS.test(said) && (NUMBERED.test(said) || PICKS.test(said)))
  })
  return parts.map((part, i) => {
    const c = alarmCommand(part)
    if (c?.kind !== 'stop') return null
    if (c.named) return c.all ? 'alarms' : 'alarm'
    const said = command(part)
    if (/\b(?:music|sound|noise)$/.test(said)) return 'sound'
    // "The TV is loud, turn it off": "it" is the TV.
    return /\b(?:it|that|this)\b/.test(said) && about.slice(0, i).some(Boolean) ? null : /^(?:im|i am) /.test(said) ? 'awake' : 'it'
  })
}

/**
 * What a request lets a stop end while an alarm rings. `named(clause)`: the ones going off that a
 * clause names ("stop the 7 AM alarm"). `lone`: only one is going off. Null when which one is not clear.
 * `stop`: he said the stop himself; `byName`, with the word "alarm" or its time; `all`, "alarms"; `only`, and nothing else.
 */
export function ringClauses(heard: string, named: (clause: string) => string[], lone: boolean, timeOfRing: (clause: string) => boolean = () => false): { ids: string[] | null; stop: boolean; more: boolean; byName: boolean; all: boolean; only: boolean } | null {
  const parts = clauses(tidy(heard))
  const namesAlarm = /\balarms?\b/i.test(heard)
  const ids = parts.map(named)
  const stops = stopsIn(parts)
  const says = parts.map((part, i) => (ids[i].length ? 'named' : stops[i] ? 'stop' : clauseSays(part, namesAlarm, lone)))
  const every = says.includes('stop')
  const unclear = parts.filter((_, i) => says[i] === 'unclear')
  // "Stop, leave the alarm on" is no stop of it; "turn it off, I have another alarm at 8" is.
  if (unclear.length && !stops.includes('alarm') && !((ids.flat().length || stops.some((s) => s === 'it' || s === 'awake')) && unclear.every((part) => {
    const said = command(part).replace(LENGTH, ' ')
    return !SPARES.test(said) || ANOTHER.test(said) || (ANY_TIME.test(said) && !timeOfRing(said))
  }))) return null
  // "Cancel my 8 alarm" is no stop of what rings; beside one ("stop the alarm and cancel the 8") it is a request of its own.
  const cancels = says.includes('cancel') || unclear.some((part) => JUST_NAMED.test(command(part)))
  const all = parts.some((part) => CANCEL_ALL.test(command(part)))
  const named1 = ids.flat().length > 0
  if (cancels && !every && !named1 && !all) return null
  return {
    // "Stop the 7 AM alarm, I'm up" is that one; "stop the alarm" is whatever rings.
    ids: !named1 || stops.some((s) => s === 'alarm' || s === 'alarms') ? null : ids.flat(), stop: every || named1, more: cancels || (/\b(?:my|all|every)\b.*\balarms\b/i.test(heard) && asksToCancel(heard)),
    all: stops.includes('alarms'), byName: named1 || stops.some((s) => s === 'alarm' || s === 'alarms'), only: says.every((s, i) => s === 'named' || stops[i] || !command(parts[i]) || FILLER.test(command(parts[i]))),
  }
}
const WHEN_FIRST = new RegExp(`^(?:in ${ROUGHLY}${DURATION}|${DURATION} from now|at ${NUMBER}|tomorrow(?: morning)?) `)
// "In 10 minutes you can wake me up", "I'll need you to wake me": only words that lead up to asking, so not "why did you wake me" or "Anna will wake me".
const WAKE_ME = new RegExp(`^(?:(?:i|ill|id|you|can|could|will|would|need|want|like|have|should|to|be|sure|make|that|so|just|then|now|maybe|also|still|please|go|ahead|try|again|up|the|this|in|at|on|by|for|about|around|from|next|half|an?|of|minutes?|hours?|${DAY_PART}|${NUMBER}) )*wake (?:me|us)\\b`)
/** A clause without what leads up to the asking: "but I need you to wake me", "in 30 minutes wake me". */
const asking = (part: string) => command(command(part).replace(/^(?:(?:but|and|then|also|instead|just) )+/, '')
  .replace(/^(?:make sure(?: that)?|be sure|dont forget|remember)(?: (?:you|to))? /, '').replace(WHEN_FIRST, ''))
  .replace(/^(?:(?:i|we) (?:need|want|would like)(?: you)?(?: to)?|(?:i|we|you) (?:have to|should|need to)|id like(?: you)?(?: to)?|lets|can we) (?=(?:set|make|create|add|schedule|wake)\b)/, '')
// "Will you still wake me up tomorrow?" is about the alarm he has; "still wake me up in 30 minutes" and "can you still wake me" ask for one.
const asksIfStillWaking = (part: string) => /\b(?:(?:will|are) you|you(?: will|ll|re| are)) still (?:be )?(?:going to |gonna )?(?:wake|waking) (?:me|us)\b/.test(plain(part)) && !new RegExp(`\\b${DURATION}\\b`).test(plain(part))
/** He asked for a new alarm beside something else: "stop the alarm and wake me in 30 minutes". */
export const asksForNewAlarm = (heard: string) => clauses(heard).some((part) => {
  const said = asking(part)
  return !asksIfStillWaking(part) && (NEW_ALARM.test(said) || WAKE_ME.test(said)) && !/\b(?:timers?|remind(?:er)?s?)\b/.test(said) && (WAKE_ME.test(said) || /\balarms?\b|^wake\b/.test(said) || /^set (?:me )?(?:up )?(?:one|another|it)\b/.test(said))
})
// "If it rains, turn off the alarm", "remind me to eat and turn off the alarm": not now.
const NOT_NOW = new RegExp(`\\bremind(?:er)?\\b|^(?:if|as soon as|when|whenever|once|after|before|until|tomorrow|tonight|later|(?:in|at) (?:(?:about|around) )?(?:an?|half|${NUMBER}))\\b`)
// "But only if it is after eight", "unless it is Saturday": said after a stop, it still holds it.
const ONLY_IF = /^(?:(?:but|and) )*(?:(?:only|just) (?:if|when|once|after|in|at)|unless|not (?:until|before|unless|if))\b/
// "Turn off the alarm, in five minutes": all he says after it. "In 30 minutes, wake me again" is a request of its own.
const IN_A_WHILE = /^in (?:[a-z0-9]+ ){1,4}(?:seconds?|minutes?|hours?)$/
// "Give me five minutes and then stop the alarm", "wait until 7:05, then turn it off".
const AND_THEN = new RegExp('\\b(?:(?:give (?:me|it)|wait)(?: for)?(?: [a-z0-9]+){0,4} (?:seconds?|minutes?|hours?|moments?|bit|while|longer)(?: (?:more|longer))?|wait (?:until|till)(?: [a-z0-9:]+){1,5}?|let it (?:ring|play|go|keep [a-z]+)(?: [a-z0-9:]+){0,6}?)'
  + ' (?:and )?then (?:(?:stop|cancel|silence|(?:turn|shut|switch) off) (?:it|that|(?:the|my|this) alarm)|(?:turn|shut|switch) (?:it|that|(?:the|my|this) alarm) off|stop$)')
// "Tomorrow wake me at 9, stop": the day is the new alarm's.
const OWN_REQUEST = /^(?!.*\bremind)(?:(?!if\b|when|once\b|after\b|before\b|until\b|as soon)[a-z0-9]+ ){1,5}(?:wake (?:me|us)|set (?:an?|another|one|my|the))\b/
/** A stop in his words hangs on something else he says, so it is not one to carry out at once. */
export function stopsLater(heard: string) {
  const parts = clauses(tidy(heard))
  const stops = stopsIn(parts)
  const first = parts.findIndex((part, i) => stops[i] || (REMOVES.test(command(part)) && /\balarms?\b/.test(command(part))))
  // "Stop the alarm, start the coffee, give it a minute and then turn it off": the wait is not the alarm's.
  const wait = parts.findIndex((part) => /^(?:give (?:me|it)|wait|let it)\b/.test(command(part)))
  const waited = AND_THEN.test(plain(heard)) && !stops.some((s, i) => i < wait && (s === 'alarm' || s === 'alarms' || s === 'it'))
  return waited || parts.some((part, i) => (first < 0 || i < first ? NOT_NOW.test(command(part)) && !OWN_REQUEST.test(command(part)) : ONLY_IF.test(command(part))))
    || (first >= 0 && IN_A_WHILE.test(parts.slice(first + 1).map(command).filter((said) => said && !FILLER.test(said)).join(', ')))
}
// "The others", "the next one", "another one tomorrow": no more than that, so never "another meeting".
const OTHERS = /^(?!.*\b(?:happens|say|do you|on (?:my|the) [a-z]+)\b)(?:whens?|whats?|which|how (?:many|long)|do i|did (?:i|you)|have i|is|are|will)\b.*\b(?:others?(?: ones?)?|another(?: one)?|next ones?|the rest)(?=$| (?:is|are|be|set|still|on|off|left|today|tonight|tomorrow|later|at|for|after|before|going|rings?|go|goes|scheduled|there|coming|again|too|active|enabled|also)\b)/
const toldOf = (said: string) => said.replace(/^(?:tell me|let me know|check|see|say|confirm|verify|double check) (?:that )?(?:(?:if|whether) )?/, '')
/** Which clauses ask about his alarms. "The others" are alarms only while he has spoken of nothing else. */
function alarmQuestions(parts: string[]) {
  const stops = stopsIn(parts)
  let onlyAlarms = true
  return parts.map((part, i) => {
    const said = command(part)
    const asks = asksOfAlarms(part) || (onlyAlarms && OTHERS.test(toldOf(said)))
    if (!asks && !stops[i] && said && !FILLER.test(said) && !/\balarms?\b/.test(said)) onlyAlarms = false
    return asks
  })
}
/** A question about his alarms anywhere in a request: "stop the alarm, do I have any others?" */
export function asksWhichAlarms(heard: string) {
  const parts = clauses(heard)
  const asks = alarmQuestions(parts)
  const asked = parts.filter((_, i) => asks[i])
  return !asked.length ? null : asked.every((part) => /\bnext\b/.test(plain(part))) ? 'next' : 'all'
}
// "What do I have set for tomorrow", with nothing after it but when: "anything left on my calendar" is not about alarms.
const SET_FOR = new RegExp(`^(?:do i have any more|how many(?: more)? (?:do i have|are|are there)(?: left| set)?|(?:what do i have|do i have any(?:thing)?(?: more| else)?) set|do i have any(?: more)? left)(?: (?:for|on|at|the|this|in|before|after|by|next|now|noon|midnight|${NUMBER}|${DAY_PART}))*$`)
const WAKING = new RegExp(`^(?:when|what time) (?:(?:am|will) i (?:be )?waking up|do i wake up|will you wake me(?: up)?)(?: (?:on|the|this|next|${DAY_PART}))*$`)
/** One clause that asks about his alarms, "tell me when my next alarm is" included. */
const asksOfAlarms = (part: string) => {
  const said = command(part)
  const told = toldOf(said)
  const ofHis = /(?<!\b(?:smoke|fire|car|burglar|house|security) )\balarms?\b(?! clocks?\b)/.test(told)
  if (SET_FOR.test(told) || WAKING.test(told) || asksIfStillWaking(part)) return true
  return Boolean(alarmQuestion(part)) || (ofHis && !/\b(?:happens|say|does|did(?! (?:i|you) (?:set|have|make))|do you)\b/.test(told)
    && (/^(?:whens?|whats?|which|how (?:many|long(?! has\b)|soon)|do i|did i|have i|is|are|will)\b/.test(told) || (told !== said && /^(?:i have|my|the next|about my)\b/.test(told))))
}
/** Besides the stop, all he asked is about his alarms: the list answers it, and no model's guess. */
export const asksOnlyAlarms = (heard: string) => {
  const parts = clauses(tidy(heard))
  const stops = stopsIn(parts)
  // "Stop the alarm and stop the music": the music is still to do.
  if (stops.includes('sound') && stops.some((s) => s && s !== 'sound')) return false
  const asks = alarmQuestions(parts)
  return asks.some(Boolean) && parts.every((part, i) => stops[i] || asks[i] || (REMOVES.test(command(part)) && /\balarms?\b/.test(command(part))) || !command(part) || FILLER.test(command(part)))
}
/** Beside the stop, he asks something the list of his alarms may answer: "how long until my next alarm?" */
export const asksNearAlarms = (heard: string) => Boolean(asksWhichAlarms(heard)) || clauses(heard).some((part) => alarmCommand(part)?.kind !== 'stop' && !NEW_ALARM.test(command(part)) && !REMOVES.test(command(part)) && /\b(?:alarms?|wake|ring)\b/.test(plain(part)))
/** He asks when something other than an alarm is, so "it's at 3 PM" may be that. */
export const asksWhenElse = (heard: string) => {
  const parts = clauses(heard)
  const asks = alarmQuestions(parts)
  return parts.some((part, i) => /\b(?:whens?|what time)\b|^(?:whats?|do i|is|are)\b.*\b(?:meeting|appointment|event|flight|game|class|call|bus|train)\b/.test(command(part)) && !asks[i])
}
/** He asks whether something else is off or canceled: "they're all off" is the lights. */
export const asksIfOff = (heard: string) => {
  const parts = clauses(heard)
  const asks = alarmQuestions(parts)
  return parts.some((part, i) => !asks[i] && QUESTION.test(command(part)) && !/\balarms?\b/.test(plain(part)) && /\bon$|^(?:is|are|did)\b.*\bon\b|\b(?:off|cancell?ed|closed|gone|over|stopped)\b/.test(command(part)))
}
/** Beside a cancel, he may have asked for a new alarm. */
export const asksToSet = (heard: string) => /(?<!\b(?:is|are|was|were|have|ive|thats|theyre|its|my|all|i|you|(?:i|ive|have|you) (?:just|already)) )\b(?:set|make|create|add|schedule|wake (?:me|us))\b/.test(plain(heard))
/** He spoke of alarms he has, not only of a new one, a question or a reminder. A smoke alarm is none of them. */
export const speaksOfAlarms = (heard: string) => clauses(heard).some((part) => /(?<!\b(?:smoke|fire|car|burglar|house|security) )\balarms?\b(?! clocks?\b)/i.test(part) && !NEW_ALARM.test(command(part)) && !NOT_A_CANCEL.test(command(part)))
/** A line with nothing but that something of his was canceled: "I've canceled them." News of a meeting is not one. */
export const claimsToHaveCanceled = (line: string) => /^(?:(?:ok|okay|sure|done|alright) )*(?:(?:ive|i have|i|weve) (?:just )?(?:cancell?ed|deleted|removed|cleared|erased|wiped|scrapped|disabled|got(?:ten)? rid of|turned off) (?:all )?(?:of )?(?:(?:them|those|it|everything|all)\b|(?:your|the) (?:[a-z0-9]+ ){0,3}alarms?\b)|(?:ive|i have|i|weve) (?:just )?(?:stopped|silenced|dismissed|shut off) (?:your|the) (?:[a-z0-9]+ ){0,3}alarms?\b|(?:theyre|they are|its|it is|theyve been) (?:all )?(?:cancell?ed|deleted|removed|erased|gone|off)\b)/.test(plain(line))
const DEALT_WITH = /\b(?:cancell?ed|deleted|removed|cleared|erased|wiped|scrapped|rid of|dismissed|stopped|silenced|disabled|(?:wont|will not) (?:ring|go off)|no longer)\b|\b(?:alarms?|ones?|others?|rest|everythings?|all|both|its|it is|theyre|they are|thats|\d* ?[ap]m)\b.*(?<!\b(?:go|goes|going|went) )\boff\b|\b(?:turned|switched|shut)\b.*\boff\b|\b(?:handled|sorted|gone|taken care of)\b|^(?:done|all set)$/
const DENIED = /\b(?:no alarms?|nothing|not (?!ring)|couldnt|cant|cannot|didnt|wasnt|werent|havent|hasnt|isnt)\b/
// What a claim is about when it may be the alarms: one by name or time, or a word that could stand for them.
const OF_ALARMS = new RegExp(`\\b(?:alarms?|i|ive|we|weve|it|its|they|theyre|theyve|them|thats|everythings?|others?|rest|old|previous|existing|earlier|ones?(?! of\\b)|(?:all|both|each|none)(?! (?:of )?(?:your|the)\\b)|(?:that|those|these|this)(?= (?:is|are|was|were|has|have|wont|will)\\b|$))\\b`
  + `|\\b${NUMBER}(?! (?!(?:is|are|was|were|has|have|and|wont|will)\\b)[a-z])`)
/** One statement of the model's own that an alarm was dealt with, which only cancel_alarms can know. "Your dentist appointment was canceled" is news of something else. */
export const claimsOne = (part: string) => {
  const words = plain(part).replace(/\b(?:stopped|no longer|done) (?:rain|snow|hail)[a-z]*|\bcleared up\b/g, ' ').replace(/^(?:it (?:looks|seems) like|looks like|i (?:see|found|think)(?: that)?) /, '')
  const m = DEALT_WITH.exec(words)
  if (!m || DENIED.test(words) || part.trim().endsWith('?')) return false
  const about = words.slice(0, m.index).trim()
  return /\balarms?\b/.test(words) || (!DEVICE.test(words) && (/^(?:(?:ok|okay|sure|alright|yes|great|and|but|so|now|then|just|have|been) ?)*$/.test(about) || OF_ALARMS.test(about) || OF_ALARMS.test(m[0])))
}
const WEATHER = /\b(?:degrees|rain[a-z]*|snow[a-z]*|sunny|cloudy|clear|warm|cold|hot|windy|humid|forecast)\b/i
// "It's at 9 AM." beside the list of his alarms, first, after the weather or after a bare "no", can only be the model's own go at the same answer.
const ITS_AT = /^(?:it|that|(?:(?:the|your) )?next one)(?:['’]s| is) (?:set )?(?:at|for)\b/i
export const withoutItsAt = (text: string) => {
  const lines = text.replace(/\b([ap])\.m\.(?=\s+[A-Z]|$)/g, '$1m.').replace(/\b([ap])\.m\./g, '$1m').split(/(?<=[.!?])\s+/)
  return lines.filter((line, i) => !(ITS_AT.test(line) && (i === 0 || WEATHER.test(lines[i - 1]) || /^(?:no|nope)$/.test(plain(lines[i - 1]))))).join(' ')
}
/** Lines without what they say of alarms: "Your next alarm is at 9, and it's 54 degrees", "You have two alarms. The next one is at 9." */
export const withoutAlarms = (lines: string[]) => {
  let dropped = false
  return lines.map((line) => {
    let same = false // "it" is the alarm only within its own line
    return line.endsWith('?') ? line : dropClaims(line, (part) => {
      dropped = /\balarms?\b/i.test(part) || (dropped && !WEATHER.test(part) && (/^(?:(?:the|your) )?(?:(?:next|other|first|second|last) ones?|rest|others|both|one)(?= (?:is|are|was|will|goes|rings|for|at)\b|['’]s\b|$)/i.test(part) || (same && /^(?:it|they|that)\b/i.test(part))))
      same = dropped
      return dropped
    })
  })
}
/** A line without its statements that `claims` takes for one; the line itself when it has none. "They're all canceled, and it's not raining." */
export function dropClaims(line: string, claims: (part: string) => boolean) {
  const parts = line.split(/[,;]\s+(?:and|but|so)\s+|,\s+(?=(?:it['’]s|(?:it|there|(?:the|your) [a-z]+) (?:is|are|was|will|has|have))\b)|;\s+|\s+(?:and|but|so)\s+(?=(?:it|its|it's|the|there|there's|you|your|i|i've|we|they|they're)\b)/i)
  // "You have one appointment, but it was canceled": "it" is the appointment.
  const kept = parts.filter((part, i) => !claims(part) || (i > 0 && /^it (?:was|got|has been)\b/i.test(part) && !claims(parts[i - 1]) && /\b(?:an?|one|your|the) (?!alarms?\b)[a-z]+/i.test(parts[i - 1])))
  return kept.length === parts.length ? line : kept.map((part) => part[0].toUpperCase() + part.slice(1) + (/[.!?]$/.test(part) ? '' : '.')).join(' ')
}
export const claimsCanceled = (said: string) => said.split(/(?<=[.!?])\s+/).some((line) => dropClaims(line, claimsOne) !== line)

/** He named a sleep sound, so stopping it means that sound even while an alarm rings. */
export const namesSleepSound = (heard: string) => /\b(?:brown|white|pink|fan|background|airplane|plane|cabin|wave|sleep|sleeping) (?:noises?|sounds?)\b|\brain\b|\bocean\b|\bwaves\b/.test(plain(heard))
// "Is it going to rain", "play rain sounds": no sound to stop.
const NO_SOUND = /\b(?:if|whether|play|put on|start|tell|forecast|weather|umbrella|(?:to|will|might|may|could|gonna|supposed to|it) rain|chance of rain)\b/
const SOUND_TOO = /^(?:stop|turn off|turn (?:the|that|my)|shut|switch|kill|end|pause|the|that|my)\b/
const AUDIO = /\b(?:music|songs?|podcast|spotify|playlist|radio|audiobook)\b/
/** He said to stop the alarm in so many words (`it`, without its name), whatever else he asked: `sound`, the music or sleep sound as well; `sleep`, a sleep sound is what he spoke of. */
export function saysStopAlarm(heard: string) {
  const parts = clauses(tidy(heard))
  return { it: stopsIn(parts).includes('it'), sleep: parts.some((part) => { const said = command(part); return namesSleepSound(said) && !QUESTION.test(said) && !NO_SOUND.test(said) }), alarm: parts.some((part) => { const c = alarmCommand(part); return c?.kind === 'stop' && c.named }), sound: parts.some((part) => SOUND_TOO.test(command(part)) && !/\b(?:keep|let|leave|stay|fine|okay|can (?:keep|stay|play|go|continue|remain))\b/.test(command(part)) && !QUESTION.test(command(part)) && (namesSleepSound(part) || AUDIO.test(command(part)))) }
}

export const STOPPED = 'Alarm off.'
export const NOT_RINGING = 'No alarm is ringing.'
export const NOT_CANCELED = "I couldn't cancel that alarm. Check your alarms in Totem."
export const STOPPING = "I'm still trying to stop the alarm."
export const CANCELING = "I'm canceling, but Home Assistant hasn't confirmed it yet, so an alarm may still ring. Check them in Totem."

/** What to say after a cancel, from the engine's result: never that an alarm is off while it may ring. */
export function speakCanceled(r, now) {
  const all = [...r.deleted, ...r.off]
  if (r.none) return r.synced ? 'You have no alarms set.' : "You have no alarms set in Totem, but Home Assistant hasn't confirmed that, so one may still ring."
  const lines = []
  const kept = r.off.filter((a) => a.days?.length)
  if (all.length) {
    const clock = (a) => new Date(`2000-01-01T${a.time}:00Z`).toLocaleTimeString('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' })
    const today = todayKey(now, r.timeZone)
    const day = (a) => (a.days?.length || a.date === today ? '' : a.date === addDays(today, 1) ? ' tomorrow'
      : ` on ${new Date(a.date).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric' })}`)
    const what = all.length === 1 ? `your ${clock(all[0])} alarm${day(all[0])}` : `${all.length} alarms`
    if (!r.synced) lines.push(`I canceled ${what} in Totem, but Home Assistant hasn't confirmed it, so ${all.length === 1 ? 'it' : 'they'} may still ring.`)
    else lines.push(`Canceled ${what}.`)
    if (kept.length && r.synced) lines.push(all.length === 1 ? 'It repeats, so it stays off until you turn it back on.' : `${kept.length === 1 ? 'The repeating one stays' : 'The repeating ones stay'} off until you turn ${kept.length === 1 ? 'it' : 'them'} back on.`)
  }
  if (r.unconfirmed.length) lines.push("I couldn't confirm that the alarm going off has stopped.")
  else if (!all.length) lines.push(STOPPED)
  return lines.join(' ')
}

/** `stopped`: the ids of a ring he just ended, null for whatever was ringing; the list may not know yet. */
export function alarmStatus(snapshot, connected, now, stopped: string[] | null = []) {
  const zone = snapshot.timeZone?.ha || snapshot.timeZone?.totem || 'UTC'
  const today = todayKey(now, zone)
  const active = []
  const upcoming = []
  let later = 0
  for (const alarm of snapshot.alarms) {
    const state = alarm.backupRinging ? 'ringing' : alarm.ring?.state
    if (state === 'snoozed' || (state === 'ringing' && stopped && !stopped.includes(alarm.id))) active.push(state)
    if (alarm.enabled && alarm.nextAt) upcoming.push(alarm.nextAt)
    else if (alarm.enabled && (alarm.days?.length || alarm.date > today)) later++
  }
  for (const orphan of snapshot.orphans || []) if (stopped || orphan.state !== 'ringing') active.push(orphan.state)
  const times = upcoming.sort().map((at) => {
    const date = new Date(at)
    const day = todayKey(date, zone)
    const when = day === today ? 'today' : day === addDays(today, 1) ? 'tomorrow'
      : date.toLocaleDateString('en-US', { timeZone: zone, month: 'long', day: 'numeric' })
    return date.toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }) + ' ' + when
  })
  const verified = connected && snapshot.sync?.ok === true && !snapshot.sync.conflicts?.length
  return { active, times, verified, later }
}

export function speakAlarms(result, nextOnly) {
  if (!result?.times) return "I couldn't check your alarms."
  const { times, active, verified, later } = result
  const lines = []
  for (const state of ['ringing', 'snoozed']) {
    const count = active.filter((s) => s === state).length
    if (count) lines.push(count === 1 ? `One alarm is ${state}.` : `${count} alarms are ${state}.`)
  }
  if (times.length === 1 || (times.length && nextOnly)) lines.push(`Your next scheduled alarm is at ${times[0]}.`)
  else if (times.length) {
    const more = times.length > 6 ? ` and ${times.length - 6} more` : ''
    lines.push(`You have ${times.length} alarms set for ${new Intl.ListFormat('en').format(times.slice(0, 6))}${more}.`)
  } else if (!later) lines.push(active.length ? 'No other alarms are scheduled.' : 'You have no alarms set.')
  if (later && !(nextOnly && times.length)) lines.push(`${later} enabled alarm${later === 1 ? ' has' : 's have'} no ring in the next eight days.`)
  if (!verified) lines.push("I couldn't confirm the schedule with Home Assistant.")
  return lines.join(' ')
}
