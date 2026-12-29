import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AuthError } from '../api'
import { Hi, ArrowUpIcon, XMarkIcon } from '../icons'
import { findContacts, sendMessage, type ChatSummary } from './api'
import { ChatAvatar, PersonAvatar } from './Avatar'
import { displayTitle, formatHandle, listTime } from './format'
import { IconChevronLeft } from './icons'
import { isSendKey, useAutosize } from './Composer'

// A new message, as Messages starts one: type a name, number or email. A
// conversation you already have (a group too) comes first and opens with its
// history; otherwise pick one of a contact's numbers or addresses.

type Option =
  | { kind: 'chat'; chat: ChatSummary }
  | { kind: 'handle'; name: string; value: string; label: string; photo?: boolean }

/** A contact's numbers and addresses as pickable rows. */
function handleOptions(contacts: Awaited<ReturnType<typeof findContacts>>): Option[] {
  const out: Option[] = []
  for (const c of contacts) {
    for (const p of c.phones) out.push({ kind: 'handle', name: c.name, value: p.number, label: p.label || 'phone', photo: c.photo })
    for (const e of c.emails) out.push({ kind: 'handle', name: c.name, value: e.address, label: e.label || 'email', photo: c.photo })
  }
  return out
}

const digits = (s: string) => s.replace(/\D/g, '')

function matchingChats(chats: ChatSummary[], q: string): ChatSummary[] {
  const t = q.trim().toLowerCase()
  if (!t) return chats.slice(0, 6)
  const d = digits(t)
  return chats.filter((c) => c.title.toLowerCase().includes(t)
    || c.participants.some((p) => (p.name || '').toLowerCase().includes(t) || (d.length >= 3 && digits(p.handle).includes(d)) || p.handle.toLowerCase().includes(t)))
    .slice(0, 6)
}

interface Props {
  chats: ChatSummary[]
  narrow: boolean
  onSent: (chatId: number | null) => void
  onOpenChat: (chatId: number) => void
  onCancel: () => void
  onAuthError: () => void
}

export default function NewMessage({ chats, narrow, onSent, onOpenChat, onCancel, onAuthError }: Props) {
  const [to, setTo] = useState('')
  const [picked, setPicked] = useState<{ name: string; value: string } | null>(null)
  const [contactOptions, setContactOptions] = useState<Option[]>([])
  const [highlight, setHighlight] = useState(0)
  const [showOptions, setShowOptions] = useState(true)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const toRef = useRef<HTMLInputElement>(null)
  const textRef = useAutosize(text)

  useEffect(() => { toRef.current?.focus() }, [])

  // Look people up as the owner types, unless a recipient is picked.
  useEffect(() => {
    const q = to.trim()
    if (picked || q.length < 2) { setContactOptions([]); return }
    let live = true
    const t = setTimeout(() => {
      findContacts(q)
        .then((list) => { if (live) setContactOptions(handleOptions(list)) })
        .catch((e) => { if (e instanceof AuthError) onAuthError(); else if (live) setContactOptions([]) })
    }, 180)
    return () => { live = false; clearTimeout(t) }
  }, [to, picked, onAuthError])

  const options: Option[] = useMemo(() => {
    if (picked) return []
    const convos = matchingChats(chats, to).map((chat) => ({ kind: 'chat' as const, chat }))
    // A one-to-one chat already covers that person's handle; don't list it twice.
    const covered = new Set(convos.flatMap((o) => (o.chat.isGroup ? [] : o.chat.participants.map((p) => digits(p.handle).slice(-10) || p.handle.toLowerCase()))))
    const people = contactOptions.filter((o) => o.kind === 'handle' && !covered.has(digits(o.value).slice(-10) || o.value.toLowerCase()))
    return [...convos, ...people].slice(0, 10)
  }, [chats, to, contactOptions, picked])
  useEffect(() => { setHighlight(0) }, [options.length, to])

  const pick = (o: Option) => {
    if (o.kind === 'chat') { onOpenChat(o.chat.id); return }
    setTo(o.value)
    setPicked({ name: o.name, value: o.value })
    setShowOptions(false)
    textRef.current?.focus()
  }

  const onToKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const open = showOptions && options.length > 0
    if (e.key === 'ArrowDown' && open) { e.preventDefault(); setHighlight((h) => (h + 1) % options.length) }
    else if (e.key === 'ArrowUp' && open) { e.preventDefault(); setHighlight((h) => (h - 1 + options.length) % options.length) }
    else if (e.key === 'Enter') {
      e.preventDefault()
      if (open && to.trim()) pick(options[highlight])
      else textRef.current?.focus()
    } else if (e.key === 'Escape') {
      if (open) setShowOptions(false)
      else onCancel()
    }
  }

  // A picked contact, or something typed that is plainly a number or an address.
  const recipient = picked ? picked.value : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.trim()) || /^\+?[\d\s().-]{7,}$/.test(to.trim()) ? to.trim() : ''
  const send = async () => {
    const body = text.trim()
    if (!recipient || !body || sending) return
    setSending(true)
    setError(null)
    setNote(null)
    try {
      const out = await sendMessage({ to: recipient, text: body })
      setText('')
      if (out.chatId !== null && out.chatId !== undefined) onSent(out.chatId)
      else {
        setNote('Sent. The conversation appears in the list once Messages records it.')
        onSent(null)
      }
    } catch (e) {
      if (e instanceof AuthError) { onAuthError(); return }
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSending(false)
    }
  }

  const listOpen = showOptions && options.length > 0 && !picked
  return (
    <div className="msgs-thread msgs-new">
      <header className="msgs-thread-head">
        {narrow && (
          <button type="button" className="msgs-icon-btn msgs-back" onClick={onCancel} aria-label="Back to conversations">
            <IconChevronLeft size={24} stroke={2} aria-hidden />
          </button>
        )}
        <div className="msgs-thread-title"><strong>New Message</strong></div>
        {!narrow && (
          <button type="button" className="msgs-icon-btn" onClick={onCancel} aria-label="Cancel new message" title="Cancel (Esc)">
            <Hi icon={XMarkIcon} size={20} />
          </button>
        )}
      </header>
      <div className="msgs-to">
        <label htmlFor="msgs-to-input">To:</label>
        {picked ? (
          <span className="msgs-to-chip">
            {picked.name} <span className="muted">{formatHandle(picked.value)}</span>
            <button type="button" onClick={() => { setPicked(null); setTo(''); setShowOptions(true); setTimeout(() => toRef.current?.focus(), 0) }} aria-label="Remove recipient">
              <Hi icon={XMarkIcon} size={13} />
            </button>
          </span>
        ) : (
          <input
            id="msgs-to-input"
            ref={toRef}
            value={to}
            autoComplete="off"
            placeholder="Name, phone number or email"
            role="combobox"
            aria-expanded={listOpen}
            aria-controls="msgs-to-options"
            aria-activedescendant={listOpen ? `msgs-opt-${highlight}` : undefined}
            onChange={(e) => { setTo(e.target.value); setShowOptions(true) }}
            onFocus={() => setShowOptions(true)}
            onKeyDown={onToKey}
          />
        )}
      </div>
      <div className="msgs-scroll">
        {listOpen ? (
          <ul className="msgs-to-options" id="msgs-to-options" role="listbox" aria-label="Recipients">
            {!to.trim() && <li className="msgs-to-heading" role="presentation">Recent</li>}
            {options.map((o, i) => (
              <li key={o.kind === 'chat' ? `c${o.chat.id}` : `h${o.value}`} id={`msgs-opt-${i}`} role="option" aria-selected={i === highlight}>
                <button
                  type="button" className={i === highlight ? 'on' : ''}
                  onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)} onMouseEnter={() => setHighlight(i)}
                >
                  {o.kind === 'chat' ? <ChatAvatar chat={o.chat} size={34} /> : <PersonAvatar name={o.name} handle={o.value} photo={o.photo} size={34} />}
                  <span className="msgs-to-opt-text">
                    <span>{o.kind === 'chat' ? displayTitle(o.chat.title) : o.name}</span>
                    <span className="muted">
                      {o.kind === 'chat'
                        ? (o.chat.isGroup ? `Group · ${o.chat.participants.length} people` : `${formatHandle(o.chat.participants[0]?.handle || o.chat.identifier)} · ${listTime(o.chat.last?.at)}`)
                        : `${o.label} · ${formatHandle(o.value)}`}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="msgs-log">{note && <p className="msgs-list-note">{note}</p>}</div>
        )}
      </div>
      <div className="msgs-compose">
        {error && <p className="msgs-send-error" role="alert">{error}</p>}
        <div className="msgs-compose-box">
          <textarea
            ref={textRef}
            rows={1}
            value={text}
            readOnly={sending}
            placeholder={recipient ? 'Message' : 'Choose who to send to first'}
            aria-label="Message"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (isSendKey(e)) { e.preventDefault(); send() } }}
          />
          <button type="button" className="msgs-send" onClick={send} disabled={sending || !text.trim() || !recipient} aria-label={sending ? 'Sending' : 'Send'}>
            {sending ? <span className="msgs-send-spin" aria-hidden /> : <Hi icon={ArrowUpIcon} size={17} strokeWidth={2.4} />}
          </button>
        </div>
      </div>
    </div>
  )
}
