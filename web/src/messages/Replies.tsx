import React, { useEffect, useState } from 'react'
import { AuthError } from '../api'
import { getReplies, type ChatParticipant, type Message } from './api'
import { PersonAvatar } from './Avatar'
import { dividerTime, firstName, isImage } from './format'
import { IconX } from './icons'
import { Picture } from './Picture'

// "N Replies" under a message opens its reply thread, as Messages does: the
// original, then every reply to it, in a sheet over the conversation.

export default function Replies({ chatId, original, people, isGroup, onClose, onAuthError }: {
  chatId: number
  original: Message
  people: ChatParticipant[]
  isGroup: boolean
  onClose: () => void
  onAuthError: () => void
}) {
  const [items, setItems] = useState<Message[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    getReplies(chatId, original.guid!)
      .then((page) => { if (live) setItems(page.messages) })
      .catch((e) => { if (e instanceof AuthError) onAuthError(); else if (live) setError(e instanceof Error ? e.message : String(e)) })
    return () => { live = false }
  }, [chatId, original.guid, onAuthError])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() } }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [onClose])
  const count = items ? items.length - 1 : original.replyCount || 0
  return (
    <div className="msgs-sheet-scrim" onClick={onClose}>
      <aside className="msgs-sheet" role="dialog" aria-modal="true" aria-label="Replies" onClick={(e) => e.stopPropagation()}>
        <header className="msgs-sheet-head">
          <strong>{count} {count === 1 ? 'Reply' : 'Replies'}</strong>
          <button type="button" className="msgs-icon-btn" onClick={onClose} aria-label="Close replies"><IconX size={19} stroke={1.8} aria-hidden /></button>
        </header>
        <div className="msgs-sheet-body">
          {error && <p className="msgs-inline-error" role="alert">{error}</p>}
          {!items && !error && <p className="msgs-list-note">Loading replies…</p>}
          {items?.map((m, i) => (
            <div key={m.id} className={`msgs-reply-row ${m.fromMe ? 'mine' : 'theirs'} ${i === 0 ? 'is-original' : ''}`}>
              {!m.fromMe && isGroup && <PersonAvatar name={m.senderName} handle={m.sender} photo={people.find((p) => p.handle === m.sender)?.photo} size={24} />}
              <div className="msgs-reply-body">
                <span className="msgs-reply-meta">{m.fromMe ? 'You' : firstName(m.senderName || m.sender)} · {dividerTime(m.at)}</span>
                {m.attachments.filter((a) => isImage(a) && !a.missing).slice(0, 1).map((a) => <Picture key={a.id} id={a.id} className="msgs-reply-img" alt="" failed={<div className="msgs-missing"><span>This photo didn’t load</span></div>} />)}
                {m.text && <div className="msgs-bubble">{m.text}</div>}
              </div>
            </div>
          ))}
        </div>
        <p className="msgs-sheet-foot">To reply inside this thread, use your iPhone or Mac. A message sent from Totem goes to the conversation.</p>
      </aside>
    </div>
  )
}
