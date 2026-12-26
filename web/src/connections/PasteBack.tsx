// The paste box: a sign-in whose last page the browser could not open is finished from
// that page's address, which carries what the bridge needs. `folded` is for one that
// should finish by itself, where it is only the way out.
import React, { useEffect, useRef, useState } from 'react'
import { AuthError, finishSignIn, type SignInKind } from '../api'
import { PASTE_LABEL } from './signin'

interface PasteBackProps {
  kind: SignInKind
  /** The server, or the Google account's label. */
  id: string
  folded?: boolean
  /** The last page is on Totem's public address, not a localhost one. */
  returns?: boolean
  onDone: () => void
  onAuthError: () => void
  /** Another way out, shown under the box while it is folded away. */
  children?: React.ReactNode
}

export default function PasteBack({ kind, id, folded, returns, onDone, onAuthError, children }: PasteBackProps) {
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  async function finish(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setProblem('')
    try {
      const r = await finishSignIn(kind, id, address)
      if (!alive.current) return
      if (r.ok) onDone()
      else setProblem(r.message)
    } catch (e: any) {
      if (!alive.current) return
      if (e instanceof AuthError) onAuthError()
      else setProblem(e?.message || 'Totem didn’t answer. Try again.')
    } finally { if (alive.current) setBusy(false) }
  }

  const form = (
    <form className="paste-back" onSubmit={finish}>
      <label className="catalog-field">
        <span>{PASTE_LABEL}</span>
        <input value={address} autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder={returns ? 'https://…' : 'http://localhost…'} onChange={(e) => setAddress(e.target.value)} />
      </label>
      <button type="submit" className="btn" disabled={busy || !address.trim()}>{busy ? 'Finishing…' : 'Finish'}</button>
      {problem && <p className="paste-back-problem" role="alert">{problem}</p>}
    </form>
  )
  if (!folded) return form
  return <details className="paste-back-more"><summary>The last page didn’t open?</summary>{form}{children}</details>
}
