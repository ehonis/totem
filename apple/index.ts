// Apple data on the Mac Totem runs on: Messages, Contacts and Photos, read from
// the apps' own databases, plus sending through the Messages app.
//
// Off unless APPLE_ENABLED=true, and only on macOS. The reads need Full Disk
// Access for the node binary running Totem (System Settings → Privacy &
// Security → Full Disk Access); without it SQLite reports "unable to open
// database file" and status() turns that into the exact fix. Sending needs a
// separate one-time Automation grant (node → Messages). Both grants belong to
// the node binary's real path, so a Homebrew upgrade that moves it to a new
// Cellar directory silently revokes them — status() names the path it needs.

import { existsSync, realpathSync, accessSync, constants, mkdirSync, writeFileSync, readdirSync, statSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { createContacts, exactKey, handleKey } from './contacts.ts'
import { createMessages } from './messages.ts'
import { createPhotos } from './photos.ts'
import { createSharedPhotos } from './shared-photos.ts'
import { createSender, SendError, validHandle } from './send.ts'
import { createLive } from './live.ts'
import { createMedia } from './media.ts'
import { createMessagesState } from './state.ts'
import { createReactor, ReactError } from './react.ts'

export function applePaths(home = homedir(), env = process.env) {
  return {
    messages: env.APPLE_MESSAGES_DB || join(home, 'Library', 'Messages', 'chat.db'),
    contacts: env.APPLE_CONTACTS_DIR || join(home, 'Library', 'Application Support', 'AddressBook'),
    photos: env.APPLE_PHOTOS_LIBRARY || join(home, 'Pictures', 'Photos Library.photoslibrary'),
  }
}

function nodePath() {
  try { return realpathSync(process.execPath) } catch { return process.execPath }
}

// A read that failed for lack of permission, as opposed to a missing file.
function isAccessError(e) {
  return /unable to open database|authorization denied|operation not permitted|EPERM|EACCES/i.test(String(e?.message || e))
}

// An Error carrying the HTTP status (and code) the routes answer with.
type HttpError = Error & { status?: number; code?: string }

export function createApple({ enabled, platform = process.platform, home = homedir(), env = process.env, cacheDir = null, stateFile = null, exec }: { enabled?: boolean; platform?: string; home?: string; env?: Record<string, string | undefined>; cacheDir?: string | null; stateFile?: string | null; exec?: (...args: any[]) => any } = {}) {
  const on = !!enabled && platform === 'darwin'
  const paths = applePaths(home, env)
  const shared = createSharedPhotos({ dir: join(dirname(paths.messages), 'NickNameCache'), keyOf: exactKey })
  const contacts = createContacts({ root: paths.contacts, shared })
  const state = createMessagesState({ file: stateFile })
  const messages = createMessages({ file: paths.messages, contacts, home, state })
  const live = createLive({ file: paths.messages })
  const media = createMedia({ cacheDir, ...(exec ? { exec } : {}) })
  const reactor = createReactor({ messages, platform, home, ...(exec ? { exec } : {}) })
  const photos = createPhotos({ library: paths.photos, cacheDir: cacheDir ? join(cacheDir, 'photos') : null, ...(exec ? { exec } : {}) })
  const sender = createSender({ platform, ...(exec ? { exec } : {}) })

  const accessFix = () => `Give Full Disk Access to ${nodePath()} (System Settings → Privacy & Security → Full Disk Access → +, then ⌘⇧G and paste the path), then restart Totem.`

  function probe(name, fn) {
    try {
      return { state: 'ready', ...fn() }
    } catch (e) {
      if (isAccessError(e)) return { state: 'no-access', detail: accessFix() }
      return { state: 'error', detail: e.message || String(e) }
    }
  }

  function status() {
    if (platform !== 'darwin') return { enabled: false, state: 'unsupported', detail: 'Apple data needs Totem to run on a Mac.' }
    if (!on) return { enabled: false, state: 'off', detail: 'Set APPLE_ENABLED=true to read Messages, Contacts and Photos on this Mac.' }
    const sources = {
      messages: existsSync(paths.messages) ? probe('messages', () => messages.stats()) : { state: 'missing', detail: 'Messages is not set up on this Mac (no chat.db).' },
      contacts: existsSync(paths.contacts) ? probe('contacts', () => ({ people: contacts.count() })) : { state: 'missing', detail: 'No Contacts database on this Mac.' },
      photos: existsSync(paths.photos) ? probe('photos', () => photos.stats()) : { state: 'missing', detail: `No Photos library at ${paths.photos}.` },
    }
    // ~/Library/Messages may exist and still be unreadable; the probe above
    // already says so, but a directory listing failing is the earlier signal.
    try { accessSync(paths.messages, constants.R_OK) } catch (e) { if (sources.messages.state === 'ready' && isAccessError(e)) sources.messages = { state: 'no-access', detail: accessFix() } }
    const states = Object.values(sources).map((s) => s.state)
    return {
      enabled: true,
      state: states.every((s) => s === 'ready') ? 'ready' : states.includes('no-access') ? 'no-access' : states.some((s) => s === 'ready') ? 'partial' : 'error',
      node: nodePath(),
      sources,
      sending: 'Sending goes through the Messages app. The first send asks (on the Mac) to allow node to control Messages.',
    }
  }

  function requireOn() {
    if (!on) {
      const err: HttpError = new Error(platform === 'darwin' ? 'Apple data is off. Set APPLE_ENABLED=true.' : 'Apple data needs Totem to run on a Mac.')
      err.status = 404
      throw err
    }
  }

  // Wrap a read so a permissions failure comes back as the fix, not "unable to
  // open database file".
  function guarded(fn) {
    return (...args) => {
      requireOn()
      try {
        const out = fn(...args)
        return out && typeof out.then === 'function' ? out.catch((e) => { throw translate(e) }) : out
      } catch (e) {
        throw translate(e)
      }
    }
  }
  function translate(e) {
    if (isAccessError(e) && !(e instanceof SendError) && !(e instanceof ReactError)) {
      const err: HttpError = new Error(`Totem cannot read this Apple data yet. ${accessFix()}`)
      err.status = 403
      err.code = 'no_access'
      return err
    }
    return e
  }

  // `to` given as a name: exactly one contact by that name, and one obvious
  // address for them (a mobile number, else the only number, else the only
  // email). Anything less certain is refused with the choices, not guessed.
  function handleForName(name) {
    const q = String(name || '').trim().toLowerCase()
    const people = contacts.search(name, { limit: 10 }).filter((p) => p.name.toLowerCase() === q || (p.nickname || '').toLowerCase() === q)
    if (people.length !== 1) {
      throw new SendError(people.length
        ? `"${name}" matches ${people.length} contacts (${people.map((p) => p.name).join(', ')}). Give a phone number or email.`
        : `"${name}" is not a phone number, email or contact name.`, { code: 'bad_recipient', status: 400 })
    }
    const p = people[0]
    const mobile = p.phones.filter((ph) => /mobile|iphone|cell/i.test(ph.label || ''))
    const pick = mobile.length === 1 ? mobile[0].number : p.phones.length === 1 ? p.phones[0].number : !p.phones.length && p.emails.length === 1 ? p.emails[0].address : null
    if (!pick) throw new SendError(`${p.name} has ${p.phones.length} numbers and ${p.emails.length} emails. Say which one.`, { code: 'bad_recipient', status: 400 })
    return validHandle(pick)
  }

  // Where a message goes: an existing chat (by id or guid), else the one-to-one
  // chat already open with that handle, else a new conversation with the handle.
  function resolveTarget({ chat = null, to = null, service = null }) {
    if (chat) {
      const found = messages.getChat(chat)
      if (!found) throw new SendError(`No conversation "${chat}"`, { code: 'unknown_chat', status: 404 })
      return { target: { chatGuid: found.guid }, chat: found }
    }
    if (!to) throw new SendError('Say who to send to: a chat id, or a phone number or email in `to`', { code: 'bad_recipient', status: 400 })
    const handle = validHandle(to) || handleForName(to)
    const key = handleKey(handle)
    const existing = messages.listChats({ limit: 500 }).find((c) => !c.isGroup && key && handleKey(c.identifier) === key && (!service || c.service === service))
    if (existing) return { target: { chatGuid: existing.guid }, chat: existing }
    return { target: { handle, service: service || 'iMessage' }, chat: null }
  }

  // A send Messages did not answer in time may have gone all the same, so
  // chat.db is asked before it is called failed. Any other failure is final.
  const orLate = (sending: Promise<unknown>) => sending.then(() => null, (e) => { if (e?.code === 'timeout') return e; throw e })

  async function send({ chat = null, to = null, service = null, text, confirmMs = 8000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    requireOn()
    const { target, chat: resolved } = resolveTarget({ chat, to, service })
    // A send while the helper has Messages' window times out waiting for it.
    await reactor.idle()
    const startedAt = Date.now() - 2000
    const after = messages.maxRowid()
    const late = await orLate(sender.send(target, text))
    // osascript returning means Messages accepted the request. Watch chat.db for
    // the outgoing row so the caller can tell "sent" from "handed over".
    let recorded = null
    for (let waited = 0; waited < confirmMs && !recorded; waited += 1000) {
      await sleep(1000)
      try {
        if (!late) { recorded = messages.findRecentOutgoing({ text, sinceMs: startedAt }); continue }
        // Only a new row in this very conversation, which a first message may have just started.
        const where = resolved || resolveTarget({ to, service }).chat
        if (where) recorded = messages.findRecentOutgoing({ text, sinceMs: startedAt, chatRef: where.id, afterRowid: after })
      } catch { break }
    }
    if (late && !recorded) throw late
    const recipient = resolved?.title || contacts.nameFor(to) || to
    return {
      sent: true,
      recorded: !!recorded,
      failed: !!recorded?.error,
      to: recipient,
      chatId: resolved?.id || null,
      messageId: recorded?.id || null,
    }
  }

  // A photo or file from the Messages tab: staged under ~/Library/Messages/
  // Attachments/Totem (Messages, which is sandboxed, can read there; a temp
  // directory it often cannot), then sent with `send POSIX file`.
  const MAX_FILE = 100 * 1024 * 1024
  const stageRoot = join(home, 'Library', 'Messages', 'Attachments', 'Totem')
  // Messages copies what it sends into its own store, so a staged copy is only
  // needed while it sends. Older than a day, it goes (each send sweeps).
  // A folder chat.db still points into (Messages kept the file where it was) is
  // never removed: that would take the photo out of the conversation.
  function sweepStaged(maxAgeMs = 24 * 3600_000) {
    let dirs
    try { dirs = readdirSync(stageRoot) } catch { return }
    let inUse
    try { inUse = messages.attachmentDirsUnder('Attachments/Totem/') } catch { return }
    for (const d of dirs) {
      if (inUse.has(d)) continue
      const p = join(stageRoot, d)
      try { if (Date.now() - statSync(p).mtimeMs > maxAgeMs) rmSync(p, { recursive: true, force: true }) } catch {}
    }
  }
  async function sendFile({ chat, name, data, confirmMs = 10_000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    requireOn()
    const found = messages.getChat(chat)
    if (!found) throw new SendError(`No conversation "${chat}"`, { code: 'unknown_chat', status: 404 })
    if (!data?.length) throw new SendError('The file is empty', { code: 'empty', status: 400 })
    if (data.length > MAX_FILE) throw new SendError('Files over 100 MB cannot be sent from Totem', { code: 'too_large', status: 413 })
    const safe = basename(String(name || 'file')).replace(/[\x00-\x1f/\\:]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file'
    sweepStaged()
    const dir = join(stageRoot, randomUUID())
    mkdirSync(dir, { recursive: true })
    const path = join(dir, safe)
    writeFileSync(path, data, { mode: 0o600 })
    await reactor.idle()
    const after = messages.maxRowid()
    const late = await orLate(sender.sendFile({ chatGuid: found.guid }, path))
    // As with text: "osascript returned" is not "sent"; look for the row.
    let recorded = null
    for (let waited = 0; waited < confirmMs && !recorded; waited += 1000) {
      await sleep(1000)
      try { recorded = messages.findOutgoingFile({ chatRef: found.id, name: safe, afterRowid: after }) } catch { break }
    }
    if (late && !recorded) throw late
    return { sent: true, recorded: !!recorded, failed: !!recorded?.error, chatId: found.id, messageId: recorded?.id || null, name: safe }
  }

  return {
    enabled: on,
    sendFile: async (args) => { try { return await sendFile(args) } catch (e) { throw translate(e) } },
    status,
    listChats: guarded((opts) => messages.listChats(opts)),
    getChat: guarded((ref) => messages.getChat(ref)),
    getMessages: guarded((ref, opts) => messages.getMessages(ref, opts)),
    searchMessages: guarded((q, opts) => messages.search(q, opts)),
    attachmentFile: guarded((id) => messages.attachmentFile(id)),
    groupPhotoFile: guarded((chat) => messages.groupPhotoFile(chat)),
    sharedIn: guarded((chat, opts) => messages.sharedIn(chat, opts)),
    contactPhoto: guarded((handle) => contacts.photoFor(handle)),
    // Stream a library file (attachment, photo) to the dashboard; see media.ts.
    serveFile: (req, res, file, opts) => media.serve(req, res, file, opts),
    // fn({ chats }) on every change to chat.db; returns an unsubscribe.
    subscribe: (fn) => { requireOn(); return live.subscribe(fn) },
    reactionStatusNow: async (opts) => (on ? reactor.statusNow(opts) : { available: false, reason: 'Apple data is off.' }),
    setupReactions: async () => { requireOn(); return reactor.setup() },
    react: async (args) => { requireOn(); try { return await reactor.react(args) } catch (e) { throw translate(e) } },
    sendReadReceipt: async (args) => { requireOn(); try { return await reactor.markRead(args) } catch (e) { throw translate(e) } },
    markSeen: guarded((chatRef, rowid) => {
      const chat = messages.getChat(chatRef)
      if (!chat) return null
      state.markSeen(chat.guid, Math.min(Number(rowid) || 0, chat.lastId || 0))
      return { ok: true }
    }),
    markUnread: guarded((chatRef, on) => {
      const chat = messages.getChat(chatRef)
      if (!chat) return null
      state.markUnread(chat.guid, !!on)
      return { ok: true }
    }),
    setPinned: guarded((chatRef, on) => {
      const chat = messages.getChat(chatRef)
      if (!chat) return null
      return { pins: state.setPinned(chat.guid, !!on) }
    }),
    findContacts: guarded((q, opts) => contacts.search(q, opts)),
    contactName: (handle) => { try { return on ? contacts.nameFor(handle) : null } catch { return null } },
    searchPhotos: guarded((opts) => photos.search(opts)),
    getPhoto: guarded((id) => photos.get(id)),
    photoPeople: guarded((opts) => photos.people(opts)),
    photoAlbums: guarded(() => photos.albums()),
    photoImage: guarded((id, opts) => photos.imageFile(id, opts)),
    resolveTarget: guarded((t) => resolveTarget(t)),
    checkTarget: async (t) => { requireOn(); return sender.check(resolveTarget(t).target) },
    send: async (args) => { try { return await send(args) } catch (e) { throw translate(e) } },
  }
}
