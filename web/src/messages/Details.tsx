import React, { useEffect, useState } from 'react'
import { AuthError } from '../api'
import { attachmentUrl, getShared, useRenewedLinks, type ChatSummary, type SharedItems } from './api'
import { ChatAvatar, PersonAvatar } from './Avatar'
import { displayTitle, formatHandle, listTime } from './format'
import { IconCloudDownload, IconCopy, IconLink, IconPhoto, IconX } from './icons'
import { Lightbox } from './Media'
import { Picture, Video } from './Picture'

// A conversation's details, as Messages' info pane: who is in it (with their
// numbers to copy), the photos and videos it has shared, and its links.

const couldNotLoad = <span className="msgs-grid-failed">Couldn’t load</span>

export default function Details({ chat, narrow, onClose, onAuthError }: {
  chat: ChatSummary
  narrow: boolean
  onClose: () => void
  onAuthError: () => void
}) {
  useRenewedLinks()
  const [shared, setShared] = useState<SharedItems | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [photo, setPhoto] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    getShared(chat.id)
      .then((s) => { if (live) setShared(s) })
      .catch((e) => { if (e instanceof AuthError) onAuthError(); else if (live) setError(e instanceof Error ? e.message : String(e)) })
    return () => { live = false }
  }, [chat.id, onAuthError])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && photo === null) { e.preventDefault(); onClose() } }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [onClose, photo])
  const images = (shared?.media || []).filter((m) => m.mime?.startsWith('image/') && !m.missing).map((m) => m.id)
  return (
    <aside className={`msgs-details ${narrow ? 'is-sheet' : ''}`} aria-label="Details">
      <header className="msgs-sheet-head">
        <strong>Details</strong>
        <button type="button" className="msgs-icon-btn" onClick={onClose} aria-label="Close details"><IconX size={19} stroke={1.8} aria-hidden /></button>
      </header>
      <div className="msgs-sheet-body">
        <div className="msgs-details-top">
          <ChatAvatar chat={chat} size={72} />
          <strong>{displayTitle(chat.title)}</strong>
          <span className="muted">{chat.service === 'SMS' ? 'Text Message' : 'iMessage'}{chat.isGroup ? ` · ${chat.participants.length} people` : ''}</span>
        </div>
        <h3 className="msgs-section">{chat.isGroup ? 'People' : 'Contact'}</h3>
        <ul className="msgs-people">
          {chat.participants.map((p) => (
            <li key={p.handle}>
              <PersonAvatar name={p.name || p.handle} handle={p.handle} photo={p.photo} size={34} />
              <span className="msgs-people-text"><span>{p.name || formatHandle(p.handle)}</span>{p.name && <span className="muted">{formatHandle(p.handle)}</span>}</span>
              <button type="button" className="msgs-icon-btn" onClick={() => { void navigator.clipboard?.writeText(p.handle) }} aria-label={`Copy ${formatHandle(p.handle)}`} title="Copy number or address">
                <IconCopy size={16} stroke={1.7} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
        <h3 className="msgs-section"><IconPhoto size={14} stroke={1.8} aria-hidden /> Photos</h3>
        {error && <p className="msgs-inline-error" role="alert">{error}</p>}
        {!shared && !error && <p className="msgs-list-note">Loading…</p>}
        {shared && !shared.media.length && <p className="msgs-details-none">No photos yet.</p>}
        {shared && shared.media.length > 0 && (
          <div className="msgs-shared-grid">
            {shared.media.slice(0, 30).map((m) => (
              m.missing
                ? <span key={m.id} className="msgs-shared-missing" title="In iCloud: open it in Messages on the Mac to download it"><IconCloudDownload size={18} stroke={1.6} aria-hidden /></span>
                : m.mime?.startsWith('video/') && m.preview
                ? <span key={m.id} className="msgs-shared-still" title="Video in iCloud: open it in Messages on the Mac to play it"><Picture id={m.id} alt="Video in iCloud" loading="lazy" failed={couldNotLoad} /><IconCloudDownload size={14} stroke={1.8} aria-hidden /></span>
                : m.mime?.startsWith('image/')
                ? <button type="button" key={m.id} onClick={() => setPhoto(images.indexOf(m.id))} aria-label={`Photo, ${listTime(m.at)}`}><Picture id={m.id} alt="" loading="lazy" failed={couldNotLoad} /></button>
                : <a key={m.id} href={attachmentUrl(m.id)} target="_blank" rel="noreferrer" aria-label="Video"><Video id={m.id} muted failed={couldNotLoad} /></a>
            ))}
          </div>
        )}
        <h3 className="msgs-section"><IconLink size={14} stroke={1.8} aria-hidden /> Links</h3>
        {shared && !shared.links.length && <p className="msgs-details-none">No links yet.</p>}
        <ul className="msgs-links">
          {shared?.links.map((l) => (
            <li key={l.messageId}>
              <a href={l.url} target="_blank" rel="noreferrer noopener">
                <span>{l.title || l.url}</span>
                <span className="muted">{[l.site, listTime(l.at)].filter(Boolean).join(' · ')}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
      {photo !== null && photo >= 0 && <Lightbox ids={images} index={photo} onIndex={setPhoto} onClose={() => setPhoto(null)} />}
    </aside>
  )
}
