// The X reader: a handful of profiles the owner picks, read through Totem's own
// browser, read-only and slowly, for the Feed (docs/feed.md → Sources → X).
//
// X has no free API, so the reader loads the profile pages a signed-in browser
// sees. The sign-in is the owner's own: he signs in to X in a chat's browser panel
// (preview_open + preview_handoff), and `signIn` copies that chat's X cookies here,
// nothing else. They are kept in one 0600 file (data/x-tokens.json by default,
// under the `data/*-tokens.json` rules that keep Claude's file tools off it and the
// change flow's secret scan on it).
//
// Every read is one page in a fresh context through `readPage` (browser/read-page.ts,
// handed in by the bridge), whose Chromium reaches only X's hosts, with GET and HEAD,
// through the read-only proxy (browser/read-proxy.ts, browser/read-only.ts). Nothing a page's own script tries (a like, a
// view count, a "seen" ping, a post) is ever sent. This module never clicks, types
// or submits. It keeps the page's own GraphQL answers (readPage's `capture`) and
// reads posts from them; the markup is read only when none arrived.
//
// Slowly: at most `maxPagesPerHour` page loads an hour (default 12), one at a time,
// each after a random pause. The Feed reads a few profiles two or three times a day.

import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { X_DATA_RESPONSE, X_HOSTS, normalizeHandle, profileUrl, signedOutPath } from './urls.ts'
import { extractXPage, postsFromPage, postsFromResponses } from './parse.ts'
import type { XPost } from './parse.ts'
import { readRefusal } from '../browser/read-proxy.ts'

export const SOURCE_ID = 'x'
const HOUR = 60 * 60_000

export class XError extends Error {
  declare status: number
  declare code: string
  constructor(message: string, { status = 400, code = 'X' } = {}) {
    super(message)
    this.name = 'XError'
    this.status = status
    this.code = code
  }
}

export const SIGN_IN_STEPS = 'Ask the owner to sign in: in a chat, open https://x.com/i/flow/login with preview_open, call preview_handoff so he signs in in the browser panel himself, then call the X sign-in tool from that chat.'

const onX = (domain: unknown) => /(^|\.)x\.com$/i.test(String(domain || '').replace(/^\./, ''))

/** Only X's own cookies and storage, from a whole browser context's state. */
export function xOnly(state: any) {
  return {
    cookies: (state?.cookies || []).filter((c) => onX(c.domain)),
    origins: (state?.origins || []).filter((o) => { try { return onX(new URL(o.origin).hostname) } catch { return false } }),
  }
}

/** The session cookie, if it is there and not expired. */
export function sessionCookie(state: any, nowMs = Date.now()) {
  const c = (state?.cookies || []).find((x) => x.name === 'auth_token' && onX(x.domain))
  if (!c || !c.value) return null
  if (Number(c.expires) > 0 && Number(c.expires) * 1000 < nowMs) return null
  return c
}

export function createXReader({
  readPage,
  file,
  available: isAvailable = () => true,
  runs = null,
  maxPagesPerHour = 12,
  log = () => {},
  now = () => Date.now(),
  pause = () => new Promise((r) => setTimeout(r, 2000 + Math.floor(Math.random() * 4000))),
  onSignedOut = (_: { at: string }) => {},
  renameFile = rename,
}: {
  /** The read-only page load (browser/read-page.ts); nothing else of a browser is handed in. */
  readPage?: (opts: any) => Promise<any>
  file?: string
  available?: () => boolean
  runs?: any
  maxPagesPerHour?: number
  log?: (line: string) => void
  now?: () => number
  pause?: () => Promise<unknown>
  /** X ended the session: ask the owner to sign in again (once per sign-out; the bridge pushes it). */
  onSignedOut?: (event: { at: string }) => void
  /** Tests only: the rename that puts a saved sign-in in place. */
  renameFile?: typeof rename
} = {}) {
  if (!file) throw new TypeError('createXReader requires file')
  // No page load handed in is no browser, whatever `available` says.
  const available = () => typeof readPage === 'function' && Boolean(isAvailable())
  const limit = Math.max(1, Math.min(60, Math.floor(Number(maxPagesPerHour) || 12)))
  const loads: number[] = []
  let queue: Promise<unknown> = Promise.resolve()
  // Bumped by every sign-in and sign-out: a read that started under another session
  // keeps nothing it saw (no rotated cookies saved, no sign-out recorded or pushed).
  let session = 0
  let lastReadAt: string | null = null
  let lastError: string | null = null
  const track = typeof runs?.track === 'function' ? (fn) => runs.track(SOURCE_ID, fn) : (fn) => fn()
  const unconfigured = (reason: string) => { try { runs?.markUnconfigured?.(SOURCE_ID, reason) } catch {} }

  async function load() {
    try { return JSON.parse(await readFile(file, 'utf8')) } catch { return null }
  }

  // Every write and removal of the file, one at a time: a save that passed its check
  // has renamed before a sign-out's removal runs, and one after it sees the new session.
  let writes: Promise<unknown> = Promise.resolve()
  // The session the file on disk was written for, set as it lands: a read pairs the
  // file with this, never with a session whose save has not landed yet (#476 r5 N1).
  let landedSession = 0
  function inOrder<T>(fn: () => Promise<T>): Promise<T> {
    const run = writes.then(fn)
    writes = run.catch(() => {})
    return run
  }

  // `forSession`: the write lands only if no sign-in or sign-out came since that
  // session began, checked right before the rename.
  function save(record, forSession: number | null = null) {
    return inOrder(async () => {
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.${randomUUID()}.tmp`
      await writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
      await chmod(tmp, 0o600).catch(() => {})
      if (forSession !== null && forSession !== session) { await rm(tmp, { force: true }); return false }
      await renameFile(tmp, file)
      landedSession = forSession ?? session
      return true
    })
  }

  const recent = () => {
    const cutoff = now() - HOUR
    while (loads.length && loads[0] < cutoff) loads.shift()
    return loads.length
  }

  const overBudget = () => {
    if (recent() < limit) return null
    const nextAt = new Date(loads[0] + HOUR).toISOString()
    // Totem's own limit, not X failing: no status a source-health run counts as a fault.
    return new XError(`Totem reads at most ${limit} X pages an hour, and has read ${limit}. Try again after ${nextAt}.`, { status: 400, code: 'X_RATE_LIMIT' })
  }

  async function status() {
    const record = await load()
    const base = { pagesLastHour: recent(), pageLimit: limit, lastReadAt, lastError }
    if (!available()) return { ...base, connected: false, state: 'unavailable', nextStep: 'This Totem has no browser (Chromium) to read X with.' }
    if (!record) return { ...base, connected: false, state: 'not-signed-in', nextStep: SIGN_IN_STEPS }
    if (record.signedOutAt || !sessionCookie(record.state, now())) {
      return { ...base, connected: false, state: 'signed-out', signedInAt: record.signedInAt || null, signedOutAt: record.signedOutAt || null, nextStep: `X signed Totem out. ${SIGN_IN_STEPS}` }
    }
    return { ...base, connected: true, state: 'connected', signedInAt: record.signedInAt || null, nextStep: null }
  }

  async function connectedState() {
    if (!available()) throw new XError('X is not connected: this Totem has no browser to read it with.', { status: 503, code: 'X_UNAVAILABLE' })
    const record = await load()
    if (!record || !sessionCookie(record.state, now())) {
      unconfigured('Not signed in to X.')
      throw new XError(`X is not connected. ${SIGN_IN_STEPS}`, { status: 409, code: 'X_NOT_CONNECTED' })
    }
    if (record.signedOutAt) throw new XError(`X signed Totem out on ${String(record.signedOutAt).slice(0, 10)}. ${SIGN_IN_STEPS}`, { status: 401, code: 'X_SIGNED_OUT' })
    return record
  }

  // Serialised: two reads never overlap, and a sign-in or sign-out writes the file
  // only once the read in flight has finished.
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn)
    queue = run.then(() => {}, () => {})
    return run
  }

  async function markSignedOut(record, started: number, notify: boolean) {
    if (session !== started) return
    const at = new Date(now()).toISOString()
    if (!(await save({ ...record, signedOutAt: at }, started))) return
    if (notify) { try { onSignedOut({ at }) } catch (e) { log(`x: sign-out hook failed: ${e?.message || e}`) } }
  }

  /** One profile's recent posts. */
  async function profile(rawHandle: unknown, { limit: count = 10, notify = true, forSession = null as number | null } = {}): Promise<{ handle: string; url: string; posts: XPost[]; from: 'data' | 'page' }> {
    const handle = normalizeHandle(rawHandle)
    await connectedState()
    const over = overBudget()
    if (over) throw over
    try {
      return await track(() => serial(async () => {
        // Read the sign-in again inside the queue: a sign-out, or a read before this one
        // that found the session ended, has the last word. The session and the file are
        // taken together, behind every write already started, so a sign-in still being
        // saved is read as itself and never as the one it replaces (#476 r4 F3); a
        // sign-in or sign-out during the pause ends this read before any page loads.
        const { started, record } = await inOrder(async () => ({ started: landedSession, record: await connectedState() }))
        // A sign-in's own check that another sign-in or a sign-out overtook spends nothing.
        if (forSession !== null && started !== forSession) throw new XError('The X sign-in changed while this read waited; it was not made.', { status: 409, code: 'X_SESSION_CHANGED' })
        const again = overBudget()
        if (again) throw again
        await pause()
        if (session !== started) throw new XError('The X sign-in changed while this read waited; it was not made.', { status: 409, code: 'X_SESSION_CHANGED' })
        loads.push(now())
        const page: any = await readPage({ storageState: record.state, url: profileUrl(handle), hosts: X_HOSTS, extract: extractXPage, arg: { limit: 15 }, scrolls: 1, capture: { match: X_DATA_RESPONSE, max: 6 } })
        // X rotates cookies as it goes; keep the newest, and only its own.
        const rotated = page.storageState ? xOnly(page.storageState) : null
        if (signedOutPath(page.url) || (rotated && !sessionCookie(rotated, now()))) {
          await markSignedOut(record, started, notify)
          throw new XError(`X signed Totem out (it ended the session). ${SIGN_IN_STEPS}`, { status: 401, code: 'X_SIGNED_OUT' })
        }
        // The read goes only through the read-only proxy (browser/read-proxy.ts); a site that
        // refuses that connection is reported, never worked around (#476 r4 F2).
        // A 429 stays a 429, so the Feed waits its whole schedule before asking again (#476 r5 F4).
        const refusal = readRefusal(page)
        if (refusal) throw new XError(`X blocked the read (${refusal}). Totem reads X only through its own read-only connection and never another way, and X refused it.`, { status: page.status === 429 ? 429 : 502, code: 'X_BLOCKED' })
        if (page.status && page.status >= 400) throw new XError(`X answered ${page.status} for @${handle}.`, { status: page.status >= 500 ? 502 : page.status })
        if (rotated) await save({ ...record, state: rotated, lastReadAt: new Date(now()).toISOString() }, started)
        const fromData = postsFromResponses(page.responses || [], handle, count)
        const posts = fromData.length ? fromData : postsFromPage(page.data, handle, count)
        // The page loaded (a 200 shell) but X refused its own timeline read: a refusal, so
        // the Feed backs off, not an empty profile (#476 r6 F21).
        const timelineRefused = !posts.length && page.captureRefused ? readRefusal({ status: page.captureRefused }) : null
        if (timelineRefused) throw new XError(`X blocked the read (${timelineRefused} on its timeline). Totem reads X only through its own read-only connection and never another way, and X refused it.`, { status: page.captureRefused === 429 ? 429 : 502, code: 'X_BLOCKED' })
        lastReadAt = new Date(now()).toISOString()
        lastError = null
        return { handle, url: page.url, posts, from: fromData.length ? 'data' as const : 'page' as const }
      }))
    } catch (e) {
      lastError = String(e?.message || e).slice(0, 300)
      throw e
    }
  }

  return {
    status,
    limit,
    profile,

    /** Copy the X sign-in from a chat's browser state, then check it with one read. */
    async signIn(chatState: any, { check = 'x' } = {}) {
      if (!available()) throw new XError('This Totem has no browser to read X with.', { status: 503, code: 'X_UNAVAILABLE' })
      const state = xOnly(chatState)
      if (!sessionCookie(state, now())) return { connected: false, state: 'not-signed-in', nextStep: `This chat's browser is not signed in to X. ${SIGN_IN_STEPS}` }
      const at = new Date(now()).toISOString()
      // A sign-out or another sign-in that comes while this one is saved or checked
      // wins: this one writes nothing over it and does not report itself connected (#476 r3 F3).
      const gen = ++session
      const superseded = () => ({ connected: false, state: 'not-signed-in', nextStep: `The X sign-in changed while this one was saved. ${SIGN_IN_STEPS}` })
      let saved = false
      try {
        saved = await save({ version: 1, signedInAt: at, state }, gen)
      } catch (e) {
        // The file was not replaced, so it is still the one reads use; without this every
        // read after a failed save would wait for a session that never lands (#476 r6 N11).
        if (session === gen) landedSession = gen
        throw e
      }
      if (!saved) return superseded()
      log('x: sign-in saved')
      if (session !== gen) return superseded()
      try {
        // A check that fails is this sign-in failing, not X ending a session: no push.
        const page = await profile(check, { limit: 1, notify: false, forSession: gen })
        if (session !== gen) return superseded()
        return { connected: true, state: 'connected', signedInAt: at, checked: page.url, nextStep: null }
      } catch (e) {
        if (session !== gen) return superseded()
        if (e?.code === 'X_SIGNED_OUT') return { connected: false, state: 'signed-out', nextStep: e.message }
        throw e
      }
    },

    async signOut() {
      session++
      // Every write is in order and checks the session right before it lands, so a read
      // in flight cannot bring the sign-in back after this.
      await inOrder(() => rm(file, { force: true }))
      unconfigured('Signed out of X.')
      log('x: sign-in removed')
      return { connected: false, state: 'not-signed-in' }
    },
  }
}
