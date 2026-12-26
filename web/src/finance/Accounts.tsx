import React, { useContext, useState } from 'react'
import { AccountLinks, syncTime } from './AccountLinks'
import { delayedReading, allocation, capital, creditSummary, creditUsage, accountLabel, showStale, updatedAgo } from './cashflow'
import { AccountName, Amount, Fold, Hidden, day } from './figures'
import type { Money } from './types'

const GROUPS = { depository: 'Cash', credit: 'Credit cards', loan: 'Loans', investment: 'Investments', other: 'Other' }

export function Accounts({ data, onAuthError }: { data: Money; onAuthError: () => void }) {
  const [manage, setManage] = useState(!data.accounts.length || data.institutions.some((i) => !!i.error))
  return (
    <section>
      <div className="money-section-title">
        <h2>Accounts</h2>
        <button className="btn compact" aria-expanded={manage} onClick={() => setManage(!manage)}>{manage ? 'Close' : 'Link or relink'}</button>
      </div>
      {manage && <AccountLinks status={data} onAuthError={onAuthError} />}
      {Object.entries(GROUPS).map(([type, title]) => {
        const accounts = data.accounts.filter((a) => a.type === type)
        if (!accounts.length) return null
        return (
          <div className="money-group" key={type}>
            <h3>{title}</h3>
            {accounts.map((account) => {
              const institution = data.institutions.find((i) => i.id === account.institutionId)
              const issue = account.stale && institution?.error
              const debt = data.liabilities.find((l) => l.accountId === account.id)
              return (
                <div className="money-row" key={account.id}>
                  <div>
                    <strong><AccountName account={account} /></strong>
                    <small>{institution?.name}<span className="money-synced">{updatedAgo(account.lastSync) ?? syncTime(account.lastSync)}</span></small>
                    {(issue || showStale(account)) && !manage && <small className="money-warn">{issue || delayedReading}</small>}
                    {debt && <small>
                      {debt.apr != null && <span>{debt.apr}% APR · </span>}
                      {debt.due ? 'Due ' + day(debt.due, true) : 'Due date unavailable'}
                      {debt.minimum != null && <> · Minimum <Amount value={debt.minimum} currency={account.currency} /></>}
                      {debt.statement != null && <> · Statement <Amount value={debt.statement} currency={account.currency} /></>}
                    </small>}
                  </div>
                  <div>
                    <strong><Amount value={account.current} currency={account.currency} /></strong>
                    {account.available != null && <small><Amount value={account.available} currency={account.currency} /> available</small>}
                  </div>
                </div>
              )
            })}
          </div>
        )
      })}
    </section>
  )
}

export function Credit({ data, saveScore, busy }: { data: Money; saveScore: (score: number) => Promise<boolean>; busy: boolean }) {
  const hidden = useContext(Hidden)
  const { cards, measured, label } = creditSummary(data)
  const { percent } = creditUsage(measured)
  const utilization = (value: number | null) => hidden || value == null ? '—' : value.toFixed(1) + '%'
  const scores = [...data.scores].sort((a, b) => b.date.localeCompare(a.date))
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    if (await saveScore(Number(new FormData(form).get('score')))) form.reset()
  }
  return (
    <section>
      <h2>Credit</h2>
      {!!cards.length && <div className="money-row">
        <strong>{label}</strong>
        <strong>{utilization(percent)}</strong>
      </div>}
      {measured.length < cards.length && <small>Requires a USD limit and a balance from the last 24 hours. Delayed cards also need a confirmed account selection.</small>}
      {cards.map((account) => {
        const usage = creditUsage([account])
        return (
          <div key={account.id} className="money-row">
            <div>
              <AccountName account={account} />
              <small><Amount value={account.current} currency={account.currency} /> of <Amount value={account.limit} currency={account.currency} /></small>
            </div>
            <div>{utilization(usage.percent)}</div>
          </div>
        )
      })}
      <h3>Credit score</h3>
      {hidden ? <small>Show balances to edit your score.</small> : (
        <>
          {!!scores.length && <Fold title={<>{scores[0].score} · {day(scores[0].date, true)}</>}>
            {scores.slice(1).map(({ date, score }) => <div className="money-row" key={date}><span>{day(date, true)}</span><strong>{score}</strong></div>)}
            {scores.length === 1 && <small>First entry</small>}
          </Fold>}
          <form onSubmit={submit} className="money-actions">
            <input name="score" type="number" placeholder="300–850" aria-label="Today's credit score" min="300" max="850" step="1" required />
            <button className="btn" disabled={busy}>Save score</button>
          </form>
        </>
      )}
    </section>
  )
}

export function Investments({ data }: { data: Money }) {
  const hidden = useContext(Hidden)
  const assets = allocation(data.holdings)
  const total = assets.reduce((sum, row) => sum + row.value, 0)
  const accounts = data.accounts.filter((a) => a.type === 'investment' || data.holdings.some((h) => h.accountId === a.id))
  return (
    <section>
      <h2>Investments</h2>
      {!accounts.length && <p>Link an investment account to see holdings.</p>}
      {!!assets.length && <>
        <h3>Allocation of USD holdings</h3>
        <dl className="money-stats">
          {assets.map(({ name, value }) => (
            <div key={name}>
              <dt>{capital(name)}</dt>
              <dd>{total > 0 && !hidden ? (value / total * 100).toFixed(1) + '%' : <Amount value={value} />}</dd>
            </div>
          ))}
        </dl>
      </>}
      {accounts.map((account) => {
        const rows = data.holdings.filter((holding) => holding.accountId === account.id)
        return (
          <Fold key={account.id} title={<>{accountLabel(account)} · {rows.length} {rows.length === 1 ? 'holding' : 'holdings'}{showStale(account) && <span className="money-warn"> · Stale</span>}</>}>
            {!rows.length && <p>Holdings unavailable.</p>}
            {rows.map((holding, index) => (
              <div className="money-row" key={index}>
                <div>
                  {holding.security}
                  <small>{[holding.ticker, capital(holding.allocation)].filter(Boolean).join(' · ')}{!hidden && holding.quantity != null && <> · {holding.quantity.toLocaleString(undefined, { maximumFractionDigits: 8 })} units</>}</small>
                </div>
                <div>
                  <Amount value={holding.value} currency={holding.currency} />
                  {holding.costBasis != null && <small>Cost <Amount value={holding.costBasis} currency={holding.currency} /></small>}
                </div>
              </div>
            ))}
          </Fold>
        )
      })}
      {!!data.contributions.length && <>
        <h3>Contributions this year</h3>
        <small>Detected deposits against base limits. HSA assumes self-only coverage.</small>
        {data.contributions.map((plan) => (
          <div className="money-row" key={plan.name}>
            <strong>{plan.name}</strong>
            <span><Amount value={plan.amount} />{plan.limit == null ? ' · Limit unavailable' : <> of <Amount value={plan.limit} /></>}</span>
          </div>
        ))}
      </>}
    </section>
  )
}
