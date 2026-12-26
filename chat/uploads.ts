// chat/uploads.ts — files attached to chat messages.
//
// Every agent CLI is handed attachments as files on this disk: Codex and Claude
// also get images natively (`-i`, a base64 image block), but all of them get the
// absolute path, because "the file is at /…/receipt.pdf" is the one interface
// cursor, codex, claude and opencode all understand, and it lets the agent open a
// PDF or a spreadsheet with its own tools rather than us guessing how to inline it.
//
// Layout: <dir>/<id>/meta.json + <dir>/<id>/<safe name>. The name keeps its
// extension because codex decides an image's type from it.
//
// Image <img> tags cannot send an Authorization header, so reads are authorised by
// an HMAC of the upload id (`?sig=`), minted with the bridge secret. A signature
// names one file and nothing else; it is not a session.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { inlineDocument, mimeFor } from './files.ts'
import { VISUAL_CSP } from './visuals.ts'

const IMAGE_MIME = /^image\/(png|jpe?g|gif|webp|heic|heif|avif|bmp)$/i
const TEXT_MIME = /^(text\/|application\/(json|xml|x-yaml|yaml|csv|javascript|x-sh|toml))/i
const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|log|ini|toml|js|ts|tsx|jsx|py|sh|sql|css|rtf)$/i
const MIME_BY_EXT = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.heic': 'image/heic', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown',
  '.csv': 'text/csv', '.json': 'application/json',
}

/**
 * How GET /api/chat/uploads/<id> answers: inline or as a download, and under
 * which policy. Everything inline except a PDF is sandboxed, so a file that can
 * carry script (an SVG, a chart page) never runs with Totem's origin when it is
 * opened on its own; an <img> tag is unaffected. A chart the agent rendered
 * (chat/visuals.ts, saved with `visual`) is the one HTML served as a page, and
 * always under VISUAL_CSP. Other HTML stays a download.
 */
export function servedHeaders(meta, { download = false } = {}) {
  const visual = meta.visual === true && meta.mime === 'text/html'
  const mime = meta.mime === 'application/octet-stream' ? mimeFor(meta.name) : meta.mime
  const pdf = mime === 'application/pdf'
  const inline = !download && (visual || pdf || inlineDocument(mime) || /^(image\/|text\/plain)/.test(mime))
  return {
    'content-type': visual ? 'text/html; charset=utf-8' : mime,
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${String(meta.name).replace(/"/g, '')}"`,
    'x-content-type-options': 'nosniff',
    ...(visual ? { 'content-security-policy': VISUAL_CSP, 'referrer-policy': 'no-referrer' } : inline && !pdf ? { 'content-security-policy': 'sandbox' } : {}),
  }
}

export const validUploadId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(id)

const TEXT_UPLOAD = /\/api\/chat\/uploads\/([A-Za-z0-9_-]{8,64})(?![A-Za-z0-9_-])/g
/**
 * Upload ids a message's text points at: a picture the reply shows by its URL
 * (browser/shots.ts writes one for every ![…](/path) it embeds). The sweep keeps
 * them like the ones a part names, or a shown picture would break after a day.
 */
export const textUploadIds = (text) => (typeof text === 'string' ? [...text.matchAll(TEXT_UPLOAD)].map((m) => m[1]) : [])

export function safeFileName(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '').trim()
  return (base || 'file').slice(0, 120)
}

export function attachmentKind(mime, name) {
  if (IMAGE_MIME.test(mime)) return 'image'
  if (TEXT_MIME.test(mime) || TEXT_EXT.test(name)) return 'text'
  return 'file'
}

type SweepOptions = { referenced: { has(id: string): boolean }; olderThanMs?: number; now?: number }

export function createUploadStore({ dir, secret, maxBytes = 25 * 1024 * 1024, log = () => {} }: { dir?: string; secret?: string; maxBytes?: number; log?: (...args: any[]) => void } = {}) {
  if (!dir) throw new TypeError('createUploadStore requires dir')
  const sign = (id) => createHmac('sha256', String(secret || 'totem')).update(`chat-upload:${id}`).digest('base64url').slice(0, 32)

  function verify(id, sig) {
    if (!validUploadId(id) || typeof sig !== 'string') return false
    const a = Buffer.from(sign(id)), b = Buffer.from(sig)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  const urlFor = (id) => `/api/chat/uploads/${id}?sig=${sign(id)}`

  function publicMeta(meta) {
    const out: Record<string, any> = { id: meta.id, name: meta.name, mime: meta.mime, size: meta.size, kind: meta.kind, url: urlFor(meta.id) }
    if (meta.preview) out.preview = meta.preview
    return out
  }

  async function save({ buffer, name, mime, kind: forcedKind, visual = false }: { buffer: Buffer; name?: string; mime?: string; kind?: string; visual?: boolean }) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw Object.assign(new Error('empty upload'), { status: 400 })
    if (buffer.length > maxBytes) throw Object.assign(new Error(`file is larger than ${Math.round(maxBytes / 1e6)} MB`), { status: 413 })
    const id = randomUUID().replace(/-/g, '')
    let fileName = safeFileName(name)
    const ext = extname(fileName).toLowerCase()
    let type = String(mime || '').split(';')[0].trim().toLowerCase()
    if (!type || type === 'application/octet-stream') type = MIME_BY_EXT[ext] || mimeFor(fileName)
    // A pasted image arrives as "image.png" or with no name at all; give it the
    // extension its type implies so codex can read it.
    if (!ext) {
      const implied = Object.entries(MIME_BY_EXT).find(([, m]) => m === type)?.[0]
      if (implied) fileName += implied
    }
    const kind = forcedKind === 'text' ? 'text' : attachmentKind(type, fileName)
    const meta: Record<string, any> = { id, name: fileName, file: fileName, mime: type, size: buffer.length, kind, createdAt: Date.now() }
    // A chart the agent rendered inline (chat/visuals.ts): the only HTML the
    // uploads route serves as a page, and only under its sandboxing policy.
    if (visual && type === 'text/html') meta.visual = true
    if (kind === 'text') meta.preview = buffer.toString('utf8', 0, 2000).replace(/\s+/g, ' ').trim().slice(0, 240)
    const folder = join(dir, id)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, fileName), buffer)
    await writeFile(join(folder, 'meta.json'), JSON.stringify(meta))
    return publicMeta(meta)
  }

  async function meta(id) {
    if (!validUploadId(id)) return null
    try {
      const m = JSON.parse(await readFile(join(dir, id, 'meta.json'), 'utf8'))
      return { ...m, path: join(dir, id, m.file) }
    } catch { return null }
  }

  async function read(id) {
    const m = await meta(id)
    if (!m) return null
    return { meta: m, buffer: await readFile(m.path) }
  }

  async function remove(id) {
    if (!validUploadId(id)) return
    await rm(join(dir, id), { recursive: true, force: true }).catch(() => {})
  }

  // Files nobody sent: attached in the composer, then the draft was abandoned.
  // `referenced` is required: called without it, `referenced.has` throws (the `{}` default does not cover it).
  async function sweepOrphans({ referenced, olderThanMs = 24 * 60 * 60_000, now = Date.now() }: SweepOptions = {} as SweepOptions) {
    let ids = []
    try { ids = await readdir(dir) } catch { return 0 }
    let removed = 0
    for (const id of ids) {
      if (!validUploadId(id) || referenced.has(id)) continue
      try {
        const s = await stat(join(dir, id))
        if (now - s.mtimeMs < olderThanMs) continue
        await remove(id)
        removed++
      } catch {}
    }
    if (removed) log(`chat: swept ${removed} unsent attachment${removed === 1 ? '' : 's'}`)
    return removed
  }

  return { save, meta, read, remove, verify, sign, urlFor, publicMeta, sweepOrphans, maxBytes }
}

/** A file holding one JSON object: {} when there is none, an error naming it when it cannot be read. */
export async function readJsonMap(file: string): Promise<Record<string, any>> {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('it does not hold a JSON object')
    return raw
  } catch (e) {
    if (e?.code === 'ENOENT') return {}
    throw new Error(`${file} could not be read and was left as it is: ${e?.message || e}`)
  }
}

/** How long a draft's hold keeps an unsent upload after the last time a client renewed it. */
export const UPLOAD_HOLD_MS = 30 * 24 * 60 * 60_000

/**
 * Uploads a saved draft still holds (web/src/chat/drafts.ts), so the orphan
 * sweep leaves them. Drafts live in each browser, so a client renews the ids its
 * drafts hold whenever they change and when it starts; a hold lapses 30 days
 * after its last renewal, and ids another client did not name are left alone.
 *
 * Layout: one JSON file, { "<upload id>": <last held, ms> }, written atomically.
 */
export function createUploadHolds({ file, now = () => Date.now(), keepMs = UPLOAD_HOLD_MS }: { file?: string; now?: () => number; keepMs?: number } = {}) {
  if (!file) throw new TypeError('createUploadHolds requires file')
  let queue = Promise.resolve()

  async function read() {
    // Only a missing file is no holds: the sweep deletes what no hold names.
    const raw = await readJsonMap(file)
    const out = {}
    const since = now() - keepMs
    for (const [id, at] of Object.entries<any>(raw)) {
      if (!validUploadId(id)) continue
      if (!Number.isFinite(at)) throw new Error(`${file} was left as it is: the time it gives for ${id} is not a number`)
      if (at >= since) out[id] = at
    }
    return out
  }

  function change(fn) {
    const run = queue.then(async () => {
      const map = await read()
      fn(map)
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      await writeFile(tmp, JSON.stringify(map) + '\n')
      await rename(tmp, file)
    })
    queue = run.catch(() => {})
    return run
  }

  return {
    /** The ids held now. */
    async ids() { return new Set(Object.keys(await read())) },
    /** Renew these ids' holds from now. */
    hold(ids) {
      const at = now()
      return change((map) => { for (const id of ids) if (validUploadId(id)) map[id] = at })
    },
    /** Let these go: their draft removed the file, or their chat was deleted. */
    release(ids) { return change((map) => { for (const id of ids) delete map[id] }) },
  }
}
