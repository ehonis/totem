// Real writing situations from messages the owner received (docs/feed.md → Taste
// training). Everything here runs on the box and returns to the box: it imports
// nothing that can reach the network, and what it hands on for a prompt is only
// a channel, an audience and a situation label, never the message's words
// (feed/taste/taste.test.ts reads this file's imports and checks a prompt built
// from a real situation carries none of its text).
//
// The bridge reads the messages (iMessage from chat.db, Gmail through the owner's
// own grant) and passes them in as `Received`; this file only sorts them.
import { createHash } from 'node:crypto'

import type { Audience, Situation } from './contexts.ts'

export interface Received {
  channel: 'imessage' | 'email'
  /** The message's own id where it came from (a chat.db guid, a Gmail message ref). */
  ref: string
  text: string
  senderName?: string | null
  senderAddress?: string | null
  /** Epoch ms. */
  at: number
  group?: boolean
}

export interface RealSituation {
  channel: 'imessage' | 'email'
  audience: Audience
  situation: Situation
  /** A hash of where it came from, so one message is offered once. */
  ref: string
  /** Shown on the card to the owner, kept in data/feed.db; never put in a prompt. */
  text: string
  /** The sender's first name, for the card. */
  from: string | null
  at: number
}

const MAX_AGE_MS = 14 * 86_400_000
const AUTOMATED = /(^|[._+-])(no-?reply|do-?not-?reply|notifications?|notify|mailer|newsletters?|news|digest|updates?|alerts?|bounces?|support|billing|receipts?|marketing|info|hello|team)([._+-]|@|$)/i
const FREEMAIL = new Set(['gmail.com', 'googlemail.com', 'icloud.com', 'me.com', 'mac.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'live.com', 'aol.com', 'proton.me', 'protonmail.com', 'fastmail.com', 'hey.com'])

// Texts from a machine, not a person: short codes, and the codes, deliveries and
// alerts businesses send as texts.
const SHORT_CODE = /^\+?\d{3,6}$/
const MACHINE_TEXT = /\b(verification code|security code|one[- ]time (pass)?code|passcode|your code is|code is \d|is your (\w+ )?code|\d{4,8} is your|do not share (this|it)|2fa|otp|tracking (number|link)|out for delivery|has (been )?(shipped|delivered)|your (order|package|delivery|parcel)|reply stop|txt stop|text stop|msg ?& ?data rates|unsubscribe)\b/i

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'",
  mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
}
/** Gmail's snippets come HTML-escaped (`We&#39;re`); read them as text. */
export function decodeEntities(text: string): string {
  return String(text).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (whole, name: string) => {
    const lower = name.toLowerCase()
    if (lower in ENTITIES) return ENTITIES[lower]
    const code = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : lower.startsWith('#') ? Number(lower.slice(1)) : Number.NaN
    return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole
  })
}

const RULES: [Situation, RegExp][] = [
  ['apology', /\b(sorry|apolog|my bad|running late|delayed|behind on)\b/i],
  ['thanks', /\b(thanks|thank you|thx|appreciate|grateful)\b/i],
  ['scheduling', /\b(reschedul|availab|calendar|free (on|at|this|next|tomorrow)|meet(ing)?|call (on|at|tomorrow|next)|what time|when (works|are you)|move (our|the) )/i],
  ['invitation', /\b(invite|join us|come (over|to)|party|dinner|lunch|drinks|wedding|birthday)\b/i],
  ['request', /\b(can you|could you|would you|please|need you to|send (me|over)|let me know)\b/i],
  ['question', /\?\s*$|\?\s|\b(do you|are you|have you|did you|what|how|why|which)\b.*\?/i],
  ['update', /\b(fyi|heads up|update|news|just (got|heard|finished)|we('| a)re|good news)\b/i],
]

/** The situation a message is, from its words, or a check-in when nothing matches. */
export function classifySituation(text: string): Situation {
  for (const [situation, re] of RULES) if (re.test(text)) return situation
  return 'checking_in'
}

const domainOf = (address: string | null | undefined) => String(address || '').toLowerCase().split('@')[1]?.replace(/>.*$/, '').trim() || ''

/**
 * Who sent it, as an audience. A text is from a friend or family member; an email
 * from a personal mailbox is too, one from the owner's own work domain is a
 * colleague, anyone else's a formal client. Nothing on the box says who his
 * manager is, so manager situations are only ever generated.
 */
export function audienceFor(message: Received, ownerDomains: Set<string>): Audience {
  if (message.channel === 'imessage') return 'friend_family'
  const domain = domainOf(message.senderAddress)
  if (FREEMAIL.has(domain)) return 'friend_family'
  if (domain && ownerDomains.has(domain)) return 'colleague'
  return 'client'
}

const firstName = (name: string | null | undefined) => {
  const first = String(name || '').replace(/["<].*$/, '').trim().split(/\s+/)[0] || ''
  return /^[\p{L}][\p{L}'-]{0,30}$/u.test(first) ? first : null
}

export const situationRef = (message: Pick<Received, 'channel' | 'ref'>) =>
  createHash('sha256').update(`${message.channel}:${message.ref}`).digest('hex').slice(0, 32)

/**
 * The messages worth a card: one-to-one, from a person, recent, with words in it.
 * `ownerAddresses` are the owner's own email addresses, for his work domain.
 */
export function realSituations(messages: Received[], { now, ownerAddresses = [] }: { now: number; ownerAddresses?: string[] }): RealSituation[] {
  const ownerDomains = new Set(ownerAddresses.map(domainOf).filter((d) => d && !FREEMAIL.has(d)))
  const out: RealSituation[] = []
  const seen = new Set<string>()
  for (const m of messages) {
    // Gmail's snippets come HTML-escaped; a text message is exactly what was typed.
    const raw = String(m?.text || '')
    const text = (m?.channel === 'email' ? decodeEntities(raw) : raw).replace(/\s+/g, ' ').trim()
    if (!m || (m.channel !== 'imessage' && m.channel !== 'email') || m.group) continue
    if (MACHINE_TEXT.test(text)) continue
    if (m.channel === 'imessage' && SHORT_CODE.test(String(m.senderAddress || '').trim())) continue
    if (text.length < 12 || !/[\p{L}]{3}/u.test(text) || /^https?:\/\/\S+$/.test(text)) continue
    if (!Number.isFinite(m.at) || now - m.at > MAX_AGE_MS || m.at > now + 60_000) continue
    if (m.channel === 'email' && (!m.senderAddress || AUTOMATED.test(String(m.senderAddress).split('@')[0] || ''))) continue
    const ref = situationRef(m)
    if (seen.has(ref)) continue
    seen.add(ref)
    out.push({
      channel: m.channel,
      audience: audienceFor(m, ownerDomains),
      situation: classifySituation(text),
      ref,
      text: text.length > 500 ? `${text.slice(0, 499).trimEnd()}…` : text,
      from: firstName(m.senderName),
      at: m.at,
    })
  }
  return out.sort((a, b) => b.at - a.at)
}
