import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileDialog } from '../chat/ArtifactPanel'
import { downloadUrl } from '../downloads'
import { Hi, DocumentIcon } from '../icons'
import { attachmentUrl, type LinkCard as LinkCardData, type MessageAttachment } from './api'
import { fileSize, isImage, isVideo } from './format'
import { IconChevronLeft, IconChevronRight, IconCloudDownload, IconDownload, IconPlayerPauseFilled, IconPlayerPlayFilled, IconX } from './icons'

export const isAudio = (a: MessageAttachment) => !!a.mime && a.mime.startsWith('audio/')

/** A photo the Mac has not downloaded from iCloud yet: say so instead of a broken image. */
function NotDownloaded({ a }: { a: MessageAttachment }) {
  const kind = isImage(a) ? 'Photo' : isVideo(a) ? 'Video' : 'File'
  return (
    <div className="msgs-missing" title="Messages in iCloud keeps this on the server until the Mac opens it">
      <IconCloudDownload size={20} stroke={1.6} aria-hidden />
      <span>{kind} in iCloud</span>
      <small>Open the chat in Messages on the Mac to download it</small>
    </div>
  )
}

/** One message's attachments: photos as a tile or a grid, then everything else. */
export function Attachments({ items, onOpenImage, onLoad }: { items: MessageAttachment[]; onOpenImage: (id: number) => void; onLoad: () => void }) {
  const images = items.filter((a) => isImage(a) && !a.missing && !a.sticker)
  const rest = items.filter((a) => !images.includes(a))
  return (
    <>
      {images.length === 1 && <ImageTile a={images[0]} onOpen={onOpenImage} onLoad={onLoad} />}
      {images.length > 1 && (
        <div className={`msgs-grid n${Math.min(images.length, 4)}`}>
          {images.slice(0, 4).map((a, i) => (
            <button type="button" key={a.id} className="msgs-grid-cell" onClick={() => onOpenImage(a.id)} aria-label={`Open photo ${i + 1} of ${images.length}`}>
              <img src={attachmentUrl(a.id)} alt="" loading="lazy" onLoad={onLoad} />
              {i === 3 && images.length > 4 && <span className="msgs-grid-more">+{images.length - 4}</span>}
            </button>
          ))}
        </div>
      )}
      {rest.map((a) => {
        if (a.missing) return <NotDownloaded key={a.id} a={a} />
        if (a.sticker && isImage(a)) return <img key={a.id} className="msgs-sticker" src={attachmentUrl(a.id)} alt="Sticker" onLoad={onLoad} />
        if (isVideo(a)) return <video key={a.id} className="msgs-video" src={attachmentUrl(a.id)} controls preload="metadata" onLoadedMetadata={onLoad} />
        if (isAudio(a)) return <VoiceNote key={a.id} a={a} />
        return <FileCard key={a.id} a={a} />
      })}
    </>
  )
}

function ImageTile({ a, onOpen, onLoad }: { a: MessageAttachment; onOpen: (id: number) => void; onLoad: () => void }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <NotDownloaded a={{ ...a, missing: true }} />
  return (
    <button type="button" className="msgs-photo" onClick={() => onOpen(a.id)} aria-label={`Open ${a.name || 'photo'}`}>
      <img src={attachmentUrl(a.id)} alt={a.name || 'Photo'} loading="lazy" onLoad={onLoad} onError={() => setFailed(true)} />
    </button>
  )
}

function FileCard({ a }: { a: MessageAttachment }) {
  const url = attachmentUrl(a.id)
  const [preview, setPreview] = useState(false)
  const name = a.name || 'Attachment'
  return (
    <div className="msgs-file">
      <button type="button" className="msgs-file-open" onClick={() => setPreview(true)}>
        <span className="msgs-file-icon"><Hi icon={DocumentIcon} size={20} /></span>
        <span className="msgs-file-text">
          <span className="msgs-file-name">{name}</span>
          <span className="msgs-file-size">{[(a.name || '').split('.').pop()?.toUpperCase(), fileSize(a.bytes)].filter(Boolean).join(' · ')}</span>
        </span>
      </button>
      <a href={downloadUrl(url)} download={name} aria-label={`Download ${name}`}><IconDownload size={18} /></a>
      {preview && createPortal(
        <FileDialog file={{ uploadId: String(a.id), name, url, mime: a.mime || '', size: a.bytes }} onClose={() => setPreview(false)} />,
        document.body,
      )}
    </div>
  )
}

const mmss = (s: number) => (Number.isFinite(s) && s > 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00')

/** A voice message: play/pause, a seekable bar, and the time left. */
export function VoiceNote({ a }: { a: MessageAttachment }) {
  const audio = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [error, setError] = useState(false)
  const toggle = () => {
    const el = audio.current
    if (!el) return
    if (el.paused) el.play().catch(() => setError(true))
    else el.pause()
  }
  const seek = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = audio.current
    if (!el || !duration) return
    const box = e.currentTarget.getBoundingClientRect()
    el.currentTime = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * duration
  }
  const pct = duration ? (time / duration) * 100 : 0
  return (
    <div className={`msgs-voice ${error ? 'is-error' : ''}`}>
      <button type="button" className="msgs-voice-play" onClick={toggle} aria-label={playing ? 'Pause voice message' : 'Play voice message'} disabled={error}>
        {playing ? <IconPlayerPauseFilled size={15} aria-hidden /> : <IconPlayerPlayFilled size={15} aria-hidden />}
      </button>
      <div className="msgs-voice-bar" onPointerDown={seek} role="slider" aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)} tabIndex={-1}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <span className="msgs-voice-time">{error ? 'Can’t play' : mmss(playing || time ? duration - time : duration)}</span>
      <audio
        ref={audio} src={attachmentUrl(a.id)} preload="metadata"
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onEnded={() => { setPlaying(false); setTime(0) }}
        onError={() => setError(true)}
      />
    </div>
  )
}

/** A link preview from what Messages already fetched (chat.db); Totem never fetches the page. */
export function LinkCard({ link, onLoad }: { link: LinkCardData; onLoad: () => void }) {
  const [imgOk, setImgOk] = useState(true)
  const [iconOk, setIconOk] = useState(true)
  const host = (() => { try { return new URL(link.url).hostname.replace(/^www\./, '') } catch { return link.url } })()
  const hero = link.imageId && imgOk
  return (
    <a className={`msgs-link ${hero ? 'has-hero' : ''}`} href={link.url} target="_blank" rel="noreferrer noopener">
      {hero && <img className="msgs-link-hero" src={attachmentUrl(link.imageId!)} alt="" loading="lazy" onLoad={onLoad} onError={() => setImgOk(false)} />}
      <span className="msgs-link-body">
        {!hero && link.iconId && iconOk && <img className="msgs-link-icon" src={attachmentUrl(link.iconId)} alt="" onError={() => setIconOk(false)} />}
        <span className="msgs-link-text">
          <span className="msgs-link-title">{link.title || host}</span>
          <span className="msgs-link-site">{link.site && link.site !== host ? `${link.site} · ${host}` : host}</span>
        </span>
      </span>
    </a>
  )
}

/** Every photo in the loaded thread, one at a time, with arrows and Esc. */
export function Lightbox({ ids, index, onIndex, onClose }: { ids: number[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() }
      if (e.key === 'ArrowLeft' && index > 0) { e.preventDefault(); onIndex(index - 1) }
      if (e.key === 'ArrowRight' && index < ids.length - 1) { e.preventDefault(); onIndex(index + 1) }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [index, ids.length, onClose, onIndex])
  const id = ids[index]
  if (id === undefined) return null
  const src = attachmentUrl(id)
  return createPortal(
    <div className="msgs-lightbox" role="dialog" aria-label="Photo" onClick={onClose}>
      <img src={src} alt="" onClick={(e) => e.stopPropagation()} />
      <div className="msgs-lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <span>{ids.length > 1 ? `${index + 1} of ${ids.length}` : ''}</span>
        <a href={downloadUrl(src)} className="msgs-lightbox-btn" aria-label="Download"><IconDownload size={18} aria-hidden /></a>
        <button type="button" ref={closeRef} className="msgs-lightbox-btn" onClick={onClose} aria-label="Close"><IconX size={18} aria-hidden /></button>
      </div>
      {index > 0 && <button type="button" className="msgs-lightbox-nav is-prev" onClick={(e) => { e.stopPropagation(); onIndex(index - 1) }} aria-label="Previous photo"><IconChevronLeft size={26} aria-hidden /></button>}
      {index < ids.length - 1 && <button type="button" className="msgs-lightbox-nav is-next" onClick={(e) => { e.stopPropagation(); onIndex(index + 1) }} aria-label="Next photo"><IconChevronRight size={26} aria-hidden /></button>}
    </div>,
    document.body,
  )
}
