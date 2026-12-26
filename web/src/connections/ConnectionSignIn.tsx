// The sign-in dialog for a connection: asks the bridge for the app's sign-in page,
// opens it, and waits for the approval that happens there. What each step says is in
// signin.ts. The bridge knows how the sign-in went (approved, refused, expired), so
// the dialog can say so instead of waiting on a tab that already failed.
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AuthError, getSignInStatus, startGatewayOAuth } from '../api'
import { copyText } from '../clipboard'
import { Hi, ArrowPathIcon, CheckIcon, ExclamationTriangleIcon, XMarkIcon } from '../icons'
import { pushSuccess } from '../toast'
import ConnectionIcon from './ConnectionIcon'
import PasteBack from './PasteBack'
import { SIGN_IN_MS, afterPoll, afterSignIn, finishesAlone, pollSignIn, signInCopy, type SignInFailure, type SignInPhase } from './signin'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), summary'

interface ConnectionSignInProps {
  id: string
  name: string
  /** It works already; this renews the sign-in. */
  again?: boolean
  /** The gateway's reading of every server, or null while they are being checked. */
  gateway?: Parameters<typeof afterSignIn>[1]
  mcpOff?: boolean
  /** The sign-in landed: read the gateway again. */
  onSignedIn: () => void
  onClose: () => void
  onAuthError: () => void
}

interface Step { phase: SignInPhase; failure?: SignInFailure; message?: string; authUrl?: string; alone?: boolean; returns?: boolean; ownClient?: boolean; redirectUri?: string }

export default function ConnectionSignIn({ id, name, again, gateway, mcpOff, onSignedIn, onClose, onAuthError }: ConnectionSignInProps) {
  const [step, setStep] = useState<Step>({ phase: 'starting' })
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [uncopied, setUncopied] = useState(false)  // the browser refused to copy, so the link is shown to select
  const box = useRef<HTMLDivElement>(null)
  const attempt = useRef(0)
  const byHand = useRef(false)  // the service refused the public address on its own page
  const [opener] = useState(() => document.activeElement as HTMLElement | null)  // read before the dialog takes focus
  const { phase } = step

  const start = useCallback(async (creds?: { clientId: string; clientSecret: string }) => {
    const mine = ++attempt.current
    setUncopied(false)
    setStep({ phase: 'starting' })
    try {
      const r = await startGatewayOAuth(id, { ...creds, ...(byHand.current ? { redirect: 'localhost' } : {}) })
      if (mine !== attempt.current) return
      if (r.ok) {
        window.open(r.authUrl, '_blank', 'noopener,noreferrer')
        setStep({ phase: 'waiting', authUrl: r.authUrl, alone: finishesAlone(r, window.location.host), returns: r.returns === true, ownClient: r.ownClient })
      } else if (r.code === 'needs-client-credentials') setStep({ phase: 'credentials', redirectUri: r.redirectUri })
      else setStep({ phase: 'failed', failure: 'start', message: r.message })
    } catch (e: any) {
      if (mine !== attempt.current) return
      if (e instanceof AuthError) onAuthError()
      else setStep({ phase: 'failed', failure: 'start', message: e?.message })
    }
  }, [id, onAuthError])

  // Closing cancels: a reply that arrives later opens no page.
  useEffect(() => { void start(); return () => { attempt.current++ } }, [start])

  useEffect(() => {
    if (phase !== 'waiting') return
    let alive = true
    const since = Date.now()
    const poll = pollSignIn({
      ms: 2000,
      visible: () => document.visibilityState === 'visible',
      ask: async () => {
        try {
          const next = afterPoll(await getSignInStatus(id))
          if (!alive) return 'stop'
          if (next.phase === 'waiting') return 'again'
          if (next.phase === 'done') onSignedIn()
          setStep(next)
          return 'stop'
        } catch (e) {
          if (!alive) return 'stop'
          if (e instanceof AuthError) { onAuthError(); return 'stop' }
          if (Date.now() - since < SIGN_IN_MS) return 'again'
          setStep({ phase: 'failed', failure: 'expired' })
          return 'stop'
        }
      },
    })
    // Coming back from the sign-in page: say how it went at once.
    window.addEventListener('focus', poll.wake)
    document.addEventListener('visibilitychange', poll.wake)
    return () => { alive = false; poll.stop(); window.removeEventListener('focus', poll.wake); document.removeEventListener('visibilitychange', poll.wake) }
  }, [phase, id, onSignedIn, onAuthError])

  // Focus follows the step: its main control, or the dialog itself while there is none.
  useLayoutEffect(() => {
    const main = box.current?.querySelector<HTMLElement>('[data-signin-main]')
    ;(main || box.current)?.focus({ preventScroll: true })
  }, [phase])

  // On closing, focus goes back to the button that opened it. That button is gone once
  // the app is signed in, and the row's own head takes it.
  const finished = useRef(false)
  finished.current = phase === 'done'
  useLayoutEffect(() => () => {
    const row = document.querySelector<HTMLElement>(`[data-conn-row="${CSS.escape(id)}"]`)
    if (!finished.current && opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true })
    else row?.focus()  // a catalog app just added sits in another section: bring it into view
  }, [id, opener])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', onKey, true); document.body.style.overflow = prev }
  }, [onClose])

  // Keep Tab in this dialog, not in the Settings dialog it is drawn over.
  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !box.current) return
    e.stopPropagation()
    const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.tagName === 'SUMMARY' || !x.closest('details:not([open])'))
    if (!items.length) return
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (e.shiftKey ? at <= 0 : at === items.length - 1) { e.preventDefault(); items[e.shiftKey ? items.length - 1 : 0].focus() }
  }

  async function copy(text: string, what: string) {
    if (await copyText(text)) pushSuccess(what)
    else setUncopied(true)
  }

  const words = signInCopy({
    phase, name, again, failure: step.failure, message: step.message, mcpOff, paste: !step.alone, ...afterSignIn(id, gateway),
  })
  const pressedBackdrop = useRef(false)

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(e) => { pressedBackdrop.current = e.target === e.currentTarget }}
      onClick={(e) => { if (pressedBackdrop.current && e.target === e.currentTarget) onClose() }}
    >
      <div ref={box} className="signin" role="dialog" aria-modal="true" aria-labelledby="signin-title" aria-describedby="signin-text" tabIndex={-1} onKeyDown={trapTab}>
        <button type="button" className="icon-btn small signin-close" onClick={onClose} aria-label="Close" title="Close (Esc)">
          <Hi icon={XMarkIcon} size={16} />
        </button>
        <div className="signin-logo">
          <ConnectionIcon id={id} name={name} size={56} />
          {(phase === 'done' || phase === 'failed') && (
            <div className={`signin-mark ${phase}`} aria-hidden="true"><Hi icon={phase === 'done' ? CheckIcon : ExclamationTriangleIcon} size={13} strokeWidth={2.4} /></div>
          )}
        </div>
        <div className="signin-text" aria-live="polite">
          <h2 id="signin-title">{words.title}</h2>
          <p id="signin-text">{words.body}</p>
        </div>

        {phase === 'starting' && <div className="signin-busy" aria-hidden="true"><Hi icon={ArrowPathIcon} size={18} className="spin" /></div>}

        {phase === 'credentials' && (
          <form className="signin-form" onSubmit={(e) => { e.preventDefault(); void start({ clientId: clientId.trim(), clientSecret: clientSecret.trim() }) }}>
            <div className="signin-redirect">
              <span id="signin-redirect">Redirect address to give {name}</span>
              <div>
                <code aria-labelledby="signin-redirect">{step.redirectUri}</code>
                <button type="button" className="btn compact" onClick={() => copy(step.redirectUri || '', 'Address copied')}>Copy</button>
              </div>
            </div>
            <label className="catalog-field"><span>Client ID</span><input data-signin-main value={clientId} autoComplete="off" spellCheck={false} onChange={(e) => setClientId(e.target.value)} /></label>
            <label className="catalog-field"><span>Client secret, if it gave you one</span><input type="password" autoComplete="off" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} /></label>
            <button type="submit" className="btn primary signin-main" disabled={!clientId.trim()}>Continue</button>
          </form>
        )}

        {phase === 'waiting' && (
          <>
            <div className="signin-actions">
              <button type="button" data-signin-main className="btn primary signin-main" onClick={() => window.open(step.authUrl, '_blank', 'noopener,noreferrer')}>Open sign-in page</button>
              <button type="button" className="btn" onClick={() => copy(step.authUrl || '', 'Link copied')}>Copy link</button>
            </div>
            {uncopied && <input className="signin-link" readOnly value={step.authUrl} aria-label={`Sign-in link for ${name}`} onFocus={(e) => e.currentTarget.select()} />}
            <p className="signin-waiting"><Hi icon={ArrowPathIcon} size={14} className="spin" />Waiting for your approval</p>
            <div className="signin-paste">
              <PasteBack kind="mcp" id={id} folded={step.alone} returns={step.returns} onAuthError={onAuthError} onDone={() => { onSignedIn(); setStep({ phase: 'done' }) }}>
                {step.returns && !step.ownClient && (
                  <p className="signin-hint">Did {name} refuse Totem’s address instead? <button type="button" className="link-btn inline" onClick={() => { byHand.current = true; void start() }}>Sign in without it</button></p>
                )}
              </PasteBack>
            </div>
          </>
        )}

        {phase === 'failed' && (
          <div className="signin-actions"><button type="button" data-signin-main className="btn primary signin-main" onClick={() => start()}>Try again</button></div>
        )}
        {phase === 'done' && (
          <div className="signin-actions"><button type="button" data-signin-main className="btn primary signin-main" onClick={onClose}>Done</button></div>
        )}
      </div>
    </div>
  )
}
