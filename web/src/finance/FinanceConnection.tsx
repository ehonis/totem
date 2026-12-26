import React, { useEffect, useState } from 'react'
import { AuthError } from '../api'
import { Hi, ChevronDownIcon } from '../icons'
import { NAV_ICONS } from '../navIcons'
import { AccountLinks } from './AccountLinks'
import { postFinance, refreshFinance, useFinanceStatus } from './api'
import { needsAttention } from './cashflow'
import type { FinanceStatus } from './types'

function PlaidSettings({ status, onAuthError }: { status: FinanceStatus; onAuthError: () => void }) {
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const linked = status.itemsUsed > 0
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const { clientId, secret, environment } = Object.fromEntries(new FormData(form))
    setSaving(true)
    setError('')
    try {
      await postFinance('settings', { clientId: String(clientId).trim(), secret: String(secret).trim(), environment })
      form.reset()
      setEditing(false)
      refreshFinance()
    } catch (e) {
      if (e instanceof AuthError) return onAuthError()
      setError(e.message)
    } finally { setSaving(false) }
  }

  if (!editing && status.configured) {
    return (
      <>
        <AccountLinks status={status} onAuthError={onAuthError} />
        <div className="money-actions">
          <button className="btn compact" onClick={() => setEditing(true)}>Update Plaid keys</button>
          <a href="/money">Open Money</a>
        </div>
      </>
    )
  }
  return (
    <form className="money-links" onSubmit={save} autoComplete="off">
      <p>
        Get your client ID and secret from the <a href="https://dashboard.plaid.com/developers/keys" target="_blank" rel="noopener noreferrer">Plaid dashboard</a>.
        {linked ? ' Use the same client ID and environment for linked accounts.' : ' For live accounts, use Production on the free trial. Paid plans may incur charges.'}
      </p>
      <label className="catalog-field">
        <span>Environment</span>
        <select name="environment" defaultValue={status.environment} disabled={linked}>
          <option value="sandbox">Sandbox</option>
          <option value="production">Production</option>
        </select>
      </label>
      {linked && <input name="environment" type="hidden" value={status.environment} />}
      <label className="catalog-field">
        <span>Client ID</span>
        <input name="clientId" type="password" required autoComplete="new-password" />
      </label>
      <label className="catalog-field">
        <span>Secret</span>
        <input name="secret" type="password" required autoComplete="new-password" />
      </label>
      <div className="money-actions">
        <button className="btn primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save keys'}</button>
        {editing && <button className="btn" type="button" disabled={saving} onClick={() => setEditing(false)}>Cancel</button>}
      </div>
      {error && <p className="money-warn" role="alert">{error}</p>}
    </form>
  )
}

export function FinanceConnection({ onProblem, reloadKey, onAuthError }: {
  onProblem: (name: string, problem: boolean) => void
  reloadKey: number
  onAuthError: () => void
}) {
  const { data, error, reload } = useFinanceStatus(onAuthError, reloadKey)
  const [expanded, setExpanded] = useState(false)
  const issue = !!error || data?.institutions.some(needsAttention)
  useEffect(() => { if (data || issue) onProblem('Money', !!issue) }, [onProblem, data, issue])
  // Nothing to say while it works; a sandbox is worth knowing about.
  const state = issue ? 'Needs attention' : !data ? 'Checking…' : !data.configured ? 'Not set up' : data.environment === 'sandbox' ? 'Sandbox' : ''
  return (
    <section className={`app-row ${expanded ? 'open' : ''}`}>
      <button className="app-row-head" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
        <span className="connection-icon fallback" style={{ width: 30, height: 30, background: 'var(--accent)', color: 'var(--on-accent)' }}>
          <Hi icon={NAV_ICONS.money} size={17} />
        </span>
        <span className="app-row-title">
          <strong>Money</strong>
          <span>Balances, transactions, debt and investments · read-only through Plaid</span>
        </span>
        {state && <span className={`app-row-chip ${issue ? 'warn' : ''}`}>{state}</span>}
        <Hi icon={ChevronDownIcon} size={16} className={`app-row-caret ${expanded ? 'up' : ''}`} />
      </button>
      {expanded && (
        <div className="app-row-body">
          {error && <div role="alert" className="money-warn">{error} <button className="btn compact" onClick={reload}>Retry</button></div>}
          {data && <PlaidSettings status={data} onAuthError={onAuthError} />}
        </div>
      )}
    </section>
  )
}
