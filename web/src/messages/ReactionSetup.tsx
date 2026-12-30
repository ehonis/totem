import React, { useEffect, useRef, useState } from 'react'
import { AuthError } from '../api'
import { inDesktopApp } from '../links'
import { getScreenStatus, screenEnabled } from '../screen/api'
import { getAppleStatus, setupReactions, type ReactionStatus } from './api'
import { IconX } from './icons'

// Setting up reactions: Totem installs its helper app on the Mac, and he switches
// it on there, which macOS lets nobody do for him. The sheet watches for that.

const POLL_MS = 4000

export default function ReactionSetup({ initial, narrow, onReady, onClose, onAuthError }: {
  initial?: ReactionStatus
  /** A phone, where the Screen page does not open. */
  narrow: boolean
  /** The helper is allowed: the page reads its status again. */
  onReady: () => void
  onClose: () => void
  onAuthError: () => void
}) {
  const [now, setNow] = useState<ReactionStatus | undefined>(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [screen, setScreen] = useState(false)
  const ready = !!now?.available
  const installed = ready || now?.step === 'allow' || now?.step === 'waiting'
  const done = useRef(onReady)
  done.current = onReady
  const closeBtn = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    closeBtn.current?.focus()
    let live = true
    // The desktop app has one window, so opening Screen there would close this sheet.
    if (!inDesktopApp()) getScreenStatus().then((s) => { if (live) setScreen(screenEnabled(s) && s.viewer?.state === 'ready') }).catch(() => {})
    return () => { live = false }
  }, [])
  useEffect(() => { if (ready) done.current() }, [ready])
  // Asked on opening (what the page knew may be old) and then until it is ready, since
  // he turns it on somewhere else. Nothing changes by itself while it waits on Install.
  useEffect(() => {
    if (ready || busy) return
    let timer: ReturnType<typeof setTimeout>
    let live = true
    const ask = async () => {
      try {
        const next = (await getAppleStatus(true)).reactions
        if (live && next && !next.checking) setNow(next)
        if (next?.step === 'install' || next?.step === 'update') return
      } catch (e) {
        if (e instanceof AuthError) { if (live) onAuthError(); return }
      }
      if (live) timer = setTimeout(ask, POLL_MS)
    }
    void ask()
    return () => { live = false; clearTimeout(timer) }
  }, [ready, busy, onAuthError])
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() } }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [onClose])

  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      setNow(await setupReactions())
    } catch (e) {
      if (e instanceof AuthError) { onAuthError(); return }
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="msgs-sheet-scrim" onClick={onClose}>
      <aside className="msgs-sheet" role="dialog" aria-modal="true" aria-label="Set up reactions" onClick={(e) => e.stopPropagation()}>
        <header className="msgs-sheet-head">
          <strong>Set up reactions</strong>
          <button ref={closeBtn} type="button" className="msgs-icon-btn" onClick={onClose} aria-label="Close"><IconX size={19} stroke={1.8} aria-hidden /></button>
        </header>
        <div className="msgs-sheet-body msgs-setup">
          {ready ? (
            <p role="status"><strong>Reactions are ready.</strong> Hover a message, or press and hold it, and pick one.</p>
          ) : (
            <>
              <p>Apple gives other apps no way to react, so Totem uses a small helper on the Mac that presses the button in Messages.</p>
              <ol>
                <li className={installed ? 'is-done' : ''}>
                  <strong>{now?.step === 'update' ? 'Update the helper' : 'Install the helper'}</strong>
                  {installed
                    ? <span>Installed.</span>
                    : <button type="button" className="btn primary" onClick={run} disabled={busy}>{busy ? 'Installing…' : now?.step === 'update' ? 'Update' : 'Install'}</button>}
                </li>
                <li>
                  <strong>Allow it on the Mac</strong>
                  <span>The Mac asks whether Totem may control Totem Tapback, and whether Totem Tapback may control System Events. Allow both.</span>
                  <span>Then turn on Totem Tapback in System Settings → Privacy &amp; Security → Accessibility (macOS 27 calls it Device Control and Data Access). If it is already on but this page keeps waiting, turn it off and on. If it isn’t listed, press + and pick it from the Applications folder in your home folder.</span>
                  {installed && (
                    <span className="msgs-setup-acts">
                      {screen && !narrow && <a className="btn" href="/screen" target="_blank" rel="noreferrer">Open the Mac’s screen</a>}
                      <button type="button" className="btn" onClick={run} disabled={busy}>{busy ? 'Opening…' : 'Open that setting on the Mac'}</button>
                    </span>
                  )}
                  {installed && <span role="status" className="msgs-setup-wait">{now?.step === 'waiting' ? now.reason : 'Waiting for it to be turned on…'}</span>}
                </li>
              </ol>
              {error && <p className="msgs-inline-error" role="alert">{error}</p>}
            </>
          )}
          <p className="msgs-setup-note">Totem sends the six classic reactions, on any message but an older reply, and read receipts when you ask for one. Reacting marks the conversation as read in Messages too. Messages comes to the front on the Mac for a moment each time.</p>
        </div>
      </aside>
    </div>
  )
}
