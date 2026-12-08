import React, { useState } from 'react'
import { avatarUrl, groupPhotoUrl, type ChatSummary, type ChatParticipant } from './api'
import { initials } from './format'
import { IconUser } from './icons'

// Pictures as Messages draws them: the contact's photo from Contacts, else
// initials on Apple's grey gradient (a silhouette for a bare number), and for a
// group its own photo, else two members' pictures overlapping.

interface PersonProps {
  name: string | null | undefined
  handle?: string | null
  photo?: boolean
  size?: number
  className?: string
}

export function PersonAvatar({ name, handle, photo, size = 40, className = '' }: PersonProps) {
  const [broken, setBroken] = useState(false)
  const label = String(name || handle || '')
  const style = { width: size, height: size, fontSize: Math.round(size * 0.4) }
  if (photo && handle && !broken) {
    return <img className={`msgs-avatar is-photo ${className}`} style={style} src={avatarUrl(handle)} alt="" loading="lazy" onError={() => setBroken(true)} aria-hidden />
  }
  const mark = initials(label)
  return (
    <span className={`msgs-avatar ${className}`} style={style} aria-hidden>
      {mark === '#' ? <IconUser size={Math.round(size * 0.56)} stroke={1.8} /> : mark}
    </span>
  )
}

export function ChatAvatar({ chat, size = 40 }: { chat: Pick<ChatSummary, 'id' | 'title' | 'isGroup' | 'photo' | 'participants'>; size?: number }) {
  const [broken, setBroken] = useState(false)
  if (!chat.isGroup) {
    const p: ChatParticipant | undefined = chat.participants[0]
    return <PersonAvatar name={p?.name || chat.title} handle={p?.handle} photo={!!p?.photo} size={size} />
  }
  if (chat.photo && !broken) {
    return <img className="msgs-avatar is-photo" style={{ width: size, height: size }} src={groupPhotoUrl(chat.id)} alt="" loading="lazy" onError={() => setBroken(true)} aria-hidden />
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

export default ChatAvatar
