import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { normalizeAttachment, validThreadId } from './store.ts'
import { validUploadId } from './uploads.ts'

const record = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v)
const clock = (v: number) => Number.isSafeInteger(v) && v >= 0

// Validate the whole snapshot before replacing anything. A malformed row must
// never read as a discard. Only the bridge supplies signed attachment URLs.
function validateDrafts(raw: any) {
  if (!record(raw)) throw new Error('invalid drafts')
  return Object.fromEntries(Object.entries<any>(raw).map(([key, d]) => {
    const p = d?.place
    if (key in Object.prototype || !(validThreadId(key) || /^new:.{1,512}$/.test(key)) ||
        d?.key !== key || typeof d.text !== 'string' || !Array.isArray(d.attachments) ||
        (!d.text.trim() && !d.attachments.length) || !clock(d.createdAt) || !clock(d.updatedAt) ||
        (d.filesAt !== undefined && !clock(d.filesAt)) || (d.placeAt !== undefined && !clock(d.placeAt)) ||
        !(p?.kind === 'home' || (['project', 'folder', 'task'].includes(p?.kind) && typeof p.id === 'string'))) {
      throw new Error('invalid draft')
    }
    const place = p.kind === 'home' ? { kind: 'home' } : {
      kind: p.kind, id: p.id, ...(p.kind === 'task' && typeof p.projectId === 'string' ? { projectId: p.projectId } : {}),
    }
    const attachments = d.attachments.map((a) => {
      if (!validUploadId(a?.id)) throw new Error('invalid draft attachment')
      return normalizeAttachment(a)
    })
    return [key, { key, text: d.text, attachments, place, createdAt: d.createdAt, updatedAt: d.updatedAt,
      filesAt: d.filesAt ?? d.updatedAt, placeAt: d.placeAt ?? d.createdAt, ...(d.temporary === true && p.kind === 'home' ? { temporary: true } : {}) }]
  }))
}

type Snapshot = { version: string; drafts: ReturnType<typeof validateDrafts> }

export function createChatDrafts(file: string, urlFor: (id: string) => string, threadExists: (id: string) => Promise<boolean>) {
  let current: Snapshot
  let queue = Promise.resolve()
  let loading: Promise<Snapshot> | undefined
  function read(): Promise<Snapshot> {
    if (current) return Promise.resolve(current)
    return loading ??= load().finally(() => { loading = undefined })
  }
  async function load(): Promise<Snapshot> {
    try {
      const raw = JSON.parse(await readFile(file, 'utf8'))
      if (!raw || typeof raw.version !== 'string' || !raw.version) throw new Error('invalid version')
      current = { version: raw.version, drafts: validateDrafts(raw.drafts) }
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error('Could not read saved chat drafts')
      current = { version: 'empty', drafts: {} }
    }
    return current
  }
  function snapshot({ version, drafts }: Snapshot) {
    return { version, drafts: Object.fromEntries(Object.entries(drafts).map(([key, d]) => [
      key, { ...d, attachments: d.attachments.map((a) => ({ ...a, url: urlFor(a.id) })) },
    ])) }
  }
  function change(fn: (previous: Snapshot) => Snapshot | null, internal = false) {
    const run = queue.then(async () => {
      const previous = await read()
      const next = fn(previous)
      if (!next) return internal ? undefined : snapshot(previous)
      const missing: string[] = []
      for (const key of Object.keys(next.drafts)) {
        if (!key.startsWith('new:') && !previous.drafts[key] && !await threadExists(key)) {
          delete next.drafts[key]
          missing.push(key)
        }
      }
      await mkdir(dirname(file), { recursive: true })
      const tmp = file + '.' + randomUUID() + '.tmp'
      await writeFile(tmp, JSON.stringify(next), { mode: 0o600 })
      await rename(tmp, file)
      current = next
      return { version: next.version, saved: true, missing }
    })
    queue = run.then(() => {}, () => {})
    return run
  }
  return {
    async get(since: string | null) {
      await queue
      const s = await read()
      return since === s.version ? { version: s.version } : snapshot(s)
    },
    put(body: any) {
      return change((s) => {
        if (typeof body.version !== 'string') throw Object.assign(new Error('Draft version required'), { status: 400 })
        if (body.version !== s.version) return null
        try { return { version: randomUUID(), drafts: validateDrafts(body.drafts) } }
        catch { throw Object.assign(new Error('Invalid chat drafts'), { status: 400 }) }
      })
    },
    removeThread(id: string) {
      return change((s) => {
        if (!Object.hasOwn(s.drafts, id)) return null
        const { [id]: removed, ...drafts } = s.drafts
        return { version: randomUUID(), drafts }
      }, true)
    },
    async uploads() {
      await queue
      return Object.values((await read()).drafts).flatMap((d) => d.attachments.map((a) => a.id))
    },
  }
}
