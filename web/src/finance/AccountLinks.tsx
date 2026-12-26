import { delayedReading, needsAttention, updatedAgo } from './cashflow'
import React, { useEffect, useState } from 'react'
import { ApiError, AuthError } from '../api'
import { Hi, ArrowTopRightOnSquareIcon } from '../icons'
import { dateKey } from '../todos/format'
import { postFinance, refreshFinance } from './api'
import type { FinanceStatus, LinkKind } from './types'

type Session = { url: string; id: string }

export function syncTime(iso: string | null, label = 'Updated') {
  if (!iso) return 'Never synced'
  if (!Number.isFinite(Date.parse(iso))) return 'Date unavailable'
  const date = new Date(iso)
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const day = dateKey(date) === dateKey(new Date())
    ? 'today'
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  return `${label} ${day}, ${time}`
}

export function AccountLinks({ status, onAuthError }: { status: FinanceStatus; onAuthError: () => void }) {
  const [kind, setKind] = useState<LinkKind>('bank')
  const [starting, setStarting] = useState(false)
  const [session, setSession] = useState<Session | null>(null)
  const [error, setError] = useState('')
  const production = status.environment === 'production'
  const full = production && status.itemsUsed >= 10
  const busy = starting || !!session

  async function archive(institutionId: string, archived: boolean) {
    setStarting(true)
    setError('')
    try {
      await postFinance('settings', { institutionId, archived })
      refreshFinance()
    } catch (e) {
      if (e instanceof AuthError) return onAuthError()
      setError(e.message)
    } finally {
      setStarting(false)
    }
  }

  async function start(request: { kind: LinkKind } | { institutionId: string }) {
    setStarting(true)
    setError('')
    try {
      setSession(await postFinance<Session>('link', request))
    } catch (e) {
      if (e instanceof AuthError) return onAuthError()
      setError(e.message)
    } finally {
      setStarting(false)
    }
  }

  useEffect(() => {
    if (!session) return
    let active = true
    let timer: number
    let failures = 0
    async function check() {
      try {
        const result = await postFinance<{ pending: boolean }>('finish', { id: session.id })
        if (!active) return
        failures = 0
        if (result.pending) {
          timer = window.setTimeout(check, 4000)
          return
        }
        setSession(null)
        refreshFinance()
      } catch (e) {
        if (!active) return
        if ((!(e instanceof ApiError) || e.status >= 500) && ++failures <= 3) {
          timer = window.setTimeout(check, 4000)
          return
        }
        setSession(null)
        if (e instanceof AuthError) return onAuthError()
        setError(e.message)
        refreshFinance()
      }
    }
    timer = window.setTimeout(check, 4000)
    return () => { active = false; window.clearTimeout(timer) }
  }, [session, onAuthError])

  return (
    <div className="money-links">
      {status.institutions.map((inst) => (
        <div className="money-row" key={inst.id}>
          <div>
            <strong>{inst.name}</strong>
            <small>{inst.balanceAsOf ? updatedAgo(inst.balanceAsOf) ?? syncTime(inst.balanceAsOf) : syncTime(inst.lastSync, 'Synced')}</small>
            {needsAttention(inst) && <small className="money-warn">{inst.error || delayedReading}</small>}
          </div>
          <div className="money-actions">
            <button type="button" className="btn compact" disabled={busy} onClick={() => start({ institutionId: inst.id })}>Relink</button>
            <button type="button" className="btn compact" disabled={busy} onClick={() => archive(inst.id, true)}>Archive</button>
          </div>
        </div>
      ))}
      {status.archived?.map(inst => (
        <div className="money-row" key={inst.id}>
          <span>{inst.name} · Archived</span>
          <button type="button" className="btn compact" disabled={busy} onClick={() => archive(inst.id, false)}>Restore</button>
        </div>
      ))}
      {status.itemsUsed > 0 && <small>Archive pauses sync and excludes this login from Money. You can restore it here.</small>}
      <p>{production
        ? `This app has used ${status.itemsUsed} of 10 lifetime links on Plaid’s free trial. Relink to repair an existing connection. Paid plans may incur charges.`
        : status.institutions.length ? 'Sandbox uses test accounts.'
          : 'Linking a test account locks this installation to Sandbox. For live accounts, switch to Production before linking.'}</p>
      {session ? (
        <div className="money-actions">
          <a href={session.url} className="btn primary" target="_blank" rel="noopener noreferrer">
            Continue to Plaid <Hi icon={ArrowTopRightOnSquareIcon} size={15} />
          </a>
          <button type="button" className="btn" onClick={() => setSession(null)}>Stop waiting</button>
          <small role="status">Waiting for sign-in…</small>
        </div>
      ) : full ? <p>All production links are in use. You can still relink an existing institution.</p> : (
        <div className="money-actions">
          <select aria-label="Account type" value={kind} onChange={(e) => setKind(e.target.value as LinkKind)} disabled={busy}>
            <option value="bank">Bank</option>
            <option value="card">Credit card</option>
            <option value="investment">Investment or HSA</option>
            <option value="loan">Loan</option>
          </select>
          <button type="button" className="btn primary" disabled={busy} onClick={() => start({ kind })}>{starting ? 'Starting…' : 'Link account'}</button>
        </div>
      )}
      {error && <p role="alert" className="money-warn">{error}</p>}
    </div>
  )
}
