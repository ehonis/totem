// Pure helpers for the Messages view: times, previews, how a thread breaks into
// runs, and how a poll merges into what is already loaded. No React, no fetch,
// so the tests can pin them down.

import type { ChatSummary, Message, MessageAttachment } from './api'

const DAY = 86_400_000
/** A gap this long in a thread gets its own timestamp line. */
export const DIVIDER_GAP_MS = 60 * 60_000
/** Messages from one person closer together than this read as one run. */
export const RUN_GAP_MS = 5 * 60_000

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const daysBetween = (a: Date, b: Date) => Math.round((startOfDay(b) - startOfDay(a)) / DAY)

const clock = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

/** The conversation list's time: "3:42 PM" today, then "Yesterday", a weekday, a date. */
export function listTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const days = daysBetween(d, now)
  if (days <= 0) return clock(d)
  if (days === 1) return 'Yesterday'
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'long' })
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return d.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric', year: '2-digit' })
}

/** A timestamp line inside a thread: "Today 3:42 PM", "Monday 9:10 AM", "Sep 12, 9:10 AM". */
export function dividerTime(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const days = daysBetween(d, now)
  if (days <= 0) return `Today ${clock(d)}`
  if (days === 1) return `Yesterday ${clock(d)}`
  if (days < 7) return `${d.toLocaleDateString(undefined, { weekday: 'long' })} ${clock(d)}`
  const sameYear = d.getFullYear() === now.getFullYear()
  return `${d.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })}, ${clock(d)}`
}

/** The second line of a conversation row. */
export function previewText(last: ChatSummary['last']): string {
  if (!last) return ''
  const text = (last.text || '').replace(/\s+/g, ' ').trim() || 'Attachment'
  // A reaction or a group event already says who ("You loved …").
  if (last.kind === 'tapback' || last.kind === 'event') return text
  return last.fromMe ? `You: ${text}` : text
}

export const isImage = (a: MessageAttachment) => !!a.mime && a.mime.startsWith('image/')
export const isVideo = (a: MessageAttachment) => !!a.mime && a.mime.startsWith('video/')

export function fileSize(bytes: number): string {
  if (!bytes) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** "Ada loved", or "You liked" for the owner's own tapback. */
export const reactionLabel = (r: { by: string; kind: string }) => `${r.by === 'Me' ? 'You' : r.by} ${r.kind}`

export interface ThreadItem {
  message: Message
  /** Timestamp line above this message, if one belongs there. */
  divider: string | null
  /** Sender name above the bubble (group chats, others' messages, first of a run). */
  showSender: boolean
  /** First / last message of a run from one sender — spacing and the bubble tail. */
  first: boolean
  last: boolean
}

/** Lay a thread out: where the timestamp lines go and where each sender's run starts and ends. */
export function layoutThread(messages: Message[], isGroup: boolean, now = new Date()): ThreadItem[] {
  const who = (m: Message) => (m.fromMe ? '\u0000me' : m.sender || '')
  const time = (m: Message) => new Date(m.at).getTime()
  const items: ThreadItem[] = messages.map((m, i) => {
    const prev = messages[i - 1]
    const divider = !prev || time(m) - time(prev) >= DIVIDER_GAP_MS ? dividerTime(m.at, now) : null
    // A status line (group event, unsent) stands alone and ends the run before it.
    const line = (x: Message) => !!x.event || !!x.unsent
    const first = !prev || !!divider || line(prev) || line(m) || who(prev) !== who(m) || time(m) - time(prev) >= RUN_GAP_MS
    return { message: m, divider, first, last: true, showSender: isGroup && !m.fromMe && first && !line(m) }
  })
  for (let i = 0; i < items.length - 1; i++) items[i].last = items[i + 1].first
  return items
}

/**
 * Fold a fresh "newest page" (from a poll or after a send) into a thread that
 * may already hold older pages. The fresh page wins for anything it covers
 * (reactions, read receipts change); older messages outside it are kept.
 */
export function mergeLatest(existing: Message[], latest: Message[]): Message[] {
  if (!latest.length) return existing
  const ids = new Set(latest.map((m) => m.id))
  const oldest = new Date(latest[0].at).getTime()
  const kept = existing.filter((m) => !ids.has(m.id) && new Date(m.at).getTime() <= oldest)
  return [...kept, ...latest]
}

/** Put an older page in front of what is loaded, without doubling any message. */
export function prependOlder(existing: Message[], older: Message[]): Message[] {
  const ids = new Set(existing.map((m) => m.id))
  return [...older.filter((m) => !ids.has(m.id)), ...existing]
}

/** Initials for a conversation's avatar: "AL" for Ada Lovelace, "#" for a bare number. */
export function initials(title: string): string {
  const words = title.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean)
  if (!words.length || /^\d/.test(words[0])) return '#'
  return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase()
}

// ---- names and numbers --------------------------------------------------------

/**
 * A handle as people read it: "+15550101001" → "+1 (555) 010-1001", ten digits
 * → "(555) 010-1001". Emails, short codes and other countries are left as given.
 */
export function formatHandle(handle: string | null | undefined): string {
  const h = String(handle || '').trim()
  if (!h || h.includes('@')) return h
  const digits = h.replace(/\D/g, '')
  if (/^\+?1\d{10}$/.test(h.replace(/[\s().-]/g, '')) && digits.length === 11) return `+1 (${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7)}`
  if (digits.length === 10 && !h.startsWith('+')) return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`
  return h
}

/** A chat title that is a bare number reads as a formatted number. */
export const displayTitle = (title: string) => (/^\+?[\d\s().-]{7,}$/.test(title) ? formatHandle(title) : title)

/** "Maya" from "Maya Chen"; numbers and emails stay whole. */
export const firstName = (name: string | null | undefined) => {
  const n = String(name || '').trim()
  if (!n || /^[+\d(]/.test(n) || n.includes('@')) return displayTitle(n)
  return n.split(/\s+/)[0]
}

// ---- emoji --------------------------------------------------------------------

const EMOJI_CLUSTER = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|[#*0-9]️?⃣)(?:[\u{1F3FB}-\u{1F3FF}️⃣]|‍(?:\p{Extended_Pictographic}|\p{Regional_Indicator})️?)*$/u

/** How many emoji a message is, if it is nothing but one to three emoji (drawn large, no bubble). */
export function jumboEmoji(text: string): number {
  const t = String(text || '').trim()
  if (!t || t.length > 40) return 0
  const Seg = (Intl as any).Segmenter
  const parts: string[] = Seg ? [...new Seg(undefined, { granularity: 'grapheme' }).segment(t)].map((s: any) => s.segment).filter((s: string) => s.trim()) : [...t].filter((s) => s.trim())
  if (!parts.length || parts.length > 3) return 0
  return parts.every((p) => EMOJI_CLUSTER.test(p)) ? parts.length : 0
}

// ---- tapbacks -----------------------------------------------------------------

export interface TapbackBadge {
  /** One badge per distinct reaction: a classic kind, an emoji, or a sticker. */
  key: string
  type: string
  emoji: string | null
  stickerId: number | null
  /** Who gave it, in the order they did. */
  people: string[]
  /** The owner is one of them (his badge is drawn blue, as Messages does). */
  mine: boolean
}

export const TAPBACK_WORDS: Record<string, string> = {
  love: 'Loved', like: 'Liked', dislike: 'Disliked', laugh: 'Laughed at', emphasize: 'Emphasized', question: 'Questioned', emoji: 'Reacted', sticker: 'Sticker',
}

/** A message's reactions as badges, oldest first (the newest is drawn on top). */
export function tapbackBadges(reactions: { by: string; fromMe?: boolean; type?: string; emoji?: string | null; stickerId?: number; kind: string }[]): TapbackBadge[] {
  const out: TapbackBadge[] = []
  for (const r of reactions || []) {
    const type = r.type || legacyType(r.kind)
    const key = type === 'emoji' ? `emoji:${r.emoji || '?'}` : type === 'sticker' ? `sticker:${r.stickerId ?? out.length}` : type
    let badge = out.find((b) => b.key === key)
    if (!badge) {
      badge = { key, type, emoji: r.emoji || null, stickerId: r.stickerId ?? null, people: [], mine: false }
      out.push(badge)
    }
    const fromMe = r.fromMe ?? r.by === 'Me'
    badge.people.push(fromMe ? 'You' : r.by)
    if (fromMe) badge.mine = true
  }
  return out
}

function legacyType(kind: string): string {
  const k = String(kind || '')
  if (k.startsWith('loved')) return 'love'
  if (k.startsWith('liked')) return 'like'
  if (k.startsWith('disliked')) return 'dislike'
  if (k.startsWith('laughed')) return 'laugh'
  if (k.startsWith('emphasized')) return 'emphasize'
  if (k.startsWith('questioned')) return 'question'
  return 'emoji'
}

/** "Loved by Maya and You", for a badge's label and the who-reacted list. */
export function badgeLabel(b: TapbackBadge): string {
  const what = b.type === 'emoji' && b.emoji ? `Reacted ${b.emoji}` : TAPBACK_WORDS[b.type] || 'Reacted'
  const names = b.people.map((p) => (p === 'You' ? 'you' : firstName(p)))
  const who = names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `${what} by ${who}`
}

// ---- receipts -----------------------------------------------------------------

/** The line under the owner's newest message: "Read 9:14 PM", "Delivered", "Not Delivered". */
export function receiptText(m: { failed?: boolean; readAt?: string; deliveredAt?: string; downgraded?: boolean }, isGroup: boolean, now = new Date()): string | null {
  if (m.failed) return 'Not Delivered'
  if (m.readAt && !isGroup) {
    const d = new Date(m.readAt)
    const days = daysBetween(d, now)
    return `Read ${days <= 0 ? clock(d) : days === 1 ? 'Yesterday' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
  }
  if (m.downgraded) return 'Sent as Text Message'
  if (m.deliveredAt) return 'Delivered'
  return null
}

// ---- search -------------------------------------------------------------------

/** Split text around every occurrence of the query's words, for <mark>. */
export function highlightParts(text: string, query: string): { text: string; hit: boolean }[] {
  const words = String(query || '').trim().split(/\s+/).filter((w) => w.length >= 2).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!words.length || !text) return [{ text, hit: false }]
  // split() with one capturing group puts every match at an odd index.
  return text.split(new RegExp(`(${words.join('|')})`, 'gi')).map((part, i) => ({ text: part, hit: i % 2 === 1 })).filter((p) => p.text)
}

/** The bit of a long message around the first hit, so the match is in view. */
export function snippetAround(text: string, query: string, room = 48): string {
  const w = String(query || '').trim().split(/\s+/)[0]?.toLowerCase()
  const t = String(text || '').replace(/\s+/g, ' ')
  if (!w) return t
  const at = t.toLowerCase().indexOf(w)
  if (at <= room) return t
  return `…${t.slice(at - room)}`
}

// ---- sending ------------------------------------------------------------------

/**
 * Put a pending bubble in the list: in its own place when it is already there (a
 * retry, an upload finishing), at the end when it is new. Bubbles never reorder
 * while a batch (photos, then words) is going out.
 */
export function upsertPending<T extends { tempId: string }>(list: T[], entry: T): T[] {
  const at = list.findIndex((p) => p.tempId === entry.tempId)
  if (at < 0) return [...list, entry]
  const next = list.slice()
  next[at] = entry
  return next
}

/**
 * Which pending bubbles chat.db has caught up with. A bubble settles by the
 * message id its send returned; else by the first row of mine with its words
 * (or its file's name) that is newer than the thread was when it was queued
 * (`after`). Each row settles one bubble, so two quick "ok"s need two rows, an
 * earlier "ok" never settles a new one, a row a send already named is never
 * taken by another bubble, and a bubble with an id waits for that row.
 */
export interface PendingLike { messageId?: number | null; after: number; text: string; file?: { name: string } | null }
export function settlePending<P extends PendingLike>(list: P[], messages: Message[]): { keep: P[]; settled: P[] } {
  const ids = new Set(messages.map((m) => m.id))
  const claimed = new Set<number>(list.map((p) => p.messageId).filter((id): id is number => !!id && ids.has(id)))
  const keep: P[] = []
  const settled: P[] = []
  for (const p of list) {
    // A send that named its row settles by that row only, never by another with its words.
    if (p.messageId) { (ids.has(p.messageId) ? settled : keep).push(p); continue }
    const row = messages.find((m) => m.fromMe && m.id > p.after && !claimed.has(m.id)
      && (p.file ? m.attachments.some((a) => a.name === p.file!.name) : m.text.trim() === p.text.trim()))
    if (row) { claimed.add(row.id); settled.push(p) } else keep.push(p)
  }
  return { keep, settled }
}

/** Words that came back from a failed send, joined to what has been typed since (never dropped, never doubled). */
export function joinWords(back: string, now: string): string {
  const b = back.trim()
  const n = now.trim()
  if (!n || n === b) return back
  // Already there as its own leading lines (put back once before): kept once.
  if (!b || n.startsWith(`${b}\n`)) return now
  return `${b}\n${now}`
}
