// A connection's logo, everywhere the Connections pane draws one: the owner's own pick
// first, then a bundled full-colour logo, a brand mark (marks.gen.ts), or its first
// letter on a colour that never changes for that id.
import React from 'react'
import { THREAD_ICONS } from '../chat/threadIcons.gen'
import { TI } from '../chat/ui'
import { useConnectionIcon } from './icons'
import { letterHue, markInk } from './ink'
import { MARKS } from './marks.gen'
import { displayName } from './names'
import googleCalendarIcon from '../assets/connection-icons/google-calendar.svg'
import plaudIcon from '../assets/connection-icons/plaud.png'
import slackIcon from '../assets/connection-icons/slack.svg'
import canvaIcon from '../assets/connection-icons/canva.svg'

// Multi-tone logos simple-icons doesn't carry, or brands it has dropped on request.
const LOGOS: Record<string, string> = { 'google-calendar': googleCalendarIcon, plaud: plaudIcon, slack: slackIcon, canva: canvaIcon }

interface ConnectionIconProps {
  id: string
  name?: string
  size?: number
  /** Its own logo, ignoring the owner's pick (the picker's first choice). */
  own?: boolean
}

export default function ConnectionIcon({ id, name, size = 30, own = false }: ConnectionIconProps) {
  const pick = useConnectionIcon(id)
  const picked = own ? undefined : pick
  const pickedIcon = !picked?.imageUrl && picked?.icon ? THREAD_ICONS[picked.icon] : null
  const src = picked?.imageUrl || (!pickedIcon ? LOGOS[id] : undefined)
  const mark = !src && !pickedIcon ? MARKS[id] : null
  const inner = Math.round(size * 0.66)
  const letter = !src && !mark
  return (
    <span
      className={`connection-icon${letter ? ' fallback' : ''}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.43), ...(letter ? { background: `hsl(${letterHue(id)} 55% 45%)`, color: '#fff' } : {}) }}
      aria-hidden="true"
    >
      {pickedIcon ? <TI icon={pickedIcon} size={Math.round(size * 0.6)} />
        : src ? <img src={src} alt="" style={{ width: inner, height: inner }} />
          : mark ? <svg viewBox="0 0 24 24" fill={markInk(mark.hex)} width={inner} height={inner}><path d={mark.path} /></svg>
            : displayName(name, id).slice(0, 1).toUpperCase() || '?'}
    </span>
  )
}
