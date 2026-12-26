import React, { createContext, useContext } from 'react'
import { ChevronRightIcon, Hi } from '../icons'
import { parseDateKey } from '../todos/format'
import { accountLabel, freshnessMessage, headlineAge, showStale, subtotal, trendPoints } from './cashflow'
import type { Account, Money } from './types'

export const Hidden = createContext(false)
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export function Amount({ value, currency = 'USD', plus = false }: { value: number | null; currency?: string; plus?: boolean }) {
  const hidden = useContext(Hidden)
  if (value == null) return <span aria-label="Unavailable">—</span>
  // Blur a placeholder, keeping the actual value out of selection, hover and accessibility text.
  if (hidden) return <span className="money-mask" aria-label="Hidden">••••••</span>
  const label = currency === 'USD' ? usd.format(value) : `${value.toLocaleString()} ${currency}`
  return <span>{plus && value > 0 ? '+' : ''}{label}</span>
}

export function day(date: string, year = false) {
  return parseDateKey(date)?.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: year ? 'numeric' : undefined })
}

export function AccountName({ account }: { account?: Account }) {
  if (!account) return null
  return <>{accountLabel(account)}{showStale(account) && <span className="money-warn"> · Stale</span>}</>
}

/** A section's row that opens: the chevron turns with it. */
export function Fold({ title, children, ...rest }: { title: React.ReactNode; children: React.ReactNode } & Omit<React.DetailsHTMLAttributes<HTMLDetailsElement>, 'title'>) {
  return <details className="money-details" {...rest}><summary><Hi icon={ChevronRightIcon} size={14} /><span>{title}</span></summary>{children}</details>
}

/** The button under a list that `folded` shortened; nothing when every row is drawn. */
export function ShowAll({ total, shown, all, toggle }: { total: number; shown: number; all: boolean; toggle: () => void }) {
  if (!all && shown === total) return null
  return <button type="button" className="link-btn money-more" aria-expanded={all} onClick={toggle}>{all ? 'Show less' : `Show all ${total}`}</button>
}

function Trend({ points }: { points: Money['snapshots'] }) {
  const first = points[0]
  const last = points[points.length - 1]
  return (
    <figure className="money-trend">
      <svg role="img" aria-label={`Daily net worth from ${usd.format(first.netWorth)} to ${usd.format(last.netWorth)}`} viewBox="0 0 500 84" preserveAspectRatio="none">
        <polyline points={trendPoints(points)} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      <figcaption>
        <span>{day(first.date, true)}</span>
        <strong><Amount value={last.netWorth - first.netWorth} plus /></strong>
        <span>{day(last.date, true)}</span>
      </figcaption>
    </figure>
  )
}

export function Headline({ data }: { data: Money }) {
  const { totals, snapshots } = data
  const hidden = useContext(Hidden)
  const { stale, label, age } = headlineAge(data)
  const warning = freshnessMessage(data)
  const hasHistory = snapshots.length >= 2
  return (
    <>
      {warning && <p role="status" className="money-warn">{warning}</p>}
      <section className="money-headline" aria-label="Balance summary">
        <div>
          <h2>Net worth{label && <span className={stale ? 'money-warn' : undefined}> · {label}</span>}</h2>
          <strong><Amount value={totals.estimate?.netWorth ?? totals.netWorth} /></strong>
          {age && <small>{age}</small>}
          {!hasHistory && !totals.incomplete && <small>Trend starts after two daily snapshots.</small>}
        </div>
        {hasHistory && !hidden && <Trend points={snapshots} />}
        <dl>
          {(['cash', 'debt', 'invested'] as const).map(group => {
            const { value, status } = subtotal(data, group)
            return <div key={group}>
              <dt>{group[0].toUpperCase() + group.slice(1)}{status && <span className="money-warn"> · {status}</span>}</dt>
              <dd><Amount value={value} /></dd>
            </div>
          })}
        </dl>
      </section>
    </>
  )
}
