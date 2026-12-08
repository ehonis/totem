// The routes for shared habits (habits/shares.ts).
//
// Public, ahead of the sign-in gate, under /share/ only: a friend has no Totem
// account, so their link is their credential. Everything they reach is here:
//
//   GET  /share/<token>                   the page (self-contained, no dashboard code)
//   GET  /share/<token>/state             their habits, their marks and the owner's
//   POST /share/<token>/log               { habitId, date, count } for their own day
//   POST /share/<token>/note              { habitId, date, note } for their own day ('' clears)
//   POST /share/<token>/push              { subscription } to hear when the owner is done
//   POST /share/<token>/push/off          { endpoint }
//   GET  /share/<token>/manifest.webmanifest   so iOS can add it to the Home Screen
//   GET  /share/sw.js, /share/_/<asset>   the page's script, style, worker and icons
//
// The script and the worker are TypeScript in share-page/ (app.ts, sw.ts), served
// as app.js and sw.js with their types stripped, once per process: no build step.
//
// A wrong token is a 404 with nothing in it; after many in a minute they turn into
// 429s (valid links keep working: guessing 80 bits is not the threat, noise is).
// Behind Cloudflare Access, /share/ needs its own Bypass application, or the friend
// meets the owner's sign-in page (docs/shared-habits.md).
//
// The owner's side is under the normal gate: /api/habits/shares (GET, POST to share,
// DELETE to unshare), /api/habits/shares/person (POST { personId, action: rotate | remove }).

import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTypes } from '../runner/build.ts'
import { TOKEN_RE, SHARE_EDIT_DAYS, NOTE_MAX, sharePayload, ownerSharesPayload, visibleHabits, shareAddDays, validSubscription } from './shares.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE_DIR = join(HERE, 'share-page')
const MAX_BODY = 16 * 1024

const ASSETS: Record<string, { file: string, type: string, strip?: boolean }> = {
  'app.js': { file: 'app.ts', type: 'text/javascript; charset=utf-8', strip: true },
  'app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
}

// share-page/<name>.ts as the browser gets it: the same classic script with its
// types blanked out. Kept for the life of the process, as the page template is.
const stripped = new Map<string, Promise<Buffer>>()
export function pageScript(name: string): Promise<Buffer> {
  let body = stripped.get(name)
  if (!body) {
    body = readFile(join(PAGE_DIR, name), 'utf8').then((text) => Buffer.from(stripTypes(text)))
    body.catch(() => stripped.delete(name))
    stripped.set(name, body)
  }
  return body
}
const ICONS = ['icon-180.png', 'icon-192.png', 'icon-512.png', 'maskable-192.png', 'maskable-512.png']

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

const PRIVATE_HEADERS = {
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
}

function json(res, status, body) {
  res.writeHead(status, { ...PRIVATE_HEADERS, 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

async function readJson(req) {
  // A JSON content type makes a cross-site form post impossible without a preflight,
  // which these routes never answer.
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
    const e: any = new Error('send JSON'); e.status = 415; throw e
  }
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > MAX_BODY) { const e: any = new Error('request too large'); e.status = 413; throw e }
    chunks.push(chunk)
  }
  try { return bytes ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {} } catch {
    const e: any = new Error('request body must be valid JSON'); e.status = 400; throw e
  }
}

// When `day` is, in words, from the page's today.
export function dayWords(day, today, when = 'any') {
  if (day === today) return when === 'night' ? 'tonight' : 'today'
  if (day === shareAddDays(today, -1)) return when === 'night' ? 'last night' : 'yesterday'
  const [y, m, d] = day.split('-').map(Number)
  return `on ${new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })}`
}

// One notification per friend, habit and day, collapsed by this tag: short, since APNs
// collapse ids stop at 64 bytes and Web Push topics at 32 characters.
const shareTag = (personId, habitId, day) => `hs-${createHash('sha256').update(`${personId}:${habitId}:${day}`).digest('hex').slice(0, 24)}`

// Whether `count` on `day` finishes the habit for its period: the target for a
// daily habit; any mark for a weekly or monthly one (each mark is one of the times).
const finishes = (habit, before, after) => (habit.cadence === 'daily' ? before < habit.target && after >= habit.target : after > before)

export function createHabitShareRoutes({
  shares,
  readHabits,
  today,
  ownerName = () => 'Your friend',
  baseUrl = () => '',
  vapid = null,
  sendPush,
  pushPayload,
  notifyOwner,
  log = () => {},
  now = () => Date.now(),
}: {
  shares: any;
  readHabits: any;
  today: any;
  ownerName?: () => string;
  baseUrl?: () => string;
  vapid?: any;
  sendPush: any;
  pushPayload: any;
  notifyOwner: any;
  log?: (...args: any[]) => void;
  now?: () => number;
}) {
  // Wrong tokens across everyone in the last minute (behind a tunnel every caller
  // shares one socket address, so this cannot be per client).
  let misses = []
  const missed = () => {
    const t = now()
    misses = misses.filter((at) => t - at < 60_000)
    if (misses.length > 60) return true
    misses.push(t)
    return false
  }
  // A push goes only where the subscription says, and never follows a redirect
  // (a push service answers directly; a redirect could only point somewhere else).
  const pushFetch = (url, init) => fetch(url, { ...init, redirect: 'manual' })

  let pageTemplate = null
  async function page() {
    pageTemplate ||= await readFile(join(PAGE_DIR, 'index.html'), 'utf8')
    return pageTemplate
  }

  async function iconFile(name) {
    for (const dir of [join(HERE, '..', 'web', 'dist', 'icons'), join(HERE, '..', 'web', 'public', 'icons')]) {
      const p = join(dir, name)
      if (existsSync(p)) return readFile(p)
    }
    return null
  }

  async function stateFor(person) {
    const [habitsState, shareState] = await Promise.all([readHabits(), shares.read()])
    // Re-read: the person may have been removed or rotated between the lookup and now.
    const current = shareState.people.find((p) => p.id === person.id && p.token === person.token)
    if (!current) return null
    return sharePayload({ person: current, habitsState, shareState, today: today(), ownerName: ownerName() })
  }

  // ---- pushes to friends when the owner finishes a shared habit -------------

  async function pushToPerson(person, { title, body, tag }) {
    if (!vapid || !sendPush) return 0
    const state = await shares.read()
    // Checked again at send time: a file written before the host list existed.
    const subs = (state.subscriptions[person.id] || []).filter(validSubscription)
    let sent = 0
    for (const sub of subs) {
      try {
        const result = await sendPush({
          subscription: sub,
          payload: pushPayload({ title, body, url: `/share/${person.token}`, category: 'habit.shared' }),
          vapid,
          topic: tag,
          ttlSeconds: 12 * 60 * 60,
          fetchImpl: pushFetch,
        })
        await shares.recordDelivery({ personId: person.id, id: sub.id, gone: result.gone })
        if (result.ok) sent++
        else if (!result.gone) log(`shared habit push to ${person.name} failed: ${result.status} ${result.error || ''}`)
      } catch (e) {
        log(`shared habit push to ${person.name} failed: ${e?.message || e}`)
      }
    }
    return sent
  }

  // Called after the owner's habit log is written. `changes` lists every habit-day
  // whose count went up: [{ habit, day, before, after }].
  async function ownerLogged(changes) {
    if (!changes?.length) return
    const state = await shares.read()
    const t = today()
    // A day the friend can no longer mark is history, not news (an app re-syncing a
    // month, the owner filling in an old day): no push for it.
    const from = shareAddDays(t, -(SHARE_EDIT_DAYS - 1))
    for (const { habit, day, before, after } of changes) {
      if (day < from || !finishes(habit, before, after)) continue
      for (const person of state.people) {
        if (!person.habitIds.includes(habit.id)) continue
        if (!(state.subscriptions[person.id] || []).length) continue
        // Once per habit-day, however often the owner ticks and unticks it.
        if (!(await shares.claimSent(`owner:${person.id}:${habit.id}:${day}`))) continue
        await pushToPerson(person, {
          title: `${ownerName()} did ${habit.name}`,
          body: `Done ${dayWords(day, t, habit.when)}. Tap to mark yours.`,
          tag: shareTag(person.id, habit.id, day),
        })
      }
    }
  }

  // ---- the public routes ---------------------------------------------------

  async function handlePublic(req, res) {
    const path = req.url.split('?')[0]
    if (path !== '/share' && !path.startsWith('/share/')) return false
    const method = req.method === 'HEAD' ? 'GET' : req.method

    if (method === 'GET' && path === '/share/sw.js') {
      const body = await pageScript('sw.ts')
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' })
      res.end(req.method === 'HEAD' ? undefined : body)
      return true
    }
    const asset = path.match(/^\/share\/_\/([a-z0-9.-]+)$/)
    if (asset && method === 'GET') {
      const name = asset[1]
      let body = null
      let type = null
      if (Object.hasOwn(ASSETS, name)) { const a = ASSETS[name]; body = a.strip ? await pageScript(a.file) : await readFile(join(PAGE_DIR, a.file)); type = a.type }
      else if (ICONS.includes(name)) { body = await iconFile(name); type = 'image/png' }
      if (!body) { json(res, 404, { error: 'not found' }); return true }
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' })
      res.end(req.method === 'HEAD' ? undefined : body)
      return true
    }

    const m = path.match(/^\/share\/([a-z0-9-]{16,40})(\/[a-z/.]*)?$/)
    const token = m?.[1]
    const sub = m?.[2] || ''
    const person = token && TOKEN_RE.test(token) ? await shares.byToken(token) : null
    if (!person) {
      if (missed()) { json(res, 429, { error: 'too many requests' }); return true }
      if (method === 'GET' && !sub) {
        res.writeHead(404, { ...PRIVATE_HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP })
        res.end(goneHtml())
      } else json(res, 404, { error: 'not found' })
      return true
    }

    try {
      if (method === 'GET' && sub === '') {
        const habitsState = await readHabits()
        const names = visibleHabits(person, habitsState.habits).map((h) => h.name)
        const title = names.length === 1 ? `${names[0]} with ${ownerName()}` : `${ownerName()} & ${person.name}`
        const html = (await page())
          .replaceAll('{{TOKEN}}', person.token)
          .replaceAll('{{TITLE}}', escapeHtml(title))
        res.writeHead(200, { ...PRIVATE_HEADERS, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP })
        res.end(req.method === 'HEAD' ? undefined : html)
        void shares.touch(person.id).catch(() => {})
        return true
      }
      if (method === 'GET' && sub === '/manifest.webmanifest') {
        res.writeHead(200, { ...PRIVATE_HEADERS, 'content-type': 'application/manifest+json; charset=utf-8' })
        res.end(JSON.stringify({
          name: `Habits with ${ownerName()}`,
          short_name: 'Habits',
          id: `/share/${person.token}`,
          start_url: `/share/${person.token}`,
          scope: `/share/${person.token}`,
          display: 'standalone',
          background_color: '#0b0c0e',
          theme_color: '#0b0c0e',
          icons: [
            { src: '/share/_/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/share/_/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/share/_/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        }))
        return true
      }
      if (method === 'GET' && sub === '/state') {
        const body = await stateFor(person)
        if (!body) { json(res, 404, { error: 'not found' }); return true }
        json(res, 200, { ...body, vapidPublicKey: vapid?.publicKey || null })
        return true
      }
      if (method === 'POST' && sub === '/log') {
        const { habitId, date, count } = await readJson(req)
        const habitsState = await readHabits()
        const habit = visibleHabits(person, habitsState.habits).find((h) => h.id === habitId)
        if (!habit) { json(res, 403, { error: 'that habit is not shared with you' }); return true }
        const t = today()
        const day = String(date || t)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { json(res, 400, { error: 'date must be YYYY-MM-DD' }); return true }
        if (day > t) { json(res, 400, { error: 'that day has not happened yet' }); return true }
        if (day < shareAddDays(t, -(SHARE_EDIT_DAYS - 1))) { json(res, 400, { error: `only the last ${SHARE_EDIT_DAYS} days can be changed` }); return true }
        const n = Number(count)
        if (!Number.isInteger(n) || n < 0 || n > habit.target) { json(res, 400, { error: `count must be 0 to ${habit.target}` }); return true }
        const { before, after } = await shares.setEntry({ personId: person.id, habitId: habit.id, date: day, count: n })
        if (finishes(habit, before, after) && (await shares.claimSent(`friend:${person.id}:${habit.id}:${day}`))) {
          const mine = habitsState.entries[day]?.[habit.id]?.count || 0
          const yours = habit.cadence === 'daily' && mine >= habit.target ? 'You did it too.' : habit.cadence === 'daily' ? 'Your turn.' : ''
          void Promise.resolve(notifyOwner({
            title: `${person.name} did ${habit.name}`,
            body: `Done ${dayWords(day, t, habit.when)}. ${yours}`.trim(),
            dedupeKey: `habit-share:${person.id}:${habit.id}:${day}`,
            // A short stand-in for the key: APNs collapse ids stop at 64 bytes.
            tag: shareTag(person.id, habit.id, day),
          })).catch((e) => log(`shared habit owner notice failed: ${e?.message || e}`))
        }
        const body = await stateFor(person)
        json(res, 200, { ...body, vapidPublicKey: vapid?.publicKey || null })
        return true
      }
      if (method === 'POST' && sub === '/note') {
        const { habitId, date, note } = await readJson(req)
        const habitsState = await readHabits()
        const habit = visibleHabits(person, habitsState.habits).find((h) => h.id === habitId)
        if (!habit) { json(res, 403, { error: 'that habit is not shared with you' }); return true }
        const t = today()
        const day = String(date || t)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { json(res, 400, { error: 'date must be YYYY-MM-DD' }); return true }
        if (day > t) { json(res, 400, { error: 'that day has not happened yet' }); return true }
        if (day < shareAddDays(t, -(SHARE_EDIT_DAYS - 1))) { json(res, 400, { error: `only the last ${SHARE_EDIT_DAYS} days can be changed` }); return true }
        if (typeof note !== 'string') { json(res, 400, { error: 'note must be text' }); return true }
        if (note.length > NOTE_MAX * 2) { json(res, 400, { error: `a note is at most ${NOTE_MAX} characters` }); return true }
        await shares.setNote({ personId: person.id, habitId: habit.id, date: day, note })
        const body = await stateFor(person)
        json(res, 200, { ...body, vapidPublicKey: vapid?.publicKey || null })
        return true
      }
      if (method === 'POST' && sub === '/push') {
        if (!vapid) { json(res, 409, { error: 'notifications are not set up on this server' }); return true }
        const { subscription } = await readJson(req)
        json(res, 200, await shares.subscribe({ personId: person.id, subscription }))
        return true
      }
      if (method === 'POST' && sub === '/push/off') {
        const { endpoint } = await readJson(req)
        json(res, 200, await shares.unsubscribe({ personId: person.id, endpoint: String(endpoint || '') }))
        return true
      }
      json(res, 404, { error: 'not found' })
      return true
    } catch (e) {
      if (e?.status && e.status < 500) { json(res, e.status, { error: e.message }); return true }
      log('shared habit route failed', path.replace(token, '<token>'), e?.message || e)
      if (!res.headersSent) json(res, 500, { error: 'something went wrong' })
      return true
    }
  }

  // ---- the owner's routes (behind the gate) ---------------------------------

  async function ownerPayload() {
    return ownerSharesPayload({ shareState: await shares.read(), today: today(), baseUrl: baseUrl() })
  }

  async function handleOwner(req, res, path, { readJsonBody, send }) {
    if (path !== '/api/habits/shares' && path !== '/api/habits/shares/person') return false
    try {
      if (req.method === 'GET' && path === '/api/habits/shares') { send(res, 200, await ownerPayload()); return true }
      if (req.method === 'POST' && path === '/api/habits/shares') {
        const { habitId, name } = await readJsonBody(req)
        const { habits } = await readHabits()
        const habit = habits.find((h) => h.id === habitId)
        if (!habit) { send(res, 400, { error: 'unknown habit' }); return true }
        if (habits.some((h) => h.parentId === habit.id && !h.archived)) { send(res, 400, { error: `"${habit.name}" is a group: share one of its sub-habits` }); return true }
        await shares.share({ habitId, name })
        send(res, 200, await ownerPayload())
        return true
      }
      if (req.method === 'DELETE' && path === '/api/habits/shares') {
        const { habitId, personId } = await readJsonBody(req)
        await shares.unshare({ habitId: String(habitId || ''), personId: String(personId || '') })
        send(res, 200, await ownerPayload())
        return true
      }
      if (req.method === 'POST' && path === '/api/habits/shares/person') {
        const { personId, action } = await readJsonBody(req)
        if (action === 'rotate') await shares.rotate(String(personId || ''))
        else if (action === 'remove') await shares.removePerson(String(personId || ''))
        else { send(res, 400, { error: 'action must be rotate or remove' }); return true }
        send(res, 200, await ownerPayload())
        return true
      }
      send(res, 405, { error: 'method not allowed' })
      return true
    } catch (e) {
      send(res, e?.status && e.status < 500 ? e.status : 500, { error: e?.status && e.status < 500 ? e.message : 'internal error' })
      if (!(e?.status < 500)) log('shared habits owner route failed', e?.message || e)
      return true
    }
  }

  return { handlePublic, handleOwner, ownerLogged, ownerPayload }
}

function goneHtml() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Link not found</title><link rel="stylesheet" href="/share/_/app.css"></head><body><main class="gone"><h1>This link doesn't work</h1><p>It may have been replaced with a new one. Ask for the latest link.</p></main></body></html>`
}
