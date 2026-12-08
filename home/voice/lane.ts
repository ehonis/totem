// home/voice/lane.ts — the voice lane: Totem as Home Assistant's conversation agent
// (docs/home-design.md §5, docs/home.md § Voice).
//
// HA hears "Hey Totem", turns speech into text, tries its own intents, and sends the
// rest here. The answer has to be spoken within HA's 8 s, so this is one direct,
// streaming model call (home/voice/model.ts) with a narrow tool loop
// (home/voice/tools.ts), never an agent CLI: a CLI's start-up alone is too slow.
//
// The loop: the model sees the request with what it needs to answer most things
// without a tool (the date, the devices and their states, the weather now); it may
// call tools, whose results go back for one more round, at most ROUNDS rounds.
// Two shortcuts save a round: a round whose calls were all device commands that
// worked, with no words, is answered "Okay." without asking the model again, and a
// hand-off answers at once. Everything runs under one hard cap (7 s) so HA's own
// timeout never fires first; past it, the answer is a spoken fallback.
//
// "Real work" is the model's call, made through the hand_off tool, whose
// description names what this lane cannot do (the web, writing, email, code, many
// steps, a long answer). It answers "On it, I'll send it to your phone." and starts
// a normal Totem chat with the request, which notifies when it finishes.
//
// Each exchange is appended to the Voice chat (chat/voice-chat.ts). Audio never reaches
// Totem. A conversation continues for 5 minutes by HA's conversationId.
import { streamCompletion } from './model.ts'
import { CONTROL_DOMAINS, VOICE_TOOLS } from './tools.ts'

export const DEFAULT_VOICE_MODEL = 'claude-haiku-5-5'
export const VOICE_CAP_MS = 7_000
export const CONVERSATION_TTL_MS = 5 * 60_000
const ROUNDS = 4
const MAX_TURNS = 6 // earlier exchanges kept per conversation
const MAX_CONVERSATIONS = 50
const MAX_DEVICES = 80
const SPEECH_MAX = 600

export const SPEECH = Object.freeze({
  ok: 'Okay.',
  handoff: 'On it, I\'ll send it to your phone.',
  // The cap fired after a hand-off was already sent, or while something was being done.
  handoffSent: 'Okay, I\'ve sent it to your phone.',
  working: 'Still working on that.',
  cantHandOff: 'I can\'t hand that off right now.',
  timeout: 'Sorry, that\'s taking me too long. Try asking again.',
  error: 'Sorry, I can\'t think right now. Try again in a minute.',
  unset: 'My voice model isn\'t set up in Totem yet.',
  confused: 'Sorry, I couldn\'t work that out.',
})

const STYLE = [
  'Your words are spoken aloud by a text-to-speech voice. Plain sentences only: no Markdown, lists, emoji, symbols or links.',
  'How much to say: after a device command, say "Okay." or nothing. A fact gets one sentence. An open question gets a short, natural answer of two or three sentences at most.',
  'Real work goes to hand_off, with nothing else: anything needing the web, research, writing or sending something, email, code, several steps, or a long answer. Never say you cannot do it; hand it off.',
  'Use a tool only when the answer is not already below. Ask a short question back only when you truly cannot act without it.',
].join('\n')

/** Speech as the speaker should say it: no Markdown, one paragraph, not too long. */
export function speakable(text) {
  let out = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_`#>|~]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (out.length > SPEECH_MAX) {
    const cut = out.slice(0, SPEECH_MAX)
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '))
    out = end > 80 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`
  }
  return out
}

// A tool call's identity within one request: its name and its arguments, keys sorted.
function callKey(c) {
  // At most one hand-off per request, whatever titles the model gives it.
  if (c.name === 'hand_off') return 'hand_off'
  let args = c.arguments
  try {
    const sort = (v) => (Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v)
    args = JSON.stringify(sort(JSON.parse(c.arguments || '{}')))
  } catch {}
  return `${c.name}:${args}`
}

const raceSignal = (promise, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason)
  const onAbort = () => reject(signal.reason)
  signal.addEventListener('abort', onAbort, { once: true })
  promise.then((v) => { signal.removeEventListener('abort', onAbort); resolve(v) }, (e) => { signal.removeEventListener('abort', onAbort); reject(e) })
})

/**
 * `config()`: { url, key, model } for the model, read on every request.
 * `home`: the home service, `homeReady()`: HA is set up and connected.
 * `tools`: createVoiceTools(...). `chat`: createVoiceChat(...).
 * `dateContext()`: the date block every prompt carries (away/grounding.ts).
 */
export function createVoiceLane({
  config, home, homeReady = () => false, tools, chat, dateContext = () => '', ownerName = '',
  fetch: fetchImpl = globalThis.fetch, now = () => Date.now(), log = () => {}, scrub = (t) => String(t),
  capMs = VOICE_CAP_MS, conversationTtlMs = CONVERSATION_TTL_MS, contextWaitMs = 800,
}: {
  config: any; home?: any; homeReady?: () => boolean; tools?: any; chat?: any; dateContext?: () => string; ownerName?: string
  fetch?: typeof globalThis.fetch; now?: () => number; log?: (msg: string) => void; scrub?: (text: any) => string
  capMs?: number; conversationTtlMs?: number; contextWaitMs?: number
}) {
  const conversations = new Map() // conversationId -> { turns: [{ role, content }], at }
  let lastPrune = 0

  function history(id, at) {
    for (const [k, v] of conversations) if (at - v.at > conversationTtlMs) conversations.delete(k)
    return id ? conversations.get(id)?.turns || [] : []
  }

  function remember(id, heard, said, at) {
    if (!id) return
    const turns = [...(conversations.get(id)?.turns || []), { role: 'user', content: heard }, { role: 'assistant', content: said }]
    conversations.delete(id) // re-insert: the map stays in recency order
    conversations.set(id, { turns: turns.slice(-MAX_TURNS * 2), at })
    while (conversations.size > MAX_CONVERSATIONS) conversations.delete(conversations.keys().next().value)
  }

  /** What the model needs to answer most things without a tool: devices, their states, the weather, the room. */
  async function homeContext(satelliteId) {
    if (!homeReady()) return 'Home Assistant is not connected, so the home tools will fail; say so if asked.'
    const read = (async () => {
      const { entities, areas } = await home.listEntities({ limit: 1000 })
      const areaName = new Map((areas || []).map((a) => [a.id, a.name]))
      const lines = entities.filter((e) => CONTROL_DOMAINS.includes(e.domain)).slice(0, MAX_DEVICES)
        .map((e) => `- ${e.name} (${e.id})${e.areaId ? ` in ${areaName.get(e.areaId) || e.areaId}` : ''}: ${e.state}`)
      const weather = entities.find((e) => e.domain === 'weather')
      const here = satelliteId ? entities.find((e) => e.id === satelliteId) : null
      return [
        lines.length ? `Devices you can control:\n${lines.join('\n')}` : 'No controllable devices found.',
        weather ? `Weather now (${weather.name}): ${weather.state}, ${weather.attrs?.temperature ?? '?'}${weather.attrs?.temperature_unit || ''}, humidity ${weather.attrs?.humidity ?? '?'}%.` : '',
        here?.areaId ? `He is speaking in ${areaName.get(here.areaId) || here.areaId}: "the lights" means the ones there unless he names a room.` : '',
      ].filter(Boolean).join('\n\n')
    })()
    // A slow HA read must not eat the answer's time: go without it.
    const timeout = new Promise((resolve) => { const t = setTimeout(() => resolve(null), contextWaitMs); t.unref?.() })
    const got = await Promise.race([read.catch(() => null), timeout])
    return got ?? 'The device list could not be read just now; use the tools.'
  }

  async function systemPrompt({ language, satelliteId }) {
    const who = ownerName ? `${ownerName}'s` : 'the owner\'s'
    return [
      `You are Totem, ${who} assistant, answering through a smart speaker in his home.`,
      STYLE,
      language && !/^en\b/i.test(language) ? `Answer in the language with code ${language}.` : '',
      dateContext(),
      await homeContext(satelliteId),
    ].filter(Boolean).join('\n\n')
  }

  /**
   * One request from HA: `{ text, conversationId, language, deviceId, satelliteId }`.
   * Answers `{ speech, continueConversation }`; never throws for a model or tool
   * failure, which become spoken fallbacks.
   */
  async function converse({ text, conversationId = null, language = 'en', satelliteId = null }: { text?: string; conversationId?: string | null; language?: string; satelliteId?: string | null } = {}) {
    const started = now()
    const heard = String(text || '').trim()
    const { url, key, model: configured } = config()
    const model = configured || DEFAULT_VOICE_MODEL
    let speech
    let outcome = 'answered'
    const used = []
    let modelCalls = 0
    let firstTokenMs = null
    let handoffThreadId = null

    if (!url) {
      speech = SPEECH.unset
      outcome = 'unset'
    } else {
      const ac = new AbortController()
      const cap = setTimeout(() => ac.abort(Object.assign(new Error('voice cap'), { cap: true })), capMs)
      cap.unref?.()
      let acted = false
      // Per call (by name and arguments): side effects begun (a tool calls `began` just
      // before acting), finished and failed. The cap's answer depends on them, and a tool
      // asked after the cap does nothing. An identical call in the same request runs once
      // and shares its result, so a model that repeats itself cannot act twice.
      const begun = new Map() // call key -> tool name
      const finished = new Set()
      const failed = new Set()
      const runs = new Map() // call key -> its result
      try {
        const earlier = history(conversationId, started)
        const turn = { signal: ac.signal, heard, earlier: earlier.filter((m) => m.role === 'user').map((m) => m.content) }
        const runCall = (c) => {
          const k = callKey(c)
          if (!runs.has(k)) {
            runs.set(k, tools.call(c, { ...turn, began: () => begun.set(k, c.name) }).then((r) => {
              if (r && !r.error) finished.add(k)
              else failed.add(k)
              if (c.name === 'hand_off' && r?.threadId) handoffThreadId = r.threadId
              return r
            }))
          }
          return runs.get(k)
        }
        const messages = [
          { role: 'system', content: await raceSignal(systemPrompt({ language, satelliteId }), ac.signal) },
          ...earlier,
          { role: 'user', content: heard },
        ]
        while (modelCalls < ROUNDS) {
          const res = await streamCompletion({ url, key, model, messages, tools: VOICE_TOOLS, signal: ac.signal, fetch: fetchImpl, now })
          modelCalls += 1
          if (firstTokenMs === null) firstTokenMs = res.firstTokenMs
          if (!res.toolCalls.length) { speech = res.text; break }
          messages.push({
            role: 'assistant',
            content: res.text || null,
            tool_calls: res.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })),
          })
          const results = await raceSignal(Promise.all(res.toolCalls.map(runCall)), ac.signal)
          res.toolCalls.forEach((c, i) => {
            used.push(c.name)
            messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(results[i]).slice(0, 4000) })
          })
          const ok = (i) => results[i] && !results[i].error
          if (res.toolCalls.some((c, i) => c.name === 'hand_off' && ok(i))) { speech = SPEECH.handoff; outcome = 'handoff'; break }
          // A hand-off that could not start (no account can run it) is said plainly.
          if (res.toolCalls.some((c, i) => c.name === 'hand_off' && !ok(i))) { speech = SPEECH.cantHandOff; outcome = 'handoff_failed'; break }
          const controls = res.toolCalls.every((c) => c.name === 'home_control')
          if (controls && res.toolCalls.every((_, i) => ok(i))) {
            acted = true
            if (!res.text.trim()) { speech = SPEECH.ok; break }
          }
        }
        if (speech === undefined) speech = acted ? SPEECH.ok : SPEECH.confused
        if (!speakable(speech)) speech = acted ? SPEECH.ok : SPEECH.confused
      } catch (e) {
        if (ac.signal.aborted && ac.signal.reason?.cap) {
          // Never "try again" for something still under way: a retry would do it twice. A
          // call that failed is not under way; with only failures it is the timeout line.
          const keys = [...begun.keys()]
          const handoffStarted = keys.some((k) => begun.get(k) === 'hand_off' && !failed.has(k))
          const inFlight = keys.some((k) => !finished.has(k) && !failed.has(k))
          speech = handoffStarted ? SPEECH.handoffSent : inFlight ? SPEECH.working : acted || keys.some((k) => finished.has(k)) ? SPEECH.ok : SPEECH.timeout
          outcome = 'timeout'
        } else {
          speech = SPEECH.error
          outcome = 'error'
          log(`home voice: ${scrub(e?.message || e)}`)
        }
      } finally {
        clearTimeout(cap)
      }
    }

    speech = speakable(speech)
    const durationMs = now() - started
    log(`home voice: ${outcome} in ${durationMs} ms (${modelCalls} model calls, first token ${firstTokenMs ?? '-'} ms${used.length ? `, tools ${used.join(',')}` : ''})`)
    if (outcome === 'answered' || outcome === 'handoff') remember(conversationId, heard, speech, now())
    try {
      await chat.append({ heard, said: speech, model: url ? model : '', durationMs, at: started, handoffThreadId })
    } catch (e) {
      log(`home voice: transcript not saved: ${scrub(e?.message || e)}`)
    }
    return { speech, continueConversation: outcome === 'answered' && /\?\s*$/.test(speech) }
  }

  /** The daily job: drop Voice chat messages past 30 days. Runs on the bridge's tick. */
  async function tick(at = now()) {
    if (at - lastPrune < 86_400_000) return 0
    lastPrune = at
    return chat.prune(at)
  }

  return { converse, tick }
}
