import { addDays } from '../dates/day-keys.ts'
import type { Account, FinanceData, Money, Transaction } from '../web/src/finance/types.ts'

// Base employee limits, no catch-up. HSA assumes self-only coverage.
const limits = {
  2026: { '401(k)': 24500, HSA: 4400, IRA: 7500 },
  2027: { '401(k)': 25500, HSA: 4500, IRA: 7500 },
}

function retirementPlan(account: Account) {
  const subtype = account.subtype.toLowerCase().replace(/[ ()_-]/g, '')
  if (subtype === '401k' || subtype === 'roth401k') return '401(k)'
  if (subtype === 'ira' || subtype === 'roth' || subtype === 'rothira') return 'IRA'
  if (subtype === 'hsa') return 'HSA'
  return null
}

export function contributions(data: FinanceData, today: string): Money['contributions'] {
  const year = today.slice(0, 4)
  const plans = new Map(data.accounts.map(account => [account.id, retirementPlan(account)]))
  const amounts = new Map<string, number>()
  for (const plan of plans.values()) if (plan) amounts.set(plan, 0)
  for (const tx of data.transactions) {
    if (tx.pending || !tx.contribution || tx.currency !== 'USD' || !tx.date.startsWith(year) || tx.date > today) continue
    const plan = plans.get(tx.accountId)
    if (plan) amounts.set(plan, amounts.get(plan) + Math.round(Math.abs(tx.amount) * 100))
  }
  return Array.from(amounts, ([name, cents]) => ({ name, amount: cents / 100, limit: limits[year]?.[name] ?? null }))
}

// Balances already include holdings. Debt balances are amounts owed and a
// negative credit balance counts in the owner's favor.
function sumBalances(accounts: Account[]) {
  let cash = 0
  let debt = 0
  let invested = 0
  for (const account of accounts) {
    const balance = Math.round(account.current! * 100)
    if (account.type === 'credit' || account.type === 'loan') debt += balance
    else if (account.type === 'investment') invested += balance
    else cash += balance
  }
  return { netWorth: (cash + invested - debt) / 100, cash: cash / 100, debt: debt / 100, invested: invested / 100 }
}

function usable(account: Account) {
  return account.currency === 'USD' && Number.isFinite(account.current) && account.type !== 'other'
}

export function totals(data: FinanceData): Money['totals'] {
  const fresh = data.accounts.filter(a => !a.stale && usable(a))
  const incomplete = !fresh.length || fresh.length !== data.accounts.length || data.institutions.some(item => item.stale)
  const balances = sumBalances(fresh)
  return { ...balances, netWorth: incomplete ? null : balances.netWorth, incomplete }
}

export function estimate(accounts: Account[]): Money['totals']['estimate'] {
  let oldest = Infinity
  for (const account of accounts) {
    if (!usable(account) || !account.lastSync || !Number.isFinite(Date.parse(account.lastSync))) return
    if (account.stale) oldest = Math.min(oldest, Date.parse(account.lastSync))
  }
  if (Number.isFinite(oldest)) return { ...sumBalances(accounts), oldestStaleAt: new Date(oldest).toISOString() }
}

function advance(date: string, cadence: string, anchor: number) {
  if (cadence === 'weekly' || cadence === 'biweekly') return addDays(date, cadence === 'weekly' ? 7 : 14)
  const next = new Date(date)
  next.setUTCMonth(next.getUTCMonth() + (cadence === 'annual' ? 12 : 1), 1)
  const end = new Date(next)
  end.setUTCMonth(next.getUTCMonth() + 1, 0)
  next.setUTCDate(Math.min(anchor, end.getUTCDate()))
  return next.toISOString().slice(0, 10)
}

// Require three consecutive posted events on the same account, allowing for
// weekends and month ends. Predict only from the latest unbroken sequence.
export function recurring(data: FinanceData, today: string, days = 30) {
  const series = new Map<string, Transaction[]>()
  const subscriptions: Money['subscriptions'] = []
  const upcoming: Money['upcoming'] = []
  const until = addDays(today, days)
  const accounts = new Map(data.accounts.map(account => [account.id, account]))
  for (const row of data.liabilities) {
    const account = accounts.get(row.accountId)
    if (account?.currency !== 'USD' || !row.due || row.due < today || row.due > until) continue
    upcoming.push({ kind: 'payment', name: account.name, accountId: account.id, date: row.due, amount: row.minimum, statement: row.statement })
  }
  for (const tx of data.transactions) {
    if (tx.pending || tx.investment || tx.transfer || tx.currency !== 'USD' || !tx.amount || tx.date > today || !tx.merchant) continue
    if (tx.amount < 0 && !/income|payroll|salary|wages/i.test(tx.category)) continue
    const key = JSON.stringify([tx.accountId, tx.merchant.toLowerCase(), tx.amount < 0])
    if (!series.has(key)) series.set(key, [])
    series.get(key).push(tx)
  }
  for (const rows of series.values()) {
    if (rows.length < 3) continue
    const [last, prior, first] = rows.sort((a, b) => b.date.localeCompare(a.date))
    const gaps = [Date.parse(last.date) - Date.parse(prior.date), Date.parse(prior.date) - Date.parse(first.date)]
    const matches = (interval: number, tolerance: number) => gaps.every(gap => Math.abs(gap / 86400000 - interval) <= tolerance)
    let cadence: string
    if (matches(7, 1)) cadence = 'weekly'
    else if (matches(14, 2)) cadence = 'biweekly'
    else if (matches(30, 4)) cadence = 'monthly'
    else if (matches(365, 4)) cadence = 'annual'
    else continue

    const { merchant, amount, accountId } = last
    const payday = amount < 0
    if (!payday && Math.abs(first.amount - prior.amount) > prior.amount * 0.15) continue
    const anchor = Math.max(...[first, prior, last].map(t => Number(t.date.slice(-2))))
    let next = advance(last.date, cadence, anchor)
    if (next < addDays(today, -3)) continue
    if (next < today) next = advance(next, cadence, anchor)
    if (!payday) subscriptions.push({ merchant, amount, accountId, previous: prior.amount, next, cadence })
    while (next <= until) {
      upcoming.push({ kind: payday ? 'payday' : 'subscription', name: merchant, accountId, amount, date: next })
      next = advance(next, cadence, anchor)
    }
  }
  subscriptions.sort((a, b) => a.next.localeCompare(b.next))
  upcoming.sort((a, b) => a.date.localeCompare(b.date))
  return { subscriptions, upcoming }
}
