// dev/thread-notify.ts — any T3 Code thread telling the owner it needs him, or
// what it just did. docs/dev-tab.md → Thread notifications.
//
// A thread POSTs `{ kind, title, … }` to /api/dev/notify (dev/ingest.ts) through
// the skills repo's `totem-notify`. Two kinds, told apart by the title's first word
// so the lock screen alone says which it is:
//
//   needs-you  "Needs you · Acme #36: merge prod hotfix"     pushed with sound;
//              the same item at most once an hour.
//   update     "Update · Totem: PR #372 opened"              a passive push (no
//              sound, no buzz); one per thread per 15 minutes, later ones folded
//              into the next that goes out.
//
// Each links to the T3 thread when the thread and environment ids came with it.
import { mkdir, readFile, rename, writeFile, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { t3ThreadUrl } from './runs.ts'

export const KINDS = ['needs-you', 'update']
export const NEEDS_YOU_CATEGORY = 'thread.needs-you'
export const UPDATE_CATEGORY = 'thread.update'
export const NEEDS_YOU_DEDUPE_MS = 60 * 60_000
export const UPDATE_GAP_MS = 15 * 60_000
const LABEL = { 'needs-you': 'Needs you', update: 'Update' }
// The bell and the phone keep 120 characters of a title (jobs/store.ts).
const TITLE_MAX = 120
const PLACE_MAX = 40
const MAX_FOLDED = 5
const MAX_THREADS = 500
const ID_RE = /^[A-Za-z0-9:._%-]{1,200}$/

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const oneLine = (value, max) => String(value).replace(/\s+/g, ' ').trim().slice(0, max)
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text)
const hash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16)

/**
 * `<Label> · <place>: <what>` in at most 120 characters. The place is cut first (to
 * 40), then what, so the label and the start of what he is needed for always show.
 */
export function headline(kind, place, what) {
  const head = `${LABEL[kind]} · ${clip(oneLine(place || 'A T3 thread', 200), PLACE_MAX)}: `
  return head + clip(oneLine(what, 600), TITLE_MAX - head.length)
}

/** Where a notice is from: the project, else the thread's title, plus `#n` for a PR. */
export function placeOf({ project, threadTitle, pr }: { project?: string; threadTitle?: string; pr?: any }) {
  const base = project || threadTitle || 'A T3 thread'
  return pr?.number && !base.includes(`#${pr.number}`) ? `${base} #${pr.number}` : base
}

class Invalid extends Error {}
const fail = (message) => { throw new Invalid(message) }

function optString(value, name, max) {
  if (value == null || value === '') return null
  if (typeof value !== 'string' && typeof value !== 'number') fail(`${name} must be a string`)
  return oneLine(value, max) || null
}

function idOf(value, name) {
  const id = optString(value, name, 200)
  if (id && !ID_RE.test(id)) fail(`${name} has characters an id does not`)
  return id
}

function prOf(value) {
  if (value == null || value === '') return null
  if (typeof value === 'number' || /^#?\d+$/.test(String(value).trim())) {
    const number = Number(String(value).trim().replace('#', ''))
    if (!Number.isInteger(number) || number <= 0) fail('pr must be a PR number or URL')
    return { number, url: null }
  }
  if (typeof value !== 'string' || !/^https?:\/\/\S+$/i.test(value) || value.length > 2000) fail('pr must be a PR number or an http(s) URL')
  const m = /\/pull\/(\d+)/.exec(value)
  return { number: m ? Number(m[1]) : null, url: value }
}

/** Check a thread's notice; throws an Error with status 400 naming the field. */
export function validateNotice(body) {
  try {
    if (!isObj(body)) fail('body must be a JSON object')
    if (!KINDS.includes(body.kind)) fail(`kind must be one of ${KINDS.join(', ')}`)
    const title = optString(body.title, 'title', 300)
    if (!title) fail('title is required: what he is needed for, or what happened')
    return {
      kind: body.kind,
      title,
      detail: optString(body.detail, 'detail', 500),
      threadTitle: optString(body.threadTitle, 'threadTitle', 200),
      project: optString(body.project, 'project', 80),
      threadId: idOf(body.threadId, 'threadId'),
      environmentId: idOf(body.environmentId, 'environmentId'),
      pr: prOf(body.pr),
      key: optString(body.key, 'key', 200),
    }
  } catch (e) {
    if (e instanceof Invalid) { const err: Error & { status?: number } = new Error(e.message); err.status = 400; throw err }
    throw e
  }
}

// What the notifier did with a push. No devices, or no push set up at all, still
// lands in the bell, so it counts as said; a failed send is tried on the next call.
export function reached(sent) {
  const delivery = sent?.delivery
  return delivery ? Boolean(delivery.ok) || delivery.reason === 'not-configured' || delivery.reason === 'no-devices' : true
}

export function createThreadNotifier({ file, notify, now = () => Date.now(), log = () => {}, t3Url = () => null, fs = { mkdir, readFile, rename, writeFile, unlink } }: {
  file: string
  notify: (message: any) => any
  now?: () => number
  log?: (...args: any[]) => void
  t3Url?: () => string | null
  fs?: { mkdir: typeof mkdir; readFile: typeof readFile; rename: typeof rename; writeFile: typeof writeFile; unlink: typeof unlink }
}) {
  if (!file) throw new TypeError('createThreadNotifier requires file')
  if (!notify) throw new TypeError('createThreadNotifier requires notify')
  let chain: Promise<unknown> = Promise.resolve()
  const locked = <T>(fn: () => T | Promise<T>): Promise<T> => {
    const result = chain.then(fn)
    chain = result.catch(() => {})
    return result
  }

  async function read(): Promise<{ needs: Record<string, any>; updates: Record<string, any> }> {
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8'))
      return { needs: isObj(raw.needs) ? raw.needs : {}, updates: isObj(raw.updates) ? raw.updates : {} }
    } catch {
      return { needs: {}, updates: {} }
    }
  }

  async function write(state) {
    await fs.mkdir(dirname(file), { recursive: true })
    const tmp = `${file}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(tmp, JSON.stringify(state, null, 2))
      await fs.rename(tmp, file)
    } catch (e) {
      await fs.unlink(tmp).catch(() => {})
      throw e
    }
  }

  const linkOf = (n) => t3ThreadUrl(t3Url(), n.environmentId, n.threadId) || n.pr?.url || '/dev'

  /**
   * Push one notice. Resolves to `{ kind, title, url, notified, reason }`, where
   * reason is `sent`, `duplicate` (needs-you said within the hour), `folded` (an
   * update inside its thread's 15 minutes) or `undelivered`.
   */
  function send(body) {
    let n
    try { n = validateNotice(body) } catch (e) { return Promise.reject(e) }
    return locked(async () => {
      const state = await read()
      const at = now()
      const place = placeOf(n)
      const title = headline(n.kind, place, n.title)
      const url = linkOf(n)
      const thread = hash(n.threadId || `${n.project || ''}|${n.threadTitle || ''}`)
      // The thread's own title goes in the body when the headline named the project.
      const from = n.threadTitle && n.threadTitle !== n.project && !place.startsWith(n.threadTitle) ? n.threadTitle : null
      let text = [n.detail, from].filter(Boolean).join(' — ')
      const result = { kind: n.kind, title, url, notified: false, reason: 'sent' }

      for (const [key, t] of Object.entries(state.needs)) if (at - Date.parse(t) >= NEEDS_YOU_DEDUPE_MS) delete state.needs[key]
      for (const [key, u] of Object.entries(state.updates)) if (at - Date.parse(u.at) >= 24 * 60 * 60_000) delete state.updates[key]

      let category = NEEDS_YOU_CATEGORY
      let needKey = null
      let prior = null
      if (n.kind === 'needs-you') {
        needKey = `${thread}|${hash(n.key || n.title)}`
        if (state.needs[needKey]) return { ...result, reason: 'duplicate' }
      } else {
        category = UPDATE_CATEGORY
        prior = state.updates[thread] || null
        if (prior && at - Date.parse(prior.at) < UPDATE_GAP_MS) {
          prior.folded = [...(prior.folded || []), n.title].slice(-MAX_FOLDED)
          await write(state)
          return { ...result, reason: 'folded' }
        }
        if (prior?.folded?.length) text = [text, `Also: ${prior.folded.join('; ')}`].filter(Boolean).join(' — ')
      }

      let sent = null
      try {
        sent = await notify({ level: n.kind === 'needs-you' ? 'warn' : 'info', title, body: text, category, url })
      } catch (e) {
        log('thread notification failed', e?.message || e)
        return { ...result, reason: 'undelivered' }
      }
      if (!reached(sent)) return { ...result, reason: 'undelivered' }

      const stamp = new Date(at).toISOString()
      if (needKey) state.needs[needKey] = stamp
      else state.updates[thread] = { at: stamp, folded: [] }
      const order = Object.entries(state.updates).sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at))
      state.updates = Object.fromEntries(order.slice(0, MAX_THREADS))
      await write(state)
      return { ...result, notified: true }
    })
  }

  return { send }
}
