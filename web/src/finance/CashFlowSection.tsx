import React, { useContext, useState } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, Hi } from '../icons'
import { intervals, useCashFlow } from './useCashFlow'
import { accountLabel, cashflow, showStale, type Flow } from './cashflow'
import { AccountName, Amount, Fold, Hidden, day } from './figures'
import type { Money, Transaction } from './types'

function Spending({ rows, title }: { rows: Flow[]; title: string }) {
  const hidden = useContext(Hidden)
  const [showAll, setShowAll] = useState(false)
  const expenses = rows.filter((row) => row.spending > 0)
  if (!expenses.length) return null
  return (
    <div>
      <h3>{title}</h3>
      {(showAll ? expenses : expenses.slice(0, 5)).map((row) => (
        <div key={row.name} className="money-rank">
          <div><span>{row.name}</span><Amount value={row.spending} /></div>
          {!hidden && <div className="money-track"><span style={{ width: row.spending / expenses[0].spending * 100 + '%' }} /></div>}
        </div>
      ))}
      {expenses.length > 5 && <button type="button" className="link-btn" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show less' : `Show all ${expenses.length}`}</button>}
    </div>
  )
}

function Transactions({ rows, accounts }: { rows: Transaction[]; accounts: Money['accounts'] }) {
  const [limit, setLimit] = useState(20)
  const [accountId, setAccountId] = useState('')
  const filter = accounts.some(a => a.id === accountId) ? accountId : ''
  const selected = filter ? rows.filter((tx) => tx.accountId === filter) : rows
  return (
    <Fold title={`Transactions (${rows.length})`}>
      <select aria-label="Filter transactions by account" value={filter} onChange={(event) => { setAccountId(event.target.value); setLimit(20) }}>
        <option value="">All accounts</option>
        {accounts.map((account) => <option key={account.id} value={account.id}>{accountLabel(account)}{showStale(account) && ' · Stale'}</option>)}
      </select>
      {selected.slice(0, limit).map((tx) => (
        <div className="money-row" key={tx.id}>
          <div>
            {tx.merchant}
            <small>{day(tx.date)} · {tx.category} · <AccountName account={accounts.find((a) => a.id === tx.accountId)} /></small>
          </div>
          <div>
            <Amount value={-tx.amount || 0} currency={tx.currency} plus />
            {tx.pending && <small>Pending</small>}
          </div>
        </div>
      ))}
      {!selected.length && <p>{filter ? 'No transactions for this account.' : 'No transactions in this period.'}</p>}
      {selected.length > limit && <button className="btn compact" onClick={() => setLimit(limit + 20)}>Show more</button>}
    </Fold>
  )
}

function FlowPlot({ model }: { model: ReturnType<typeof useCashFlow> }) {
  const { chart, chosen, choose, style } = model
  if (!chart) return <p>No posted cash flow in this range.</p>
  const { ticks, points } = chart
  const lines = style === 'Lines'
  return (
    <div className="money-plot" role="group" aria-label="Money in and out">
      <div className="money-axis" aria-hidden="true">
        {ticks.map(tick => <span key={tick}>{tick}</span>)}
      </div>
      <div className="money-series">
        <div className="money-guides" aria-hidden="true">
          {ticks.map(tick => <div key={tick} />)}
        </div>
        {lines && (
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {(['income', 'spending'] as const).map(field => (
              <polyline key={field} className={field} fill="none" stroke="currentColor" strokeWidth="2.5"
                strokeLinejoin="round" vectorEffect="non-scaling-stroke"
                points={points.map(p => p.x + ',' + (100 - p[field])).join(' ')} />
            ))}
          </svg>
        )}
        {points.map(p => (
          <button key={p.key} aria-pressed={chosen.key === p.key} onClick={() => choose(p.key)}>
            <span className="money-tick" aria-hidden="true">{p.tick}</span>
            {(['income', 'spending'] as const).map(field => (
              <span key={field} className={field}>
                {lines ? <span className="money-dot" style={{ bottom: p[field] + '%' }} />
                  : <span className="money-bar" style={{ height: p[field] + '%' }} />}
              </span>
            ))}
            <span className="money-tip" style={{ left: p.x < 34 ? 0 : undefined, right: p.x > 66 ? 0 : undefined }}>
              <strong>{p.label}</strong>
              {p.flow ? <>
                <span>In <Amount value={p.flow.income} /></span>
                <span>Out <Amount value={p.flow.spending} /></span>
                <span>Net <Amount value={p.flow.net} plus /></span>
              </> : 'No posted cash flow'}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function CashFlow({ data }: { data: Money }) {
  const hidden = useContext(Hidden)
  const model = useCashFlow(data.transactions)
  const { interval, changeInterval, style, setStyle, periods, chosen, choose, rows, older, newer } = model
  const { key, flow } = chosen
  return (
    <section className="money-flow">
      <div className="money-section-title">
        <div className="money-actions">
          <h2>Cash flow</h2>
          <div className="money-period">
            <button className="icon-btn" aria-label="Previous period" disabled={!older} onClick={() => choose(older)}>
              <Hi icon={ChevronLeftIcon} size={16} />
            </button>
            <select value={key} onChange={event => choose(event.target.value)} aria-label={'Cash flow ' + interval}>
              {periods.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
            <button className="icon-btn" aria-label="Next period" disabled={!newer} onClick={() => choose(newer)}>
              <Hi icon={ChevronRightIcon} size={16} />
            </button>
          </div>
        </div>
        <div className="money-actions">
          <div className="money-switch" role="group" aria-label="Group cash flow by">
            {intervals.map(({ value, label }) => (
              <button key={value} className="seg" aria-pressed={interval === value} onClick={() => changeInterval(value)}>{label}</button>
            ))}
          </div>
          {!hidden && model.chart && <div className="money-switch" role="group" aria-label="Chart style">
            {(['Bars', 'Lines'] as const).map(value => (
              <button key={value} className="seg" aria-pressed={style === value} onClick={() => setStyle(value)}>{value}</button>
            ))}
          </div>}
        </div>
      </div>
      <dl className="money-stats money-flow-stats" aria-live="polite">
        <div><dt><i className="income" />Money in</dt><dd><Amount value={flow?.income ?? null} /></dd></div>
        <div><dt><i className="spending" />Money out</dt><dd><Amount value={flow?.spending ?? null} /></dd></div>
        <div><dt>Net</dt><dd><Amount value={flow?.net ?? null} plus /></dd></div>
      </dl>
      {!hidden && <FlowPlot model={model} />}
      {!flow && model.chart && <p>No posted cash flow for this {interval}.</p>}
      <small>{interval === 'year' && 'Yearly totals may be incomplete when account history is limited. '}Posted USD only. Inflows include refunds. Excludes transfers and investments.</small>
      <Fold title="Spending by category and merchant" hidden={!flow?.spending}>
        {!!flow?.spending && (
          <div className="money-spending" key={key}>
            <Spending title="Spending by category" rows={cashflow(rows, 'category')} />
            <Spending title="Top merchants" rows={cashflow(rows, 'merchant')} />
          </div>
        )}
      </Fold>
      {!!data.transactions.length && <Transactions rows={rows} accounts={data.accounts} />}
    </section>
  )
}
