// home/voice/speak-back.ts — a voice hand-off answers on the speaker that heard it
// (docs/home.md → Voice → Spoken back).
//
// A hand-off runs as a full Totem chat (home/voice/lane.ts hands it over). When that
// turn ends, its reply is made speakable (Markdown, links, code and tables out; a long
// one condensed to a few sentences by the voice model) and said on the satellite that
// took the request: `assist_satellite.announce`, or `start_conversation` when it ends
// in a question, so the satellite listens for his answer without the wake word. A
// question the chat asks mid-turn (ask_questions) is asked out loud with
// `assist_satellite.ask_question`, asked once more if he says nothing, and otherwise
// (an HA error, a stopped run) left to the phone. Every call goes through the home
// service, so the allowlist and the audit apply. The phone push stays the fallback:
// `answer` says `spoken: false` and `askQuestions` null whenever this could not be
// done, and the bridge pushes as before.
import { streamCompletion } from './model.ts'

export const SPOKEN_MAX = 420          // characters said before "The details are in Totem."
export const CONDENSE_OVER = 280       // longer replies, or ones with structure, go through the model
export const CONDENSE_MS = 6_000
export const LONG_RUN_MS = 3 * 60_000  // past this, quiet hours hold the answer for the phone
export const ASK_TRIES = 2
export const IDLE_WAIT_MS = 20_000     // how long a first question waits for the speaker to finish talking
export const DETAILS = 'The details are in Totem.'
// HA's announce and start_conversation return only once the satellite has said it, and
// SPOKEN_MAX of speech is about 25 s: far past the client's 15 s default.
export const SAY_TIMEOUT_MS = 120_000
const INPUT_MAX = 20_000               // characters of a reply looked at; the rest is never spoken

/** Plain speech from a chat reply's Markdown: no code, links, tables, lists or symbols. */
export function plainSpeech(markdown) {
  return String(markdown || '').slice(0, INPUT_MAX)
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')          // an unclosed fence runs to the end

    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    // Line by line: [ \t], never \s, which would run on into the next line.
    .replace(/^[ \t]*\|?[ \t]*:?-{3,}[-|: \t]*$/gm, '')   // table rules (and only them)
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_m, row) => row.split('|').map((c) => c.trim()).filter(Boolean).join(', ') + '.')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.*)$/gm, '$1.')       // headings read as sentences
    .replace(/^[ \t]*(?:[-*•+]|\d+[.)])[ \t]+(.*)$/gm, (_m, item) => (/[.!?:]$/.test(item.trim()) ? item : `${item}.`))
    .replace(/_+/g, ' ')                               // snake_case reads as words, _emphasis_ as the word
    .replace(/[*~#>|]+/g, '')
    .replace(/\.{2,}(?!\.)/g, '.')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?])/g, '$1')
    .replace(/([.!?])\.+/g, '$1')
    .trim()
}

/**
 * Sentences: split only where an end mark is followed by a space, so "12.50" and
 * "v1.2" stay whole. One linear pass (a lookbehind, no backtracking regex).
 */
const sentencesOf = (t) => t.split(/(?<=[.!?])\s+/).filter(Boolean)

/** The first sentences of `text` within `max` characters, never cut mid-sentence when one fits. */
export function firstSentences(text, max = SPOKEN_MAX) {
  const t = String(text || '').trim()
  if (t.length <= max) return t
  let out = ''
  for (const s of sentencesOf(t)) {
    if (`${out} ${s}`.trim().length > max) break
    out = `${out} ${s}`.trim()
  }
  if (out) return out
  const cut = t.slice(0, max)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).trim()}…`
}

const structured = (markdown) => /```|^[ \t]*\||^[ \t]{0,3}#{1,6}[ \t]|^[ \t]*(?:[-*•+]|\d+[.)])[ \t]/m.test(String(markdown || '').slice(0, INPUT_MAX))

/**
 * What the speaker says for a reply: short plain sentences, and "The details are in
 * Totem." when that left something out. `condense(text)` (the voice model) rewrites a
 * long or structured reply; without it, or when it fails, the first sentences are said.
 */
export async function spokenAnswer(markdown, { condense = null }: { condense?: ((text: string) => Promise<string>) | null } = {}) {
  const plain = plainSpeech(markdown)
  if (!plain) return ''
  if (plain.length <= CONDENSE_OVER && !structured(markdown)) return plain
  let short = ''
  if (condense) {
    try { short = plainSpeech(await condense(String(markdown).slice(0, 12_000))) } catch { short = '' }
  }
  if (short) {
    const said = firstSentences(short)
    // The model was asked to end on a question when the reply asks one; keep the mark.
    return /\bdetails are in Totem\b/i.test(said) || said.endsWith('?') ? said : `${said} ${DETAILS}`
  }
  const said = firstSentences(plain)
  if (said.length >= plain.length) return said
  // A reply that ends by asking him something still asks it, so the speaker listens.
  const question = plain.endsWith('?') ? sentencesOf(plain).pop() : ''
  if (question && question.length < SPOKEN_MAX / 2 && !said.endsWith(question)) {
    return `${firstSentences(plain, SPOKEN_MAX - question.length - 1)} ${question}`
  }
  return `${said} ${DETAILS}`
}

const CONDENSE_PROMPT = [
  'Rewrite this chat reply as what a smart speaker should say out loud to its owner, who asked for it by voice.',
  'One to three short, plain sentences: the answer itself, no Markdown, lists, links, code, tables, symbols or emoji.',
  'Keep names, numbers and times exact. If the reply asks him something, end with that question and its choices.',
  'If you left details out, end with "The details are in Totem." (unless you end with a question).',
  'Answer with the spoken words only.',
].join(' ')

/** `condense` for spokenAnswer over the voice model (home/voice/model.ts). */
export function modelCondenser({ config, fetch: fetchImpl = globalThis.fetch, timeoutMs = CONDENSE_MS }: { config: () => { url?: string; key?: string; model?: string }; fetch?: typeof globalThis.fetch; timeoutMs?: number }) {
  return async (text) => {
    const { url, key, model } = config() || {}
    if (!url) return ''
    const res = await streamCompletion({
      url, key, model: model || 'claude-haiku-5-5', maxTokens: 220, fetch: fetchImpl, signal: AbortSignal.timeout(timeoutMs),
      messages: [{ role: 'system', content: CONDENSE_PROMPT }, { role: 'user', content: text }],
    })
    return res.text
  }
}

// ---- answers heard out loud ---------------------------------------------------

const words = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean)
// "Don't play brown noise", "not Spotify": never read as picking the option named.
const NEGATION = new Set(['not', "don't", 'dont', 'no', 'never', 'cancel', 'neither', 'nor', "doesn't", "isn't", 'without', 'except'])
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth']
const NUMBERS = [['one', '1'], ['two', '2'], ['three', '3'], ['four', '4'], ['five', '5']]

/** The option his spoken words pick (its index), or -1: a label he said, or "the first one". */
export function matchOption(sentence, options = []) {
  const said = words(sentence)
  if (!said.length || !options.length) return -1
  // A negation goes to the chat as he said it, for the model to read.
  if (said.some((w) => NEGATION.has(w))) return options.findIndex((o) => words(o?.label ?? o).join(' ') === said.join(' '))
  const text = ` ${said.join(' ')} `
  const labels = options.map((o) => words(o?.label ?? o))
  // The whole label said, longest first, so "brown noise" beats "noise".
  const order = labels.map((l, i) => ({ l, i })).sort((a, b) => b.l.length - a.l.length)
  for (const { l, i } of order) if (l.length && text.includes(` ${l.join(' ')} `)) return i
  // Most of a label's words (at least one that is not a filler word).
  const filler = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'on', 'in', 'for', 'it', 'my', 'please'])
  let best = -1
  let bestScore = 0
  labels.forEach((l, i) => {
    const key = l.filter((w) => !filler.has(w))
    if (!key.length) return
    const hit = key.filter((w) => said.includes(w)).length / key.length
    if (hit > bestScore && hit >= 0.5) { best = i; bestScore = hit }
  })
  if (best >= 0) return best
  // "The last one", "the second one", "number two": a place, in a short answer only.
  if (said.length > 4) return -1
  if (said.includes('last')) return options.length - 1
  const n = Math.min(options.length, ORDINALS.length)
  for (let i = 0; i < n; i += 1) if (said.includes(ORDINALS[i])) return i
  for (let i = 0; i < n; i += 1) if (NUMBERS[i].some((w) => said.includes(w))) return i
  return -1
}

/** Every option his words name, for a question that takes several ("Spotify and brown noise"). */
export function matchOptions(sentence, options = [], matched = -1) {
  const said = words(sentence)
  if (!said.length) return matched >= 0 ? [matched] : []
  if (said.some((w) => NEGATION.has(w))) return []
  // HA's own match (`matched`) first, then the longest label first, each match taken out of
  // what he said, so "brown noise" is not also "noise".
  let text = ` ${said.join(' ')} `
  const picked = []
  const all = options.map((o, i) => ({ i, l: words(o?.label ?? o) }))
  const order = [...all.filter((o) => o.i === matched), ...all.filter((o) => o.i !== matched).sort((a, b) => b.l.length - a.l.length)]
  if (matched >= 0) picked.push(matched)
  for (const { i, l } of order) {
    const phrase = ` ${l.join(' ')} `
    if (!l.length || !text.includes(phrase)) continue
    text = text.replace(phrase, ' | ')
    if (i !== matched) picked.push(i)
  }
  return picked.sort((a, b) => a - b)
}

// hassil (HA's sentence matcher) reads punctuation as template syntax and HA refuses
// such an answer before asking: letters, digits, spaces and apostrophes only.
const hassilSafe = (s) => String(s || '').replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim()

/** A question as the speaker asks it: the question, then its choices briefly ("Spotify or brown noise?"). */
export function questionSpeech(q) {
  const question = plainSpeech(q?.question || '')
  const labels = (q?.options || []).map((o) => plainSpeech(o.label)).filter(Boolean).slice(0, 5)
  if (!labels.length) return question
  const choices = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} or ${labels[labels.length - 1]}`
  return `${question.replace(/\?$/, '')}: ${choices}?`
}

/**
 * `home`: the home service (callService, askQuestion, getState). `homeReady()`: HA is set up and connected.
 * `quiet(at)`: inside the owner's quiet hours. `condense`: see spokenAnswer.
 * Only the satellite that heard the request is spoken on: a request typed in HA's
 * Assist names none, and its answer goes to the phone.
 */
export function createSpeakBack({ home, homeReady = () => false, condense = null, quiet = () => false, ctx = { actor: 'system', channel: 'voice' }, log = () => {}, scrub = (t) => String(t), now = () => Date.now() }: {
  home: any; homeReady?: () => boolean
  condense?: ((text: string) => Promise<string>) | null; quiet?: (at: number) => boolean; ctx?: Record<string, any>
  log?: (msg: string) => void; scrub?: (t: any) => string; now?: () => number
}) {
  async function target(satellite, idleOnly = false) {
    if (!homeReady()) return null
    const id = typeof satellite === 'string' && satellite.startsWith('assist_satellite.') ? satellite : null
    if (!id) return null
    const state = await home.getState(id).catch(() => null)
    return state && (idleOnly ? state.state === 'idle' : state.state !== 'unavailable') ? id : null
  }

  /** Whether a hand-off's answer can be spoken at all (the lane says "On it." or the phone line). */
  async function available(satellite) {
    try { return Boolean(await target(satellite)) } catch { return false }
  }

  /**
   * Say `message` on the satellite; `listen` keeps it listening for his reply. True once
   * HA has said it (the call returns after playback, hence the long timeout). `exclusive`
   * holds the speaker while it speaks, and says nothing (false) while a question holds it.
   */
  async function say(satellite, message, { listen = false, exclusive = false, idleOnly = false, when = null }: { listen?: boolean; exclusive?: boolean; idleOnly?: boolean; when?: (() => boolean) | null } = {}) {
    const id = await target(satellite, idleOnly)
    if (!id || !message) return false
    const release = exclusive ? claim(satellite, id) : () => {}
    if (!release) return false
    // `when()` is asked once the speaker is held, so nothing can start between it and the call.
    if (when && !when()) { release(); return false }
    try {
      await home.callService(listen
        ? { domain: 'assist_satellite', service: 'start_conversation', target: { entity_id: [id] }, data: { start_message: message, preannounce: false } }
        : { domain: 'assist_satellite', service: 'announce', target: { entity_id: [id] }, data: { message, preannounce: false } }, ctx, { timeoutMs: SAY_TIMEOUT_MS })
      return true
    } catch (e) {
      log(`home voice: could not speak on ${id}: ${scrub(e?.message || e)}`)
      return false
    } finally {
      release()
    }
  }

  /**
   * Waits until the satellite has finished its own answer: HA drops a pipeline that is still
   * speaking when it is asked something. True once idle, false past `timeoutMs`: he is talking
   * to it, or it is gone, so nothing should be asked.
   */
  async function whenIdle(satellite, { timeoutMs = IDLE_WAIT_MS, pollMs = 250 }: { timeoutMs?: number; pollMs?: number } = {}) {
    if (!await target(satellite).catch(() => null)) return false
    const until = Date.now() + timeoutMs
    while (!await target(satellite, true).catch(() => null)) {
      if (Date.now() >= until) return false
      await new Promise((resolve) => { setTimeout(resolve, pollMs) })
    }
    return true
  }

  function progress(satellite, { signal, busy, searching, delayMs = 12_000 }) {
    let stopped = false
    let pending = Promise.resolve(false)
    const timer = setTimeout(() => {
      const when = () => !stopped && !signal.aborted && !busy()
      if (!when()) return
      const message = searching() ? "I'm still looking into that." : "I'm still working on that."
      pending = say(satellite, message, { exclusive: true, idleOnly: true, when }).catch(() => false)
    }, delayMs)
    timer.unref?.()
    return () => {
      stopped = true
      clearTimeout(timer)
      return pending
    }
  }

  /**
   * A finished hand-off turn: speak its reply. `{ spoken, listening, satellite, reason }`;
   * `spoken: false` means push it to the phone instead. `followUp.arm(id)` runs before a
   * question is asked, since his answer can arrive before HA's call returns, and
   * `followUp.done(id, ok)` after it.
   */
  async function answer({ satellite = null, text = '', story = false, ranMs = 0, followUp = null }: { satellite?: string | null; text?: string; story?: boolean; ranMs?: number; followUp?: { arm: (id: string) => boolean | void; done: (id: string, ok: boolean) => void } | null } = {}) {
    if (ranMs > LONG_RUN_MS && quiet(now())) return { spoken: false, reason: 'quiet' }
    const id = await target(satellite).catch(() => null)
    if (!id) return { spoken: false, reason: 'no_satellite' }
    const said = story ? plainSpeech(text) : await spokenAnswer(text, { condense })
    if (!said) return { spoken: false, reason: 'empty' }
    const listening = !story && /\?\s*$/.test(said)
    // Another question is being asked, or another chat's still waits, on this satellite: this one goes to the phone.
    const release = listening || story ? claim(satellite, id) : () => {}
    if (!release) return { spoken: false, reason: 'busy' }
    let spoken = false
    try {
      if (listening && followUp?.arm(id) === false) return { spoken: false, reason: 'busy' }
      spoken = await say(id, said, { listen: listening })
      if (listening) followUp?.done(id, spoken)
    } finally {
      release()
    }
    return { spoken, listening: spoken && listening, satellite: id, said, reason: spoken ? null : 'speak_failed' }
  }

  // One question at a time per speaker, whoever asks (a chat's questions, a reply that
  // ends in a question, a T3 Code read-back): a second is refused, never spoken over.
  const asks = new Set<string>()
  function claim(...keys) {
    const ids = [...new Set(keys.filter(Boolean).map(String))]
    if (!ids.length || ids.some((k) => asks.has(k))) return null
    for (const k of ids) asks.add(k)
    return () => { for (const k of ids) asks.delete(k) }
  }
  /** Whether a question is being asked on that speaker right now. */
  function asking(satellite) {
    return !!satellite && asks.has(String(satellite))
  }

  /**
   * Ask once out loud, then once more if nothing was heard. The answer heard, or null.
   * `mayAsk()` is checked before every ask, the second included (quiet hours may have begun).
   */
  async function hear(id, speech, answers = [], signal = null, mayAsk = null) {
    for (let i = 0; i < ASK_TRIES; i += 1) {
      if (signal?.aborted || (mayAsk && !mayAsk())) return null
      try {
        const r = await home.askQuestion(id, i ? `Sorry, I didn't catch that. ${speech}` : speech, { answers, ctx })
        if (r?.sentence) return r
      } catch (e) {
        // HA fails with translation_key no_answer when it heard nothing: silence, asked again.
        if (e?.translationKey === 'no_answer' || e?.code === 'no_answer') continue
        log(`home voice: could not ask on ${id}: ${scrub(e?.message || e)}`)
        return null
      }
    }
    return null
  }

  /**
   * The chat's questions (chat/questions.ts) asked out loud, one at a time. Answers
   * `{ [question id]: [labels or his own words] }`, or null when any went unanswered or
   * `signal` ended it (the caller then leaves them to the dashboard and the phone).
   * `onBusy` is called when another question already holds the speaker (also null),
   * `mayAsk()` before every single ask, and `onAnswer()` after each answer heard.
   */
  async function askQuestions(satellite, questions = [], { signal = null, onBusy = null, mayAsk = null, onAnswer = null }: { signal?: AbortSignal | null; onBusy?: (() => void) | null; mayAsk?: (() => boolean) | null; onAnswer?: (() => void) | null } = {}) {
    const id = await target(satellite).catch(() => null)
    if (!id || !questions.length) return null
    const release = claim(satellite, id)
    if (!release) { onBusy?.(); return null }
    try {
      return await askEach(id, questions, signal, mayAsk, onAnswer)
    } finally {
      release()
    }
  }

  async function askEach(id, questions, signal, mayAsk = null, onAnswer = null) {
    const answers = {}
    for (const q of questions) {
      const options = q.options || []
      const choices = options.map((o, i) => ({ id: String(i), sentences: [hassilSafe(o.label)].filter(Boolean) })).filter((c) => c.sentences.length)
      const heard = await hear(id, questionSpeech(q), choices, signal, mayAsk)
      if (!heard || signal?.aborted) return null
      onAnswer?.()
      const byId = heard.id !== null && /^\d+$/.test(heard.id) ? Number(heard.id) : -1
      if (q.multiSelect) {
        // The one HA matched, and every other label he named in the rest of what he said.
        const picked = matchOptions(heard.sentence, options, byId >= 0 && byId < options.length ? byId : -1)
        answers[q.id] = picked.length ? picked.map((i) => options[i].label) : [heard.sentence]
        continue
      }
      const picked = byId >= 0 && byId < options.length ? byId : matchOption(heard.sentence, options)
      answers[q.id] = [picked >= 0 ? options[picked].label : heard.sentence]
    }
    return answers
  }

  /**
   * One question out loud with set answers (asked once more on silence): what HA heard,
   * `{ id, sentence }`, or null for silence, an HA error or `signal` ending it. Whether
   * that is a yes is the caller's rule (home/voice/t3-threads.ts `saidYes`).
   */
  async function hearAnswer(satellite, speech, choices = [], { signal = null, onBusy = null, mayAsk = null }: { signal?: AbortSignal | null; onBusy?: (() => void) | null; mayAsk?: (() => boolean) | null } = {}) {
    const id = await target(satellite).catch(() => null)
    if (!id || !speech) return null
    const release = claim(satellite, id)
    if (!release) { onBusy?.(); return null }
    try {
      const heard = await hear(id, speech, choices, signal, mayAsk)
      return heard && !signal?.aborted ? heard : null
    } finally {
      release()
    }
  }

  return { available, say, whenIdle, progress, answer, askQuestions, hearAnswer, asking }
}
