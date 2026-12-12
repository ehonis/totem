// home/voice/model.ts — one streaming call to an OpenAI-compatible chat API
// (CLIProxy's /v1/chat/completions), for the voice lane.
//
// Not an agent CLI: a CLI's start-up alone is longer than a spoken answer may take
// (docs/home-design.md §5). The caller's AbortSignal is the deadline. `fetch` is
// injected so tests use a fake model. The key goes only to the URL it was saved
// with (home/settings.ts) and never into an error: every message is scrubbed.
import { scrubWith } from '../client.ts'

export class VoiceModelError extends Error {
  declare status: number
  constructor(message, { status = 0 }: { status?: number } = {}) {
    super(message)
    this.name = 'VoiceModelError'
    this.status = status
  }
}

// Endpoints and models that refused `reasoning_effort`: asked without it from then on.
const NO_REASONING_EFFORT = new Set<string>()

/** `…/v1` or a full `…/chat/completions` URL, as the endpoint to POST to. */
export function completionsUrl(base) {
  const url = String(base || '').trim().replace(/\/+$/, '')
  if (!url) return ''
  return /\/chat\/completions$/.test(url) ? url : `${url}/chat/completions`
}

/**
 * Streams one completion. Returns `{ text, toolCalls, finishReason, firstTokenMs }`;
 * `toolCalls` is `[{ id, name, arguments }]` with `arguments` still a string.
 * `onText(delta)` sees the words as they come.
 */
export async function streamCompletion({ url, key, model, messages, tools, signal, fetch: fetchImpl = globalThis.fetch, maxTokens = 1024, onText = () => {}, now = () => Date.now() }: { url: string; key?: string; model: string; messages: any[]; tools?: readonly any[]; signal?: AbortSignal; fetch?: typeof globalThis.fetch; maxTokens?: number; onText?: (delta: string) => void; now?: () => number }) {
  const endpoint = completionsUrl(url)
  if (!endpoint) throw new VoiceModelError('the voice model is not set up')
  const scrub = (text) => scrubWith([key], String(text ?? ''))
  const started = now()
  const refused = `${endpoint} ${model}`
  const post = (reasoning) => fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({ model, messages, stream: true, max_tokens: maxTokens, ...(reasoning ? { reasoning_effort: 'none' } : {}), ...(tools?.length ? { tools, tool_choice: 'auto' } : {}) }),
    signal,
  })
  let res
  let detail = null
  try {
    res = await post(!NO_REASONING_EFFORT.has(refused))
    if (!res.ok) {
      detail = await res.text().catch(() => '')
      // A server that does not take `reasoning_effort` refuses the request; ask it again without.
      if ((res.status === 400 || res.status === 422) && /reasoning/i.test(detail) && !NO_REASONING_EFFORT.has(refused)) {
        NO_REASONING_EFFORT.add(refused)
        res = await post(false)
        detail = null
      }
    }
  } catch (e) {
    if (signal?.aborted) throw signal.reason ?? e
    throw new VoiceModelError(`the voice model did not answer: ${scrub(e?.message || e)}`)
  }
  if (!res.ok) {
    if (detail === null) detail = await res.text().catch(() => '')
    detail = detail.slice(0, 200)
    throw new VoiceModelError(`the voice model answered ${res.status}${detail ? `: ${scrub(detail)}` : ''}`, { status: res.status })
  }

  let text = ''
  let finishReason = null
  let firstTokenMs = null
  const calls = []
  const take = (chunk) => {
    const choice = chunk?.choices?.[0]
    if (!choice) return
    const delta = choice.delta || choice.message || {}
    if (typeof delta.content === 'string' && delta.content) {
      if (firstTokenMs === null) firstTokenMs = now() - started
      text += delta.content
      onText(delta.content)
    }
    for (const tc of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      if (firstTokenMs === null) firstTokenMs = now() - started
      const i = Number.isInteger(tc.index) ? tc.index : calls.length
      const call = calls[i] ||= { id: '', name: '', arguments: '' }
      if (tc.id) call.id = tc.id
      if (tc.function?.name) call.name += tc.function.name
      if (typeof tc.function?.arguments === 'string') call.arguments += tc.function.arguments
    }
    if (choice.finish_reason) finishReason = choice.finish_reason
  }

  const type = String(res.headers?.get?.('content-type') || '')
  if (!type.includes('text/event-stream')) {
    // A server that ignored `stream` and sent the whole answer.
    const raw = await res.text()
    if (raw.trim()) {
      let body
      try { body = JSON.parse(raw) } catch { throw new VoiceModelError('the voice model sent something that is not JSON') }
      take(body)
    }
  } else {
    const decoder = new TextDecoder()
    let buffer = ''
    const reader = res.body.getReader()
    const line = (raw) => {
      const l = raw.trim()
      if (!l.startsWith('data:')) return
      const data = l.slice(5).trim()
      if (!data || data === '[DONE]') return
      try { take(JSON.parse(data)) } catch {}
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        line(buffer.slice(0, nl))
        buffer = buffer.slice(nl + 1)
      }
    }
    if (buffer) line(buffer)
  }
  const toolCalls = calls.filter((c) => c && c.name).map((c, i) => ({ id: c.id || `call_${i}`, name: c.name, arguments: c.arguments || '{}' }))
  return { text, toolCalls, finishReason, firstTokenMs }
}
