import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { cashflow, creditSummary, creditUsage, folded, freshnessMessage, headlineAge, needsAttention, subtotal, syncNotice, updatedAgo } from './cashflow'
import { flowPeriods } from './useCashFlow'
import { AccountLinks } from './AccountLinks'
import { FinanceConnection } from './FinanceConnection'
import MoneyView from './MoneyView'
import type { Account, Money, Transaction } from './types'

const account: Account = {
  id: 'a', institutionId: 'bank', name: 'Test card', mask: '0000', type: 'credit', subtype: 'credit card',
  current: 5, available: 95, limit: 100, currency: 'USD', stale: false, lastSync: '2026-04-01T12:00:00Z',
}
const transaction: Transaction = {
  accountId: 'a', id: 't', date: '2026-04-01', amount: 0.1, merchant: 'Sandbox shop', category: 'Food',
  pending: false, transfer: false, investment: false, contribution: false, currency: 'USD',
}
const data: Money = {
  configured: true, environment: 'sandbox', itemsUsed: 1,
  institutions: [{ id: 'bank', kind: 'card', name: 'Sandbox bank', lastSync: account.lastSync, stale: false, error: null }],
  accounts: [account], transactions: [transaction], holdings: [], liabilities: [], scores: [],
  totals: { netWorth: -5, cash: 0, debt: 5, invested: 0, incomplete: false },
  snapshots: [{ date: '2026-04-01', netWorth: -5 }, { date: '2026-04-02', netWorth: -5 }],
  proposals: [{ id: 'P1', digest: 'test', title: 'Review $5', reasoning: 'Review this amount.' }],
  contributions: [], upcoming: [], subscriptions: [],
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('groups posted dollar flows in cents and weights credit usage by card limit', () => {
  const rows = [
    transaction, { ...transaction, amount: 0.2 }, { ...transaction, pending: true },
    { ...transaction, amount: -1 }, { ...transaction, currency: 'EUR' },
    { ...transaction, transfer: true }, { ...transaction, investment: true },
  ]
  expect(cashflow(rows, 'category')).toEqual([{ name: 'Food', spending: 0.3, income: 1, net: 0.7 }])
  expect(creditUsage([account, { ...account, limit: 400, current: 95 }, { ...account, limit: null }]).percent).toBe(20)
})

it('keeps actual values, chart labels and proposal text out of the hidden dashboard', async () => {
  vi.setSystemTime(new Date('2026-04-02T11:00:00Z'))
  vi.stubGlobal('fetch', async () => Response.json(data))
  const { container } = render(<MoneyView onAuthError={vi.fn()} onNavigate={vi.fn()} />)
  const toggle = await screen.findByRole('button', { name: 'Hide balances' })
  expect(screen.getByRole('img', { name: /Daily net worth/ })).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Cash flow month'), { target: { value: '2026-04' } })
  expect(screen.getByRole('group', { name: 'Money in and out' })).toBeInTheDocument()
  expect(screen.getByText('Review $5')).toBeInTheDocument()
  expect(screen.getAllByText('5.0%')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Lines' }))
  fireEvent.click(screen.getByRole('button', { name: 'Yearly' }))
  fireEvent.click(toggle)
  expect(screen.queryByRole('group', { name: 'Money in and out' })).toBeNull()
  expect(container.innerHTML).not.toContain('$')
  expect(container.textContent).not.toContain('5.0%')
  expect(container.textContent).not.toContain('Review this amount')
  expect(screen.queryByRole('img', { name: /Daily net worth/ })).toBeNull()
  expect(localStorage.getItem('totem_money_hidden')).toBe('1')
})

it('shows stale account details with the last successful sync and withholds unavailable totals', async () => {
  vi.stubGlobal('fetch', async () => Response.json({
    ...data,
    accounts: [{ ...account, stale: true }],
    institutions: [{ ...data.institutions[0], stale: true, error: 'Please relink' }],
    totals: { cash: 0, debt: 0, invested: 0, netWorth: null, incomplete: true },
  }))
  render(<MoneyView onAuthError={vi.fn()} onNavigate={vi.fn()} />)
  expect(await screen.findByText('Please relink')).toBeInTheDocument()
  expect(screen.getByText(/Updated .*2026/)).toBeInTheDocument()
  expect(screen.getAllByRole('definition').slice(0, 3).map((el) => el.textContent)).toEqual(['—', '—', '—'])
  expect(screen.getByText(/Net worth is incomplete/)).toBeInTheDocument()
})

it('saves credentials from Connections and moves to account linking without retaining keys', async () => {
  let configured = false
  const fetch = vi.fn(async (url: string) => {
    if (url === '/api/finance/settings') configured = true
    return Response.json({ ...data, configured, institutions: [] })
  })
  vi.stubGlobal('fetch', fetch)
  render(<FinanceConnection onAuthError={vi.fn()} onProblem={vi.fn()} reloadKey={0} />)
  fireEvent.click(await screen.findByRole('button', { name: /Money.*Not set up/ }))
  fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'sandbox-id' } })
  fireEvent.change(screen.getByLabelText('Secret'), { target: { value: 'example-only' } })
  fireEvent.click(screen.getByText('Save keys'))
  expect(await screen.findByRole('button', { name: 'Link account' })).toBeInTheDocument()
  expect(screen.queryByDisplayValue('example-only')).toBeNull()
  expect(JSON.stringify(localStorage)).not.toContain('example-only')
})

it('keeps update mode available at the trial limit and sends only the institution id', async () => {
  const fetch = vi.fn(async () => Response.json({ id: 'session', url: 'https://secure.plaid.com/hl/example' }))
  vi.stubGlobal('fetch', fetch)
  render(<AccountLinks status={{ ...data, environment: 'production', itemsUsed: 10 }} onAuthError={vi.fn()} />)
  expect(screen.queryByRole('button', { name: 'Link account' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Relink' }))
  expect(await screen.findByRole('link', { name: 'Continue to Plaid' })).toHaveAttribute('rel', 'noopener noreferrer')
  expect(fetch).toHaveBeenCalledWith('/api/finance/link', expect.objectContaining({ body: JSON.stringify({ institutionId: 'bank' }) }))
})

it('accepts through the digest-bound inbox endpoint', async () => {
  const fetch = vi.fn(async () => Response.json(data))
  vi.stubGlobal('fetch', fetch)
  render(<MoneyView onAuthError={vi.fn()} onNavigate={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Accept' }))
  await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/inbox/resolve', expect.objectContaining({
    body: JSON.stringify({ id: 'P1', action: 'accept', digest: 'test' }),
  })))
})

it('keeps Monday weeks together across months and separates empty periods from transactions', () => {
  const rows = [
    { ...transaction, date: '2026-04-07', amount: 80 },
    { ...transaction, date: '2026-03-29', amount: 10 },
    { ...transaction, date: '2026-03-30', amount: -2 },
    transaction, { ...transaction, amount: 0.2 }, { ...transaction, amount: 50, transfer: true },
  ]
  const { periods: weeks } = flowPeriods(rows, 'week', '2026-04-06')
  expect(weeks.map(p => p.key)).toEqual(['2026-04-06', '2026-03-30', '2026-03-23'])
  expect(weeks[0].flow).toBeUndefined()
  expect(weeks[1].flow).toMatchObject({ income: 2, spending: 0.3, net: 1.7 })
  expect(weeks[1].rows).toHaveLength(4)
  const first = flowPeriods(rows, 'day', '2026-04-30')
  expect(first.periods).toHaveLength(14)
  expect(first.older).toBe('2026-04-29')
  const earlier = flowPeriods(rows, 'day', '2026-04-30', '2026-04-16')
  expect(earlier.periods[0].key).toBe('2026-04-16')
  expect(earlier.newer).toBe('2026-04-17')
})

it('groups calendar years across leap days, gaps and New Year, through today only', () => {
  const rows = [
    { ...transaction, date: '2024-02-29', amount: -100 },
    { ...transaction, date: '2024-12-31', amount: 25 },
    { ...transaction, date: '2026-01-01', amount: 7 },
    { ...transaction, date: '2026-01-01', amount: 20, pending: true },
    { ...transaction, date: '2026-01-02', amount: 30 },
  ]
  const { periods, older, newer } = flowPeriods(rows, 'year', '2026-01-01')
  expect(periods.map(p => p.tick)).toEqual(['2026', '2025', '2024'])
  expect(periods[0].label).toBe('2026 YTD')
  expect(periods[0].flow).toMatchObject({ income: 0, spending: 7, net: -7 })
  expect(periods[0].rows).toHaveLength(2)
  expect(periods[1].flow).toBeUndefined()
  expect(periods[2].flow).toMatchObject({ income: 100, spending: 25, net: 75 })
  expect(older).toBe('2025')
  expect(newer).toBe('')

  const history = [...rows, { ...transaction, date: '2013-01-01' }]
  const page = flowPeriods(history, 'year', '2026-01-01', '2015-12-31')
  expect(page.older).toBe('2014')
  expect(flowPeriods(history, 'year', '2026-01-01', '2014-12-31').periods.map(p => p.key)).toEqual(['2014', '2013'])
})

it('selects a past year in either chart style and drills down into December', async () => {
  vi.setSystemTime(new Date(2026, 3, 8))
  vi.stubGlobal('fetch', async () => Response.json({
    ...data, transactions: [transaction, { ...transaction, id: 'b', date: '2025-12-31', amount: 42, merchant: 'Winter shop' }],
  }))
  render(<MoneyView onAuthError={vi.fn()} onNavigate={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Yearly' }))
  expect(screen.getByLabelText('Cash flow year')).toHaveValue('2026')
  fireEvent.click(screen.getByRole('button', { name: /^2025/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Lines' }))
  expect(screen.getByLabelText('Cash flow year')).toHaveValue('2025')
  expect(screen.getByRole('button', { name: 'Previous period' })).toBeDisabled()
  fireEvent.click(screen.getByText('Transactions (1)'))
  expect(screen.getByText('Winter shop', { selector: '.money-row > div' })).toBeVisible()
  expect(screen.queryByText('Sandbox shop')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Next period' }))
  expect(screen.getByLabelText('Cash flow year')).toHaveValue('2026')
  fireEvent.change(screen.getByLabelText('Cash flow year'), { target: { value: '2025' } })
  fireEvent.click(screen.getByRole('button', { name: 'Monthly' }))
  expect(screen.getByLabelText('Cash flow month')).toHaveValue('2025-12')
})

it('selects chart periods, keeps selection when switching to lines, and scopes transactions', async () => {
  vi.setSystemTime(new Date(2026, 3, 8))
  vi.stubGlobal('fetch', async () => Response.json({
    ...data, transactions: [transaction, { ...transaction, id: 'b', date: '2026-03-31', amount: -2, merchant: 'March shop' }],
  }))
  render(<MoneyView onAuthError={vi.fn()} onNavigate={vi.fn()} />)
  fireEvent.change(await screen.findByLabelText('Cash flow month'), { target: { value: '2026-03' } })
  fireEvent.click(screen.getByRole('button', { name: 'Lines' }))
  expect(screen.getByLabelText('Cash flow month')).toHaveValue('2026-03')
  fireEvent.click(screen.getByRole('button', { name: 'Weekly' }))
  expect(screen.getByLabelText('Cash flow week')).toHaveValue('2026-03-30')
  fireEvent.click(screen.getByRole('button', { name: 'Daily' }))
  expect(screen.getByLabelText('Cash flow day')).toHaveValue('2026-03-31')
  fireEvent.click(screen.getByText('Transactions (1)'))
  fireEvent.change(screen.getByLabelText('Filter transactions by account'), { target: { value: 'a' } })
  fireEvent.click(screen.getByRole('button', { name: /Apr 1, 2026/ }))
  expect(screen.getByLabelText('Filter transactions by account')).toHaveValue('a')
  expect(screen.getByLabelText('Filter transactions by account')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Previous period' }))
  expect(screen.getByText('Transactions (1)')).toBeInTheDocument()
  expect(screen.getByText('March shop')).toBeInTheDocument()
  expect(screen.queryByText('Sandbox shop')).toBeNull()
})

it('warns above the chart about a delayed link and marks mixed debt partial', async () => {
  vi.setSystemTime(new Date('2026-04-01T17:00:00Z'))
  vi.stubGlobal('fetch', async () => Response.json({
    ...data,
    accounts: [{ ...account, stale: true }, { ...account, type: 'loan', id: 'l', current: 0, institutionId: 'other' }],
    institutions: [{ ...data.institutions[0], stale: true }],
    totals: { ...data.totals, netWorth: null, incomplete: true, debt: 0 },
  }))
  render(<MoneyView onAuthError={vi.fn()} onNavigate={vi.fn()} />)
  expect(await screen.findByRole('status')).toHaveTextContent('Waiting for fresh data from Sandbox bank')
  expect(screen.getByText('Debt')).toHaveTextContent('Partial')
  expect(screen.queryByRole('button', { name: 'Relink' })).toBeNull()
})

it('shows relative ages through 24 hours and keeps immediate errors visible', () => {
  const now = Date.parse(account.lastSync!)
  expect(updatedAgo(account.lastSync, now - 2_000)).toBe('Updated just now')
  expect(updatedAgo(account.lastSync, now - 3_600_000)).toBeNull()
  expect(updatedAgo(account.lastSync, now)).toBe('Updated just now')
  expect(updatedAgo(account.lastSync, now + 60_000)).toBe('Updated 1 minute ago')
  expect(updatedAgo(account.lastSync, now + 3_600_000)).toBe('Updated 1 hour ago')
  expect(updatedAgo(account.lastSync, now + 86_400_000)).toBe('Updated 24 hours ago')
  expect(updatedAgo(account.lastSync, now + 86_400_001)).toBeNull()
  expect(updatedAgo(null, now)).toBeNull()
  expect(updatedAgo('invalid', now)).toBeNull()
  vi.setSystemTime(now + 5 * 3_600_000)
  const recent = { ...data.institutions[0], stale: true, balanceAsOf: account.lastSync }
  expect(needsAttention(recent)).toBe(false)
  expect(freshnessMessage({ ...data, institutions: [recent],
    totals: { ...data.totals, netWorth: null, incomplete: true } })).not.toContain('Waiting for fresh data')
  expect(syncNotice({ ok: false, institutions: [recent] })).toBeNull()
  const failed = { ...recent, error: 'Please relink' }
  expect(needsAttention(failed)).toBe(true)
  expect(freshnessMessage({ ...data, institutions: [failed] })).toContain('Check Accounts')
  vi.setSystemTime(now + 86_400_001)
  expect(needsAttention({ ...recent, stale: false })).toBe(true)
  expect(freshnessMessage(data)).toContain('Oldest stale reading')
  expect(syncNotice({ ok: false, institutions: [recent, failed] })?.kind).toBe('error')
})

it('excludes a missing card when its replacement appears under another id', () => {
  vi.setSystemTime(new Date('2026-04-01T17:00:00Z'))
  const replacement = { ...account, id: 'replacement', current: 25 }
  const { measured, label } = creditSummary({
    ...data, accounts: [{ ...account, stale: true }, replacement],
    institutions: [{ ...data.institutions[0], stale: true, error: 'An account is missing.', balanceAsOf: null }],
  })
  expect(measured).toEqual([replacement])
  expect(label).toBe('Overall utilization')
})

it('a recent balance cannot hide an invalid future reading in the headline', () => {
  vi.setSystemTime(new Date('2026-04-01T17:00:00Z'))
  const future = { ...account, id: 'future', lastSync: '2026-04-01T18:00:00Z', stale: true }
  const mixed = { ...data, accounts: [account, future] }
  expect(headlineAge(mixed).stale).toBe(true)
  expect(freshnessMessage(mixed)).toContain('balance date')
  const overdue = { ...account, lastSync: '2026-03-31T15:00:00Z', stale: true }
  expect(freshnessMessage({ ...mixed, accounts: [overdue, future] })).toMatch(/balance date.*Oldest stale reading.*2026/)
  vi.setSystemTime(new Date('2026-04-02T17:00:00Z'))
  expect(subtotal({ ...data, totals: { ...data.totals, incomplete: true, netWorth: null } }, 'debt').status).toBe('Stale')
})

it('keeps a recent delayed estimate neutral throughout Money and Connections', async () => {
  vi.setSystemTime(new Date('2026-04-01T17:00:00Z'))
  const recent = { ...data.institutions[0], stale: true, balanceAsOf: account.lastSync, lastSync: new Date().toISOString() }
  vi.stubGlobal('fetch', async () => Response.json({
    ...data, accounts: [{ ...account, stale: true }], institutions: [recent],
    totals: { cash: 0, debt: 0, invested: 0, netWorth: null, incomplete: true,
      estimate: { netWorth: -5, cash: 0, debt: 5, invested: 0, oldestStaleAt: account.lastSync } },
  }))
  const { container } = render(<MoneyView onAuthError={vi.fn()} onNavigate={vi.fn()} />)
  expect(await screen.findByRole('region', { name: 'Balance summary' })).toHaveTextContent('Net worth · Estimate-$5.00Updated 5 hours ago')
  expect(screen.getAllByText('Updated 5 hours ago')).toHaveLength(2)
  expect(screen.getByText('Overall utilization · Estimate')).toBeInTheDocument()
  expect(screen.getAllByText('5.0%')).toHaveLength(2)
  expect(container.textContent).not.toMatch(/stale|waiting for fresh/i)
  expect(container.querySelector('.money-warn')).toBeNull()
  render(<FinanceConnection onAuthError={vi.fn()} onProblem={vi.fn()} reloadKey={0} />)
  fireEvent.click(await screen.findByRole('button', { name: /Money.*Sandbox/ }))
  expect(screen.getAllByText('Updated 5 hours ago')).toHaveLength(3)
  expect(screen.queryByText('Needs attention')).toBeNull()
})

it('shows the estimated net worth and matching stale debt, and conceals them in privacy mode', async () => {
  vi.setSystemTime(new Date('2026-04-02T12:00:01Z'))
  vi.stubGlobal('fetch', async () => Response.json({
    ...data, accounts: [{ ...account, stale: true }],
    institutions: [{ ...data.institutions[0], stale: true }],
    totals: { cash: 0, debt: 0, invested: 0, netWorth: null, incomplete: true,
      estimate: { netWorth: -5, cash: 0, debt: 5, invested: 0, oldestStaleAt: account.lastSync } },
  }))
  const { container } = render(<MoneyView onAuthError={vi.fn()} onNavigate={vi.fn()} />)
  expect(await screen.findByRole('status')).toHaveTextContent(/last known balances from Sandbox bank.*2026/)
  expect(screen.getByRole('status')).toHaveTextContent('Totem retries automatically')
  const headline = screen.getByRole('region', { name: 'Balance summary' })
  expect(headline).toHaveTextContent('Net worth · Stale estimate-$5.00')
  expect(headline).toHaveTextContent('Debt · Stale$5.00')
  expect(headline).not.toHaveTextContent('Cash · Stale')
  fireEvent.click(screen.getByRole('button', { name: 'Hide balances' }))
  expect(container.innerHTML).not.toContain('$')
})

it('reports stale linked accounts as delayed and gives actual sync errors priority', () => {
  const delayed = { ...data.institutions[0], stale: true }
  const failed = { ...delayed, name: 'Second bank', error: 'Please relink' }
  expect(freshnessMessage({ ...data, totals: { ...data.totals, incomplete: true, netWorth: null }, institutions: [delayed, failed] })).toMatch(/Check Accounts.*Second bank.*Waiting.*Sandbox bank/)
  expect(syncNotice({ ok: false, institutions: [delayed] })).toEqual({ kind: 'info', message: expect.stringContaining('Waiting for fresh data') })
  expect(syncNotice({ ok: false, institutions: [delayed, failed] })).toEqual({ kind: 'error', message: expect.stringContaining('Please relink') })
})

it('folds a long list but never a payment that is due or a price that changed', async () => {
  const sub = (n: number, previous = n) => ({ merchant: `Service ${n}`, accountId: 'a', amount: n, previous, next: '2026-05-01', cadence: 'monthly' })
  const event = (n: number, kind = 'subscription') => ({ name: `Event ${n}`, accountId: 'a', date: '2026-04-09', amount: n, kind })
  vi.stubGlobal('fetch', async () => Response.json({
    ...data,
    subscriptions: [...Array.from({ length: 10 }, (_, i) => sub(i + 1)), sub(11, 9)],
    upcoming: [...Array.from({ length: 10 }, (_, i) => event(i + 1)), event(11, 'payment')],
  }))
  render(<MoneyView onAuthError={vi.fn()} onNavigate={vi.fn()} />)
  expect(await screen.findByText('Service 6')).toBeInTheDocument()
  expect(screen.queryByText('Service 7')).toBeNull()
  expect(screen.getByText(/^Event 6 ·/)).toBeInTheDocument()
  expect(screen.getByText('Service 11')).toBeInTheDocument()
  expect(screen.queryByText(/^Event 7 ·/)).toBeNull()
  expect(screen.getByText(/Payment due$/)).toBeInTheDocument()
  expect(screen.getAllByText(/^Monthly · /)).toHaveLength(7)
  const [upcoming, subs] = screen.getAllByRole('button', { name: 'Show all 11' })
  fireEvent.click(subs)
  expect(screen.getByText('Service 7')).toBeInTheDocument()
  expect(screen.queryByText(/^Event 7 ·/)).toBeNull()
  fireEvent.click(upcoming)
  expect(screen.getByText(/^Event 7 ·/)).toBeInTheDocument()
  fireEvent.click(screen.getAllByRole('button', { name: 'Show less' })[1])
  expect(screen.queryByText('Service 7')).toBeNull()
})

it('folds only a list of more than eight rows, in order', () => {
  const rows = [1, 2, 3, 4, 5, 6, 7, 8]
  expect(folded(rows, false)).toEqual(rows)
  expect(folded([...rows, 9], false)).toEqual([1, 2, 3, 4, 5, 6])
  expect(folded([...rows, 9], false, (n) => n > 7)).toEqual([1, 2, 3, 4, 5, 6, 8, 9])
  expect(folded([...rows, 9], true)).toHaveLength(9)
})
