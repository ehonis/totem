import React, { useContext, useState } from 'react'
import { AuthError, resolveInboxItem } from '../api'
import { ArrowPathIcon, EyeIcon, EyeSlashIcon, Hi } from '../icons'
import { NAV_ICONS } from '../navIcons'
import type { NavTarget } from '../router'
import { pushError, pushSuccess, pushToast } from '../toast'
import { notifyInboxChanged } from '../useInboxCount'
import { postFinance, useMoney } from './api'
import { Accounts, Credit, Investments } from './Accounts'
import { CashFlow } from './CashFlowSection'
import { AccountName, Amount, day, Headline, Hidden, ShowAll } from './figures'
import { capital, folded, syncNotice } from './cashflow'
import { useHideBalances } from './privacy'
import type { Institution, Money } from './types'
import './money.css'

function Upcoming({ data }: { data: Money }) {
  const [all, setAll] = useState(false)
  // A payment that is due is never folded away.
  const rows = folded(data.upcoming, all, (event) => event.kind === 'payment')
  return (
    <section>
      <div className="money-section-title"><h2>Upcoming</h2><small>Next 30 days</small></div>
      {!data.upcoming.length && <p>No upcoming payments or paydays detected.</p>}
      {rows.map((event, index) => {
        const account = data.accounts.find((a) => a.id === event.accountId)
        const payment = event.kind === 'payment'
        return (
          <div className="money-row" key={index}>
            <div>
              <strong>{day(event.date)} · {payment ? 'Payment due' : event.kind === 'payday' ? 'Expected payday' : 'Likely renewal'}</strong>
              <small>{!payment && event.name + ' · '}<AccountName account={account} /></small>
            </div>
            <div>
              {payment && account?.type === 'credit' && <small>Minimum</small>}
              <Amount value={event.amount == null ? null : Math.abs(event.amount)} plus={event.kind === 'payday'} />
              {event.statement != null && <small>Statement <Amount value={event.statement} /></small>}
            </div>
          </div>
        )
      })}
      <ShowAll total={data.upcoming.length} shown={rows.length} all={all} toggle={() => setAll(!all)} />
    </section>
  )
}

function Subscriptions({ data }: { data: Money }) {
  const [all, setAll] = useState(false)
  // Nor is a charge whose price changed.
  const rows = folded(data.subscriptions, all, (sub) => sub.amount !== sub.previous)
  return (
    <section>
      <h2>Subscriptions</h2>
      {!data.subscriptions.length && <p>No recurring charges detected.</p>}
      {rows.map((sub, index) => (
        <div className="money-row" key={index}>
          <div>
            <strong>{sub.merchant}</strong>
            <small>{capital(sub.cadence)} · <AccountName account={data.accounts.find((a) => a.id === sub.accountId)} /></small>
          </div>
          <div>
            <Amount value={sub.amount} />
            {sub.amount !== sub.previous && <small className="money-warn">Changed from <Amount value={sub.previous} /></small>}
            <small>Expected {day(sub.next)}</small>
          </div>
        </div>
      ))}
      <ShowAll total={data.subscriptions.length} shown={rows.length} all={all} toggle={() => setAll(!all)} />
    </section>
  )
}

function Advisor({ proposals, busy, resolve }: {
  proposals: Money['proposals']
  busy: boolean
  resolve: (item: Money['proposals'][number], action: 'accept' | 'deny') => void
}) {
  const hidden = useContext(Hidden)
  return (
    <section>
      <h2>Advisor</h2>
      {!proposals.length ? <p>No pending proposals.</p>
        : hidden ? <p>Show balances to review proposals.</p>
        : proposals.map((item) => (
          <article className="money-proposal" key={item.id}>
            <strong>{item.title}</strong>
            <p>{item.reasoning}</p>
            {item.amount != null && <strong><Amount value={item.amount} /></strong>}
            {item.fromAccount && <div>From {item.fromAccount}</div>}
            {item.toAccount && <div>To {item.toAccount}</div>}
            {item.link && <a href={item.link} target="_blank" rel="noopener noreferrer">{new URL(item.link).hostname}</a>}
            <small>You carry out accepted actions yourself.</small>
            <div className="money-actions">
              <button type="button" className="btn primary" disabled={busy} onClick={() => resolve(item, 'accept')}>Accept</button>
              <button type="button" className="btn" disabled={busy} onClick={() => resolve(item, 'deny')}>Dismiss</button>
            </div>
          </article>
        ))}
    </section>
  )
}

export default function MoneyView({ onAuthError, onNavigate }: { onAuthError: () => void; onNavigate: (target: NavTarget) => void }) {
  const { data, error, reload } = useMoney(onAuthError)
  const [hidden, hide] = useHideBalances()
  const [busy, setBusy] = useState('')
  const toggle = () => hide(!hidden)
  async function act(action: string, fn: () => Promise<unknown>) {
    setBusy(action)
    try {
      await fn()
      return true
    } catch (e) {
      if (e instanceof AuthError) onAuthError()
      else pushError(e.message)
      return false
    } finally {
      await reload()
      setBusy('')
    }
  }
  const sync = () => act('sync', async () => {
    const result = await postFinance<{ ok: boolean; institutions: Institution[] }>('sync', {})
    const notice = syncNotice(result)
    if (notice) pushToast(notice.message, notice.kind)
    else pushToast('Sync complete.', 'info')
  })

  return (
    <div className="view money-view">
      <header className="view-head">
        <h1><Hi icon={NAV_ICONS.money} size={21} /> Money</h1>
        {data?.configured && (
          <div className="money-actions">
            {data.environment === 'sandbox' && <small>Sandbox</small>}
            <button className="btn compact" onClick={toggle} aria-pressed={hidden}>
              <Hi icon={hidden ? EyeIcon : EyeSlashIcon} size={16} />{hidden ? 'Show balances' : 'Hide balances'}
            </button>
            {!!data.institutions.length && <button className="btn compact" disabled={!!busy} onClick={sync}>
              <Hi icon={ArrowPathIcon} size={16} className={busy === 'sync' ? 'spin' : ''} /> {busy === 'sync' ? 'Syncing…' : 'Sync'}
            </button>}
          </div>
        )}
      </header>
      {error && <div role="alert" className="money-warn">Couldn’t refresh Money. {data && 'Figures may be out of date.'} {error} <button className="btn compact" onClick={reload}>Retry</button></div>}
      {!data && !error && <p>Loading accounts…</p>}
      {data && !data.configured && <>
        <p>Set up Money in Connections to link bank, credit and investment accounts.</p>
        <button className="btn primary" onClick={() => onNavigate({ tab: 'settings', sub: 'connections', hash: 'conn-accounts' })}>Open Connections</button>
      </>}
      {data?.configured && (
        <Hidden.Provider value={hidden}>
          {!!data.accounts.length && <Headline data={data} />}
          {!!data.accounts.length && <CashFlow data={data} />}
          <div className="money-grid">
            <div className="money-column">
              <Accounts data={data} onAuthError={onAuthError} />
              <Investments data={data} />
              <Credit data={data} busy={!!busy} saveScore={(score) => act('score', () => postFinance('score', { score }))} />
            </div>
            <div className="money-column">
              <Upcoming data={data} />
              <Subscriptions data={data} />
              <Advisor proposals={data.proposals} busy={!!busy} resolve={(item, action) => act('proposal', async () => {
                await resolveInboxItem(item.id, action, item.digest)
                notifyInboxChanged()
                pushSuccess(action === 'accept' ? 'Accepted for you to carry out.' : 'Proposal dismissed.')
              })} />
            </div>
          </div>
        </Hidden.Provider>
      )}
    </div>
  )
}
