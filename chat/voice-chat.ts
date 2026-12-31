// chat/voice-chat.ts — the Voice chat: what was said to Totem through Home Assistant's
// voice pipeline, and what Totem said back (home/voice/, docs/home.md § Voice).
//
// One chat, `kind: 'voice'`, made and written only by the bridge: a client's turn,
// queue, steer or delete is refused for it (bridge.ts `isVoiceChat`). Each exchange is
// appended as the owner's words (marked `voice`) and Totem's spoken answer. Audio
// never reaches Totem; this is text only. Messages older than 30 days are dropped
// once a day (`pruneVoiceMessages`), and nothing else in the chat is touched: not
// its title, its sessions, or the chat itself (docs/home-design.md invariant 3).
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const VOICE_THREAD_ID = 'voice'
export const VOICE_KEEP_DAYS = 30
const DAY_MS = 86_400_000

/**
 * A T3 Code thread's brief, started by voice (home/voice/t3-threads.ts), saved in the
 * Voice chat's outputs folder (0600). Its path.
 */
export async function saveVoiceBrief(outputsDir, { title, markdown }, now = new Date()) {
  const dir = join(outputsDir, VOICE_THREAD_ID, 't3-briefs')
  await mkdir(dir, { recursive: true })
  const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'brief'
  const file = join(dir, `${now.toISOString().slice(0, 10)}-${slug}-${randomUUID().slice(0, 8)}.md`)
  await writeFile(file, markdown, { mode: 0o600 })
  return file
}

/** Drops, in place, the messages older than `days`; returns how many went. */
export function pruneVoiceMessages(thread, now = Date.now(), days = VOICE_KEEP_DAYS) {
  const cutoff = now - days * DAY_MS
  const before = thread.messages.length
  thread.messages = thread.messages.filter((m) => Number(m.createdAt) >= cutoff)
  return before - thread.messages.length
}

/**
 * The Voice chat's writer over a thread store (chat/store.ts): `append` one
 * exchange, `prune` the old messages. Neither marks the chat as waiting on the
 * owner: he heard the answer already.
 */
export function createVoiceChat({ threads, now = () => Date.now() }) {
  const create = () => ({ id: VOICE_THREAD_ID, kind: 'voice', title: 'Voice', createdAt: now(), updatedAt: now(), messages: [] })

  async function append({ heard, said, model = '', durationMs = 0, at = now(), handoffThreadId = null }) {
    return threads.update(VOICE_THREAD_ID, (t) => {
      t.kind = 'voice'
      if (!t.title) t.title = 'Voice'
      t.messages.push({ id: randomUUID(), role: 'user', content: String(heard), createdAt: at, voice: true })
      t.messages.push({
        id: randomUUID(), role: 'assistant', content: String(said), createdAt: now(), status: 'done',
        provider: 'home-voice', ...(model ? { model } : {}), ...(durationMs ? { durationMs } : {}),
        // The chat a hand-off started, so this answer links to it.
        ...(handoffThreadId ? { handoffThreadId } : {}),
      })
      // `updatedAt` is left alone: an exchange does not move the Voice chat to the top
      // of the chats list (it is listed by when it was made).
    }, { create: create() })
  }

  /**
   * Totem's own line in the Voice chat with nothing heard before it: what became of a
   * T3 Code thread started or steered by voice, its link in the Markdown (home/voice/t3-threads.ts).
   */
  async function note({ said, at = now() }: { said: string; at?: number }) {
    return threads.update(VOICE_THREAD_ID, (t) => {
      t.kind = 'voice'
      if (!t.title) t.title = 'Voice'
      t.messages.push({
        id: randomUUID(), role: 'assistant', content: String(said), createdAt: at, status: 'done', provider: 'home-voice',
      })
    }, { create: create() })
  }

  /**
   * The last `limit` exchanges of the last `days`, oldest first: `{ at, heard, said, later }`, `later` being the
   * answer a hand-off's chat ended with. Evidence for "fix yourself" (home/voice/t3-threads.ts), and what
   * the speaker looks back on (`said_earlier`, home/voice/tools.ts).
   */
  async function recent({ limit = 12, days = 1 }: { limit?: number; days?: number } = {}) {
    const messages = (await threads.get(VOICE_THREAD_ID))?.messages || []
    const out = []
    for (const [i, m] of messages.entries()) {
      const reply = messages[i + 1]
      if (m.role === 'user' && reply?.role === 'assistant' && now() - Number(m.createdAt) <= days * DAY_MS) out.push({ m, reply })
    }
    return Promise.all(out.slice(-limit).map(async ({ m, reply }) => {
      const chat = reply.handoffThreadId ? await Promise.resolve(threads.get(reply.handoffThreadId)).catch(() => null) : null
      // The reply to these words only: the same chat may go on with other things, typed ones too.
      const turn = chat?.messages?.findIndex((x) => x.role === 'user' && x.handoff === 'voice' && x.content === m.content && Number(x.createdAt) >= Number(m.createdAt)) ?? -1
      const answered = turn >= 0 ? chat.messages[turn + 1] : null
      const later = answered?.role === 'assistant' ? answered.content || '' : ''
      return { at: new Date(Number(m.createdAt)).toISOString(), heard: String(m.content), said: String(reply.content), ...(later ? { later: String(later) } : {}) }
    }))
  }

  /** Drops messages past the 30 days. Returns how many went (0 when there is no Voice chat). */
  async function prune(at = now()) {
    const current = await threads.get(VOICE_THREAD_ID)
    if (!current || !pruneVoiceMessages({ messages: [...current.messages] }, at)) return 0
    let dropped = 0
    await threads.update(VOICE_THREAD_ID, (t) => { dropped = pruneVoiceMessages(t, at) })
    return dropped
  }

  return { append, note, recent, prune }
}
