import React, { useState } from 'react'
import { TI } from './ui'
import { IconAlarm, IconChevronDown, IconChevronUp } from './icons'
import { wakeBody, wakeHeading } from './waits'
import type { ChatMessage } from './types'

// The message a finished wait posted to wake the chat (chat/waits.ts): Totem's words to
// the agent, not the owner's, so a notice in the log, as T3 Code draws a wake, opening to
// what the check reported (wakeBody), not the instructions Totem gave the agent.
export default function WakeMark({ m }: { m: ChatMessage }) {
  const [open, setOpen] = useState(false)
  if (!m.wake) return null
  const body = wakeBody(m.content)
  return (
    <div className={`vc-wake ${m.wake.outcome}`} data-land={`msg:${m.id}`}>
      <button type="button" className="vc-wake-head" onClick={() => setOpen((v) => !v)} aria-expanded={open} title={new Date(m.createdAt).toLocaleString()}>
        <TI icon={IconAlarm} size={14} />
        <span className="vc-wake-label">{wakeHeading(m.wake)}</span>
        <TI icon={open ? IconChevronUp : IconChevronDown} size={13} />
      </button>
      {open && body && <pre className="vc-wake-body">{body}</pre>}
    </div>
  )
}
