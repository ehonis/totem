import React, { useEffect, useState } from 'react'
import { useChat, actOnWait } from './store'
import { TI } from './ui'
import { IconHourglass } from './icons'
import { checkable, waitNext } from './waits'
import type { ChatWait } from './types'

// What the chat's agent is waiting for (chat/waits.ts), over the composer, as T3 Code shows
// a thread waiting on a command or a pull request: what, when it is next checked, and the
// owner's Check now, Wake now and Stop waiting. Gone once the wait wakes the chat.
const NONE: ChatWait[] = []

export default function WaitsBar({ threadId }: { threadId: string | null }) {
  const waits = useChat((s) => (threadId ? s.threads.find((t) => t.id === threadId)?.waits || NONE : NONE))
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    if (!waits.length) return
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [waits.length])
  if (!threadId || !waits.length) return null
  const act = (w: ChatWait, action: 'check' | 'wake' | 'cancel') => {
    setBusy(`${w.id}:${action}`)
    actOnWait(threadId, w.id, action).finally(() => setBusy(null))
  }
  return (
    <>
      {waits.map((w) => {
        const next = waitNext(w, now)
        return (
          <div key={w.id} className="vc-needs vc-waiting-bar" role="status" title={`${w.describe}${w.lastError ? `\nLast check failed: ${w.lastError}` : ''}`}>
            <TI icon={IconHourglass} size={17} />
            <span className="vc-needs-text">
              <b><span className="vc-needs-long">Waiting on</span><span className="vc-needs-short">Waiting</span></b>
              <span className="vc-waiting-label">{w.label}</span>
              {(next || w.lastError) && <span className="vc-waiting-next"><span className="vc-waiting-sep">{'\u00a0· '}</span>{[w.lastError && 'last check failed', next].filter(Boolean).join(' · ')}</span>}
            </span>
            <span className="vc-waiting-actions">
            {checkable(w) && <button type="button" className="vc-btn sm ghost" disabled={!!busy} onClick={() => act(w, 'check')} title="Check it now">Check now</button>}
            {!w.waking && <button type="button" className="vc-btn sm ghost" disabled={!!busy} onClick={() => act(w, 'wake')} title="Wake the chat now, as if the wait were over">Wake now</button>}
            <button type="button" className="vc-btn sm ghost" disabled={!!busy} onClick={() => act(w, 'cancel')} title="Stop waiting; the chat is not woken">Stop waiting</button>
            </span>
          </div>
        )
      })}
    </>
  )
}
