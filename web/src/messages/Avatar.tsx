import React, { useEffect, useState } from 'react'
import { avatarUrl, groupPhotoUrl, useRenewedLinks, type ChatSummary, type ChatParticipant } from './api'
import { initials } from './format'
import { IconUser } from './icons'

// Pictures as Messages draws them: the photo on their card in Contacts, else the
// one they share through iMessage, else initials on Apple's grey gradient (a
// silhouette for a bare number), and for a group its own photo, else two
// members' pictures overlapping.

interface PersonProps {
  name: string | null | undefined
  handle?: string | null
  photo?: boolean
  size?: number
  className?: string
}

/** A picture that failed falls back to initials until its link changes (each is signed for a day at most). */
function usePhoto(src: string) {
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [src])
  return { src, broken, onError: () => setBroken(true) }
}

export function PersonAvatar({ name, handle, photo, size = 40, className = '' }: PersonProps) {
  useRenewedLinks()
  const { src, broken, onError } = usePhoto(photo && handle ? avatarUrl(handle) : '')
  const label = String(name || handle || '')
  const style = { width: size, height: size, fontSize: Math.round(size * 0.4) }
  if (src && !broken) {
    return <img className={`msgs-avatar is-photo ${className}`} style={style} src={src} alt="" loading="lazy" onError={onError} aria-hidden />
  }
  const mark = initials(label)
  return (
    <span className={`msgs-avatar ${className}`} style={style} aria-hidden>
      {mark === '#' ? <IconUser size={Math.round(size * 0.56)} stroke={1.8} /> : mark}
    </span>
  )
}

export function ChatAvatar({ chat, size = 40 }: { chat: Pick<ChatSummary, 'id' | 'title' | 'isGroup' | 'photo' | 'participants'>; size?: number }) {
  useRenewedLinks()
  const { src, broken, onError } = usePhoto(chat.isGroup && chat.photo ? groupPhotoUrl(chat.id) : '')
  if (!chat.isGroup) {
    const p: ChatParticipant | undefined = chat.participants[0]
    return <PersonAvatar name={p?.name || chat.title} handle={p?.handle} photo={!!p?.photo} size={size} />
  }
  if (src && !broken) {
    return <img className="msgs-avatar is-photo" style={{ width: size, height: size }} src={src} alt="" loading="lazy" onError={onError} aria-hidden />
  }
  // Members with a picture first, so the cluster shows faces where it can.
  const members = [...chat.participants].sort((a, b) => Number(!!b.photo) - Number(!!a.photo)).slice(0, 2)
  const small = Math.round(size * 0.64)
  return (
    <span className="msgs-avatar-cluster" style={{ width: size, height: size }} aria-hidden>
      {members.map((p, i) => (
        <PersonAvatar key={p.handle} name={p.name || p.handle} handle={p.handle} photo={!!p.photo} size={small} className={i === 0 ? 'is-back' : 'is-front'} />
      ))}
    </span>
  )
}
