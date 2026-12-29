import React, { useState } from 'react'
import { attachmentUrl, liveAttachmentUrl, useRenewedLinks } from './api'

/**
 * A picture's, video's or voice note's src. It keeps the link it started with, so a
 * renewed one never restarts what is playing, and tries a newer link once when it
 * fails. `failed` is said as a failure to load, never as iCloud, and ends by itself
 * when the links are renewed. A new id starts over: a link card can change its picture.
 */
export function useMediaSrc(id: number) {
  useRenewedLinks()
  const start = () => ({ id, link: attachmentUrl(id), attempt: 0, failed: false })
  const [held, setHeld] = useState(start)
  if (held.id !== id || (held.failed && held.link !== attachmentUrl(id))) setHeld(start())
  const { link, attempt, failed } = held
  // An answer for a picture this no longer shows changes nothing.
  const change = (to: (h: typeof held) => typeof held) => setHeld((h) => (h.id === id ? to(h) : h))
  const onError = async () => {
    const live = await liveAttachmentUrl(id)
    change((h) => (live !== link ? { ...h, link: live } : { ...h, failed: true }))
  }
  const retry = async () => {
    const live = await liveAttachmentUrl(id)
    change((h) => ({ id, link: live, attempt: h.attempt + 1, failed: false }))
  }
  // A changed query makes the browser ask again rather than remember the failure.
  const src = attempt ? `${link}${link.includes('?') ? '&' : '?'}retry=${attempt}` : link
  return { src, failed, onError, retry }
}

/** A picture that renews its own link; `failed` takes its place when it will not load. */
export function Picture({ id, failed, ...img }: { id: number; failed: React.ReactNode } & Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'id' | 'src' | 'onError'>) {
  const media = useMediaSrc(id)
  return media.failed ? <>{failed}</> : <img {...img} src={media.src} onError={media.onError} />
}

/** A video that renews its own link; `failed`, when given, takes its place when it will not load. */
export function Video({ id, failed, ...video }: { id: number; failed?: React.ReactNode } & Omit<React.VideoHTMLAttributes<HTMLVideoElement>, 'id' | 'src' | 'onError'>) {
  const media = useMediaSrc(id)
  return media.failed && failed ? <>{failed}</> : <video {...video} src={media.src} preload="metadata" onError={media.onError} />
}
