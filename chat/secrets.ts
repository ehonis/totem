// Only the request and its outcome are chat events. Answers go directly from
// the owner route to this run, never through the ordinary question machinery.
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

export const SECRET_TOOL = 'request_secret'
export const SECRET_RULES =
  'For a password, API key, verification code or other private input only the owner can provide, call request_secret (browser__request_secret through the gateway). ' +
  'Never ask in chat or ask_questions. Use delivery file for a local command, secretRef only for a browser password input. For codes in ordinary web inputs use preview_handoff. ' +
  'Never read a value into context, print it, put it in arguments, logs or a reply, or save it unless explicitly asked. If unavailable or declined, explain what is blocked.'
export const SECRET_DESCRIPTOR = {
  name: SECRET_TOOL, title: 'Request private input',
  description: SECRET_RULES + ' Give the reason and one label per single-line input. For secretRef, supply the exact HTTPS page URL and pass the one-use reference to preview_type. For file, read the private file only inside the command, preferably via stdin. Files last until this reply ends or one hour.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['label', 'reason', 'delivery'],
    properties: {
      label: { type: 'string' }, reason: { type: 'string' }, placeholder: { type: 'string' },
      url: { type: 'string', description: 'HTTPS setup link or destination for a password.' },
      delivery: { type: 'string', enum: ['file', 'secretRef'] },
      fields: { type: 'array', description: 'For file only. Returns files by name. Inputs are masked unless secret is false.', minItems: 1, maxItems: 8,
        items: { type: 'object', additionalProperties: false, required: ['name', 'label'], properties: {
          name: { type: 'string' }, label: { type: 'string' }, placeholder: { type: 'string' }, optional: { type: 'boolean' }, secret: { type: 'boolean' },
        } } },
    },
  },
}

const text = (s: unknown, max = 160) => typeof s === 'string' ? s.trim().slice(0, max) : ''
function metadata(input) {
  const label = text(input.label)
  const reason = text(input.reason, 1000)
  const delivery = input.delivery
  if (!label || !reason || !['file', 'secretRef'].includes(delivery)) throw new Error('Supply label, reason and delivery (file or secretRef).')
  let url: string | undefined
  if (input.url != null || delivery === 'secretRef') {
    if (typeof input.url !== 'string' || input.url.length > 2048) throw new Error('Supply an HTTPS URL.')
    const page = URL.parse(input.url)
    if (!page || page.protocol !== 'https:' || page.username || page.password) throw new Error('Supply an HTTPS URL without credentials.')
    url = page.href
  }
  const fields = input.fields ?? [{ name: 'value', label, placeholder: input.placeholder }]
  if (!Array.isArray(fields) || !fields.length || fields.length > 8 || (delivery === 'secretRef' && fields.length !== 1)) throw new Error('Use one field for a browser password or up to eight for files.')
  const names = new Set()
  return { label, reason, delivery, url, fields: fields.map(f => {
    const name = text(f?.name, 64)
    const title = text(f?.label)
    if (!title || name !== f.name || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(name) || name in Object.prototype || names.has(name)) throw new Error('Use unique field names starting with a letter and a label for each.')
    names.add(name)
    return { name, label: title, placeholder: text(f.placeholder), optional: f.optional === true, secret: delivery === 'secretRef' || f.secret !== false }
  }) }
}

export function normalizeSecretPart(p): Record<string, any> | null {
  try {
    if (!text(p.id)) return null
    return { type: 'secret', id: text(p.id), ...metadata(p), status: ['pending', 'provided', 'declined'].includes(p.status) ? p.status : 'expired' }
  } catch { return null }
}

const directory = join(homedir(), '.cache', 'totem', 'chat-secrets')
const lifetime = 60 * 60_000
// Recover files left by an unclean exit. Ignore everything except our own filenames.
export function sweepSecretFiles(dir = directory) {
  try {
    for (const name of readdirSync(dir)) {
      if (!/^[a-f0-9-]{36}$/.test(name)) continue
      const file = join(dir, name)
      try { if (Date.now() - statSync(file).mtimeMs >= lifetime) unlinkSync(file) } catch {}
    }
  } catch {}
}

const result = (message: string, isError = false) => ({ content: [{ type: 'text', text: message }], isError })
type Response = ReturnType<typeof result>

export function createSecretRequests({ signal, browser, local, emit, hold, dir = directory }: {
  signal: AbortSignal; browser: boolean; local: boolean; emit: (part: any) => void; hold: () => () => void; dir?: string
}) {
  const refs = new Map<string, { origin: string; value: string }>()
  const files = new Set<string>()
  // A command can echo its stdin or a page can repeat a password in its
  // console. Suppress literal echoes in the run's tool output as a backstop.
  const redactions = new Set<string>()
  let patterns: (string | RegExp)[] = []
  function protect(value: string) {
    redactions.add(value)
    redactions.add(JSON.stringify(value).slice(1, -1))
    // Longer secrets can contain shorter ones. A short PIN should match
    // on its own without changing every port number and file name in a reply.
    patterns = [...redactions].sort((a, b) => b.length - a.length).map(v => v.length >= 4 ? v
      : new RegExp('(?<![a-zA-Z0-9])' + v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-zA-Z0-9])', 'g'))
  }
  function redact(s: string) {
    if (!s || typeof s !== 'string') return s
    for (const value of patterns) s = s.replaceAll(value, '•••')
    return s
  }
  function redactFields(record) {
    if (!record || !patterns.length) return record
    const copy = { ...record }
    for (const key of ['text', 'title', 'detail', 'input', 'output', 'summary', 'prompt', 'progress', 'name', 'reason', 'path']) {
      if (typeof copy[key] === 'string') copy[key] = redact(copy[key])
    }
    return copy
  }
  // A CLI may split one echo across several deltas. After delivery, stream
  // complete lines and flush the last one at a tool or turn boundary.
  let tail = ''
  function delta(chunk = '') {
    if (!patterns.length) return chunk
    const joined = tail + chunk
    const end = chunk ? joined.lastIndexOf('\n') + 1 : joined.length
    tail = joined.slice(end)
    return redact(joined.slice(0, end))
  }
  const timers = new Set<NodeJS.Timeout>()
  let pending: { id: string; answer: (body: any) => void; expire: () => void } | undefined
  let closed = false
  function remove(path: string) {
    try { unlinkSync(path) } catch (e) { if (e.code !== 'ENOENT') return }
    files.delete(path)
  }
  function revoke() {
    closed = true
    pending?.expire()
    for (const timer of timers) clearTimeout(timer)
    refs.clear()
    for (const path of files) remove(path)
    signal.removeEventListener('abort', revoke)
  }
  signal.addEventListener('abort', revoke, { once: true })

  function request(input, gone: AbortSignal): Promise<Response> {
    if (closed || signal.aborted || gone.aborted || pending) throw new Error('The run ended or another private request is waiting.')
    if (input.delivery === 'file' && !local) throw new Error('File delivery is unavailable on another computer.')
    if (input.delivery === 'secretRef' && !browser) throw new Error('Browser delivery is unavailable here.')
    if (input.delivery === 'secretRef' && input.fields != null) throw new Error('Use a single label for a browser password.')
    const card = metadata(input)
    const id = randomUUID()
    const release = hold()
    return new Promise(resolve => {
      function finish(status: string, response: Response) {
        clearTimeout(timer)
        gone.removeEventListener('abort', expire)
        pending = undefined
        release()
        emit({ ...card, id, status })
        resolve(response)
      }
      const expire = () => finish('expired', result('Private request expired. Never ask for secrets in chat.', true))
      const timer = setTimeout(expire, 15 * 60_000)
      gone.addEventListener('abort', expire, { once: true })
      pending = { id, expire, answer(body) {
        if (body.action === 'decline') return finish('declined', result('The owner declined. Do not ask again. Explain what is blocked.'))
        const values = body.values
        const invalid = () => { throw Object.assign(new Error('Complete the required fields with single-line values (up to 4096 characters).'), { status: 400 }) }
        if (body.action !== 'provide' || !values || typeof values !== 'object' || Array.isArray(values)) invalid()
        const entries = card.fields.filter(f => Object.hasOwn(values, f.name))
        if (!entries.length || entries.length !== Object.keys(values).length || card.fields.some(f => !f.optional && !Object.hasOwn(values, f.name))) invalid()
        for (const { name } of entries) {
          const v = values[name]
          if (typeof v !== 'string' || !v.length || v.length > 4096 || /[\r\n\0]/.test(v)) invalid()
        }
        if (card.delivery === 'secretRef') {
          const secretRef = 'secret-ref:' + randomUUID()
          protect(values.value)
          protect(secretRef)
          refs.set(secretRef, { origin: new URL(card.url).origin, value: values.value })
          timers.add(setTimeout(() => refs.delete(secretRef), lifetime).unref())
          return finish('provided', result(JSON.stringify({ secretRef })))
        }
        // Bounded synchronous writes keep an abort or a second device from
        // interleaving with a partially delivered set of files.
        const paths: Record<string, string> = {}
        try {
          mkdirSync(dir, { recursive: true, mode: 0o700 })
          chmodSync(dir, 0o700)
          for (const { name } of entries) {
            const path = join(dir, randomUUID())
            paths[name] = path
            writeFileSync(path, values[name], { flag: 'wx', mode: 0o600 })
            files.add(path)
          }
        } catch {
          for (const path of Object.values(paths)) remove(path)
          throw Object.assign(new Error('Could not create the private files.'), { status: 500 })
        }
        for (const { name, secret } of entries) {
          if (secret) protect(values[name])
          protect(paths[name])
        }
        timers.add(setTimeout(() => Object.values(paths).forEach(remove), lifetime).unref())
        finish('provided', result(JSON.stringify(input.fields ? { files: paths } : { file: paths.value })))
      } }
      emit({ ...card, id, status: 'pending' })
    })
  }
  return {
    request, redact, redactFields, delta, revoke,
    get pendingId() { return pending?.id },
    close() { revoke(); redactions.clear(); patterns = []; tail = '' },
    answer(body) {
      if (!pending || pending.id !== body.partId) return false
      pending.answer(body)
      return true
    },
    consume(ref: string) {
      const secret = refs.get(ref)
      refs.delete(ref)
      return secret
    },
  }
}
