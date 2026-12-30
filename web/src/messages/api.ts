// Client for /api/apple/* — Messages, Contacts and attachments on the Mac the
// bridge runs on (apple/ on the server). Kept apart from ../api.ts because
// these routes answer errors as `{ error, code }` with the code at the top
// level, and the code is what the view branches on ('no_access',
// 'automation_denied'); the shared helper only reads a nested one.

import { useSyncExternalStore } from 'react'
import { AuthError, authHeaders } from '../api'
import { approvalHeaders } from '../approvalCode'

export type AppleState = 'ready' | 'partial' | 'no-access' | 'error' | 'off' | 'unsupported'

export interface AppleSource { state: string; detail?: string; messages?: number; chats?: number }

export interface AppleStatus {
  enabled: boolean
  state: AppleState
  detail?: string
  node?: string
  sending?: string
  sources?: { messages?: AppleSource; contacts?: AppleSource; photos?: AppleSource }
  /** Whether Totem can send tapbacks (the Totem Tapback helper is installed and allowed). */
  reactions?: ReactionStatus
}

export interface ReactionStatus {
  available: boolean
  reason?: string
  checking?: boolean
  /** What is left to set up: install the helper, replace an old one, allow it on the Mac, or answer a dialog there. */
  step?: 'install' | 'update' | 'allow' | 'waiting'
}

export interface ChatParticipant { handle: string; name: string | null; photo?: boolean }

export interface ChatSummary {
  id: number
  guid: string
  title: string
  isGroup: boolean
  service: string
  identifier: string
  participants: ChatParticipant[]
  /** A group's own photo, or a one-to-one contact's picture. */
  photo?: boolean
  unread: number
  /** Messages still has it unread, so a read receipt can be sent. */
  receiptDue?: boolean
  /** Marked unread in Totem. */
  markedUnread?: boolean
  pinned?: boolean
  /** The newest message's id, for "seen up to". */
  lastId?: number | null
  last: { at: string; fromMe: boolean; text: string; sender?: string | null; kind?: string } | null
}

export interface MessageAttachment { id: number; name: string | null; mime: string | null; bytes: number; sticker: boolean; missing?: boolean
  /** The original is in iCloud; what this Mac has is the picture Messages keeps of it. */
  preview?: boolean }
export type TapbackType = 'love' | 'like' | 'dislike' | 'laugh' | 'emphasize' | 'question' | 'emoji' | 'sticker'
export interface MessageReaction {
  by: string
  /** The reactor's handle; null for the owner. */
  handle?: string | null
  fromMe?: boolean
  type?: TapbackType
  emoji?: string | null
  stickerId?: number
  /** Which part of the message: attachments first, then the text. */
  part?: number
  /** The verb, for older servers and agents: "loved", "reacted 🔥 to". */
  kind: string
}
export interface LinkCard { url: string; title: string | null; summary: string | null; site: string | null; imageId: number | null; iconId: number | null }
export interface ReplyRef { id: number; guid: string; fromMe: boolean; senderName: string | null; text: string; attachment?: MessageAttachment }

export interface Message {
  id: number
  at: string
  fromMe: boolean
  sender: string | null
  senderName: string | null
  text: string
  service: string
  attachments: MessageAttachment[]
  reactions: MessageReaction[]
  guid?: string
  readAt?: string
  deliveredAt?: string
  failed?: boolean
  link?: LinkCard
  audio?: boolean
  /** An iMessage-app balloon Totem cannot draw: 'Poll', 'Apple Cash', … */
  app?: string
  edited?: boolean
  unsent?: boolean
  downgraded?: boolean
  effect?: string
  replyCount?: number
  replyTo?: ReplyRef
  /** A group event line ("Leo left the conversation."); no bubble. */
  event?: string
}

export interface ThreadPage { chat: ChatSummary; chatId: number; messages: Message[]; hasMore: boolean; hasNewer?: boolean; around?: number }

export interface SearchResult { messageId: number; chatId: number; chat: string; at: string; fromMe: boolean; sender: string | null; text: string }

export interface Contact {
  name: string
  photo?: boolean
  phones: { number: string; label?: string | null }[]
  emails: { address: string; label?: string | null }[]
}

export interface SendResult { sent: boolean; recorded: boolean; failed: boolean; to: string; chatId: number | null; messageId: number | null }

/** An error from an Apple route, with the server's code and its words intact (they hold the fix). */
export class AppleError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null) {
    super(message)
    this.name = 'AppleError'
  }
}

// <img>, <video>, a download and a new tab cannot send the bearer, so every
// answer signs the pictures and files it names (apple/media-links.ts) and their
// URLs carry that. Kept by name: the same picture turns up in many answers.
const signatures = new Map<string, { exp: number; sig: string }>()
const RENEW = '/api/apple/links'
let renewing: Promise<void> | null = null
let renewals = 0
const watchers = new Set<() => void>()

function mediaUrl(what: string) {
  const signed = signatures.get(what)
  return `/api/apple/${what}${signed ? `${what.includes('?') ? '&' : '?'}exp=${signed.exp}&sig=${signed.sig}` : ''}`
}

/** Sign every link this page holds again: a refresh names only the newest messages, and a window stays open for days. */
export function renewLinks(): Promise<void> {
  if (renewing) return renewing
  const names = [...signatures.keys()]
  renewing = call<{ mediaLinks: { sigs: Record<string, string> } }>(RENEW, { method: 'POST', body: JSON.stringify({ names }) })
    .then(({ mediaLinks }) => {
      for (const what of names) if (!mediaLinks.sigs[what]) signatures.delete(what) // refused: never asked for again
      renewals++
      for (const w of watchers) w()
    })
    .catch(() => {}) // the next answer, or the next failed picture, asks again
    .finally(() => { renewing = null })
  return renewing
}

// Back from sleep, a link can run out before the next answer comes: renew as the page is looked at.
const wake = () => { if ([...signatures.values()].some((s) => s.exp <= Date.now())) void renewLinks() }
function watchLinks(w: () => void) {
  if (!watchers.size) { window.addEventListener('focus', wake); document.addEventListener('visibilitychange', wake) }
  watchers.add(w)
  return () => {
    watchers.delete(w)
    if (!watchers.size) { window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake) }
  }
}

/** Draws again when the links were renewed, so what is pressed next carries a live one. */
export const useRenewedLinks = () => useSyncExternalStore(watchLinks, () => renewals)

/** An attachment's link, renewed first when it has run out. */
export async function liveAttachmentUrl(id: number) {
  const held = signatures.get(`attachments/${id}`)
  if (held && held.exp <= Date.now()) await renewLinks()
  return attachmentUrl(id)
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  // Sending is an approval route: it carries this device's approval code.
  const headers = authHeaders({ ...(init.body ? { 'content-type': 'application/json' } : {}), ...approvalHeaders(path, init.method || 'GET') })
  const res = await fetch(path, { ...init, headers })
  if (res.status === 401) throw new AuthError()
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = body?.error
    const message = typeof err === 'object' ? err?.message : err
    const code = body?.code ?? (typeof err === 'object' ? err?.code : null) ?? null
    throw new AppleError(message || res.statusText || `HTTP ${res.status}`, res.status, code)
  }
  if (body?.mediaLinks) {
    const { exp, sigs } = body.mediaLinks as { exp: number; sigs: Record<string, string> }
    for (const [what, sig] of Object.entries(sigs)) signatures.set(what, { exp, sig })
    // The expiry moves twice a day, half a day before the old links run out.
    if (path !== RENEW && [...signatures.values()].some((s) => s.exp < exp)) void renewLinks()
  }
  return body as T
}

const qs = (params: Record<string, string | number | null | undefined>) => {
  const out = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') out.set(k, String(v))
  const s = out.toString()
  return s ? `?${s}` : ''
}

export const getAppleStatus = (fresh = false) => call<AppleStatus>(`/api/apple/status${fresh ? '?fresh=1' : ''}`)
export const setupReactions = () => call<{ reactions: ReactionStatus }>('/api/apple/reactions/setup', { method: 'POST', body: '{}' }).then((r) => r.reactions)
export const listChats = (q = '', limit = 200) =>
  call<{ chats: ChatSummary[] }>(`/api/apple/chats${qs({ q: q.trim(), limit })}`).then((r) => r.chats)
export const getThread = (id: number, opts: { limit?: number; before?: number | null; around?: number | null } = {}) =>
  call<ThreadPage>(`/api/apple/chats/${id}${qs({ limit: opts.limit ?? 60, before: opts.before ?? null, around: opts.around ?? null })}`)
export const markSeen = (id: number, through: number) =>
  call<{ ok: true }>(`/api/apple/chats/${id}/seen`, { method: 'POST', body: JSON.stringify({ through }) })
export const markUnread = (id: number, on: boolean) =>
  call<{ ok: true }>(`/api/apple/chats/${id}/unread`, { method: 'POST', body: JSON.stringify({ on }) })
export const setPinned = (id: number, on: boolean) =>
  call<{ pins: string[] }>(`/api/apple/chats/${id}/pin`, { method: 'POST', body: JSON.stringify({ on }) })
/** A person's picture by handle, from Contacts or shared through iMessage (404 when they have none; ChatSummary says). */
export const avatarUrl = (handle: string) => mediaUrl(`avatar?handle=${encodeURIComponent(handle)}`)
export const groupPhotoUrl = (chatId: number) => mediaUrl(`chats/${chatId}/photo`)
export const searchMessages = (q: string, chat?: number | null) =>
  call<{ results: SearchResult[] }>(`/api/apple/search${qs({ q: q.trim(), chat: chat ?? null })}`).then((r) => r.results)
export const findContacts = (q: string) =>
  call<{ contacts: Contact[] }>(`/api/apple/contacts${qs({ q: q.trim() })}`).then((r) => r.contacts)
export const sendMessage = (body: { chat: number; text: string } | { to: string; text: string }) =>
  call<SendResult>('/api/apple/send', { method: 'POST', body: JSON.stringify(body) })

export const attachmentUrl = (id: number) => mediaUrl(`attachments/${id}`)

export type ReactionKind = 'love' | 'like' | 'dislike' | 'laugh' | 'emphasize' | 'question'
/** A classic tapback on a message, through the Totem Tapback helper. */
export const sendReaction = (chat: number, message: number, kind: ReactionKind) =>
  call<{ ok: true; removed: boolean; messageId: number }>(`/api/apple/chats/${chat}/react`, { method: 'POST', body: JSON.stringify({ message, kind }) })
/** Marks the chat read in Messages, which tells the other person. */
export const sendReadReceipt = (chat: number) =>
  call<{ ok: true }>(`/api/apple/chats/${chat}/read-receipt`, { method: 'POST', body: '{}' })
export const draftReply = (chat: number, hint: string, context: string, signal: AbortSignal) =>
  call<{ text: string }>(`/api/apple/chats/${chat}/draft`, { method: 'POST', body: JSON.stringify({ hint, context }), signal })
export const getReplies = (chat: number, guid: string) =>
  call<ThreadPage>(`/api/apple/chats/${chat}${qs({ thread: guid, limit: 500 })}`)
export interface SharedItems {
  media: (MessageAttachment & { at: string; fromMe: boolean })[]
  links: { messageId: number; url: string; title: string | null; site: string | null; at: string }[]
}
export const getShared = (chat: number) => call<SharedItems>(`/api/apple/chats/${chat}/shared`)

/** A photo or file to an existing conversation; the body is the file itself. */
export async function sendFile(chat: number, file: File): Promise<{ sent: true; recorded: boolean; failed: boolean; chatId: number; messageId: number | null; name: string }> {
  const path = `/api/apple/send-file${qs({ chat, name: file.name || 'file' })}`
  // Always octet-stream: the bridge's request guard takes only JSON or raw bytes
  // (auth/guard.ts), and the name says what the file is.
  const headers = authHeaders({ 'content-type': 'application/octet-stream', ...approvalHeaders(path, 'POST') })
  // A hung upload would hold every later send in this chat (they go one at a time).
  // AbortSignal.timeout is missing in older WebKit; there it runs without a limit.
  const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(15 * 60_000) : undefined
  let res: Response
  try {
    res = await fetch(path, { method: 'POST', headers, body: file, signal })
  } catch (e) {
    if (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new AppleError('The upload took over 15 minutes and was stopped.', 0, 'upload_timeout')
    throw e
  }
  if (res.status === 401) throw new AuthError()
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new AppleError(body?.error?.message || body?.error || res.statusText, res.status, body?.code ?? null)
  return body
}

/** Whether the bridge has Apple data switched on (a 404 means a bridge with it off, or too old to know). */
export const appleEnabled = (s: AppleStatus | null) =>
  !!s && s.enabled && s.state !== 'off' && s.state !== 'unsupported'
