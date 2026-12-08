// The owner's other computers that may run Totem's AI (docs/agent-hosts.md).
//
// A computer is paired once with a short code shown in Settings and typed into
// the runner (or handed to it by the desktop app). The claim swaps the code for
// a long random token the runner keeps; only its SHA-256 is stored here. The
// token is 256 random bits, so a fast hash is enough (no password to stretch).
//
// data/agent-hosts.json (0600): { hosts: [{ id, name, platform, createdAt,
// tokenHash, lastSeenAt, seen }] }. `seen` is the last hello the runner sent,
// cut down to what the dashboard shows. Pairing codes live in memory only: a
// restart forgets them, which is the safe direction.

import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile, chmod } from 'node:fs/promises'
import { dirname } from 'node:path'

export const HOST_ID = /^[a-z0-9][a-z0-9-]{0,63}$/
export const ACCESS_ORDER = Object.freeze(['supervised', 'edits', 'auto', 'full'])
export const HOST_DRIVERS = Object.freeze(['claude', 'codex'])

// No 0/O, 1/I/L: the code is read off one screen and typed on another.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const PAIR_CODE_TTL_MS = 10 * 60_000
const MAX_OPEN_CODES = 5
const MAX_HOSTS = 20
// Wrong codes, per caller, before claims are refused for a while.
const CLAIM_FAILS = 8
const CLAIM_WINDOW_MS = 10 * 60_000

const sha256 = (s) => createHash('sha256').update(String(s)).digest()
const hashHex = (s) => sha256(s).toString('hex')

export function normalizeCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
}

export function formatCode(code) {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code
}

export function cleanName(raw, fallback = 'Computer') {
  // Printable, one line, no bidi or zero-width tricks in a name shown on every chat.
  const s = String(raw ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 40)
  return s || fallback
}

function slug(name) {
  return cleanName(name, 'computer').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'computer'
}

const PLATFORMS = new Set(['darwin', 'linux', 'win32'])

/** What a runner's hello may put in front of the owner, and nothing else. */
export function cleanHello(h: any = {}) {
  const str = (v, n) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, n) : '')
  const clis = {}
  for (const d of HOST_DRIVERS) {
    const c = h.clis?.[d]
    if (!c || typeof c !== 'object') { clis[d] = { state: 'missing', detail: '', version: '' }; continue }
    const state = ['ready', 'logged-out', 'missing', 'error', 'unknown'].includes(c.state) ? c.state : 'unknown'
    clis[d] = { state, detail: str(c.detail, 160), version: str(c.version, 60) }
  }
  return {
    protocol: Number.isInteger(h.protocol) ? h.protocol : 0,
    runnerVersion: str(h.runnerVersion, 20),
    platform: PLATFORMS.has(h.platform) ? h.platform : 'unknown',
    arch: str(h.arch, 20),
    hostname: str(h.hostname, 80),
    node: str(h.node, 20),
    maxAccess: ACCESS_ORDER.includes(h.maxAccess) ? h.maxAccess : 'supervised',
    clis,
  }
}

/**
 * The paths and ports a run needs from a hello. Kept off disk and out of the
 * dashboard: they say where things are on the other computer, nothing more.
 */
export function helloPaths(h: any = {}) {
  const abs = (v) => (typeof v === 'string' && v.length < 1000 && (v.startsWith('/') || /^[A-Za-z]:[\\/]/.test(v)) && !v.includes('\0') ? v : '')
  const port = (v) => (Number.isInteger(v) && v > 0 && v < 65536 ? v : 0)
  return {
    workdir: abs(h.workdir), dataDir: abs(h.dataDir), outputsRoot: abs(h.outputsRoot), uploadsRoot: abs(h.uploadsRoot), configDir: abs(h.configDir), codexHome: abs(h.codexHome),
    node: abs(h.node_path), script: abs(h.script), pipePort: port(h.pipePort), httpPort: port(h.httpPort),
  }
}

export type HostStore = ReturnType<typeof createHostStore>

export function createHostStore({ file, now = () => Date.now(), log = () => {} }: { file?: string; now?: () => number; log?: (...args: any[]) => void } = {}) {
  let cache = null
  let writing = Promise.resolve()
  const codes = new Map() // normalized code -> { expiresAt }
  const fails = new Map() // caller -> { n, since }

  async function load() {
    if (cache) return cache
    try {
      const raw = JSON.parse(await readFile(file, 'utf8'))
      cache = { hosts: Array.isArray(raw?.hosts) ? raw.hosts.filter((h) => HOST_ID.test(h?.id || '') && /^[a-f0-9]{64}$/.test(h?.tokenHash || '')) : [] }
    } catch (e) {
      // Unreadable is not empty: treating it so would save over it and turn every
      // runner away for good (4401). Refuse until it reads again.
      if (e?.code !== 'ENOENT') {
        log('hosts: could not read the store', e?.message || e)
        throw Object.assign(new Error('The computers file could not be read.'), { code: 'HOSTS_UNREADABLE' })
      }
      cache = { hosts: [] }
    }
    return cache
  }

  function save() {
    const body = `${JSON.stringify(cache, null, 2)}\n`
    writing = writing.then(async () => {
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      await writeFile(tmp, body, { mode: 0o600 })
      await rename(tmp, file)
      await chmod(file, 0o600).catch(() => {})
    }).catch((e) => log('hosts: could not save', e?.message || e))
    return writing
  }

  const view = (h) => ({ id: h.id, name: h.name, platform: h.platform, createdAt: h.createdAt, lastSeenAt: h.lastSeenAt || 0, seen: h.seen || null })

  function sweepCodes() {
    const t = now()
    for (const [c, v] of codes) if (v.expiresAt <= t) codes.delete(c)
  }

  return {
    async list() { return (await load()).hosts.map(view) },
    async get(id) {
      if (!HOST_ID.test(id || '')) return null
      const h = (await load()).hosts.find((x) => x.id === id)
      return h ? view(h) : null
    },

    /** The host this token belongs to, or null. Constant time over the hash. */
    async verify(id, token) {
      if (!HOST_ID.test(id || '') || typeof token !== 'string' || token.length < 20 || token.length > 200) return null
      const h = (await load()).hosts.find((x) => x.id === id)
      if (!h) return null
      const want = Buffer.from(h.tokenHash, 'hex')
      return timingSafeEqual(want, sha256(token)) ? view(h) : null
    },

    async createPairing() {
      sweepCodes()
      if ((await load()).hosts.length >= MAX_HOSTS) throw Object.assign(new Error(`At most ${MAX_HOSTS} computers can be paired.`), { status: 409, code: 'HOSTS_FULL' })
      // The oldest open code makes way for a new one.
      while (codes.size >= MAX_OPEN_CODES) codes.delete(codes.keys().next().value)
      let code = ''
      for (let i = 0; i < 8; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
      const expiresAt = now() + PAIR_CODE_TTL_MS
      codes.set(code, { expiresAt })
      return { code: formatCode(code), expiresAt }
    },

    /** Swap a pairing code for a host and its token. `caller` keys the wrong-code limit. */
    // From an unauthenticated request body: `code` and `name` go through String() in
    // normalizeCode/cleanName, and `platform` is typed string only for PLATFORMS.has,
    // which is its check (anything not in the set is stored as 'unknown').
    async claim({ code, name, platform, caller = 'unknown' }: { code: unknown; name?: unknown; platform?: string; caller?: string }) {
      sweepCodes()
      const f = fails.get(caller)
      if (f && now() - f.since < CLAIM_WINDOW_MS && f.n >= CLAIM_FAILS) {
        throw Object.assign(new Error('Too many wrong codes. Wait ten minutes and get a new code.'), { status: 429, code: 'PAIR_RATE_LIMITED' })
      }
      const key = normalizeCode(code)
      const open = codes.get(key)
      if (!open || open.expiresAt <= now()) {
        const prev = f && now() - f.since < CLAIM_WINDOW_MS ? f : { n: 0, since: now() }
        fails.set(caller, { n: prev.n + 1, since: prev.since })
        throw Object.assign(new Error('That code is wrong or has expired. Get a new one in Totem.'), { status: 403, code: 'PAIR_CODE_WRONG' })
      }
      codes.delete(key) // single use, even if what follows fails
      const db = await load()
      if (db.hosts.length >= MAX_HOSTS) throw Object.assign(new Error(`At most ${MAX_HOSTS} computers can be paired.`), { status: 409, code: 'HOSTS_FULL' })
      const display = cleanName(name)
      let id = slug(display)
      while (db.hosts.some((h) => h.id === id)) id = `${slug(display).slice(0, 34)}-${randomBytes(2).toString('hex')}`
      const token = randomBytes(32).toString('base64url')
      const host = { id, name: display, platform: PLATFORMS.has(platform) ? platform : 'unknown', createdAt: now(), tokenHash: hashHex(token), lastSeenAt: 0, seen: null }
      db.hosts.push(host)
      await save()
      return { hostId: id, token, name: display }
    },

    async rename(id, name) {
      const h = (await load()).hosts.find((x) => x.id === id)
      if (!h) return null
      h.name = cleanName(name, h.name)
      await save()
      return view(h)
    },

    async remove(id) {
      const db = await load()
      const before = db.hosts.length
      db.hosts = db.hosts.filter((h) => h.id !== id)
      if (db.hosts.length === before) return false
      await save()
      return true
    },

    /** A runner connected and said hello: keep what the dashboard shows. */
    async seen(id, hello) {
      const h = (await load()).hosts.find((x) => x.id === id)
      if (!h) return
      const t = now()
      const next = cleanHello(hello)
      const changed = JSON.stringify(next) !== JSON.stringify(h.seen)
      h.seen = next
      if (next.platform !== 'unknown') h.platform = next.platform
      // Written when what it says changes, else at most every five minutes.
      if (changed || t - (h.lastSeenAt || 0) > 5 * 60_000) { h.lastSeenAt = t; await save() } else h.lastSeenAt = t
    },

    async touch(id) {
      const h = (await load()).hosts.find((x) => x.id === id)
      if (!h) return
      const t = now()
      const due = t - (h.lastSeenAt || 0) > 5 * 60_000
      h.lastSeenAt = t
      if (due) await save()
    },

    /** Wait for pending writes (tests, shutdown). */
    flush() { return writing },
  }
}
