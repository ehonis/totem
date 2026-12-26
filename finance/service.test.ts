import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Account, FinanceData, Transaction } from '../web/src/finance/types.ts'
import type { FinanceProvider } from './providers/types.ts'
import { createFinance } from './service.ts'
import { contributions, estimate, recurring, totals } from './summary.ts'
import { query } from './tools.ts'
import { proposal } from './proposals.ts'

function account(id: string, type: Account['type'], current: number): Account {
  return {
    id, institutionId: 'sandbox', type, current, currency: 'USD', name: id, mask: '1234', subtype: type,
    limit: null, available: null, lastSync: null, stale: false,
  }
}

function data(...accounts: Account[]): FinanceData {
  return { institutions: [], accounts, holdings: [], liabilities: [], transactions: [] }
}

function payment(date: string, amount: number, merchant = 'Cinema'): Transaction {
  return {
    date, amount, merchant, id: date + merchant, accountId: 'card', investment: false, contribution: false,
    currency: 'USD', category: amount < 0 ? 'Income' : 'Entertainment', transfer: false, pending: false,
  }
}

test('net worth counts investments once and subtracts outstanding debt with cent precision', () => {
  const sample = data(account('cash', 'depository', 30.2), account('owed', 'loan', 40.1),
    account('card', 'credit', -0.2), account('fund', 'investment', 60.1))
  assert.deepEqual(totals(sample), { netWorth: 50.4, cash: 30.2, debt: 39.9, invested: 60.1, incomplete: false })
  sample.accounts[0].currency = 'CAD'
  assert.equal(totals(sample).netWorth, null)
  assert.equal(totals(data()).netWorth, null)
})

test('a stale estimate includes all known USD balances and dates the oldest stale one', () => {
  const lastSync = '2026-11-01T12:00:00.000Z'
  const rows = [
    { ...account('cash', 'depository', 20.2), lastSync: '2026-10-30T12:00:00Z' },
    { ...account('loan', 'loan', 15.1), lastSync },
    { ...account('card', 'credit', 10.3), stale: true, lastSync },
    { ...account('fund', 'investment', 5.2), stale: true, lastSync: '2026-11-02T12:00:00Z' },
  ]
  assert.deepEqual(estimate(rows), { netWorth: 0, cash: 20.2, debt: 25.4, invested: 5.2, oldestStaleAt: lastSync })
  assert.deepEqual(totals(data(...rows)), { netWorth: null, cash: 20.2, debt: 15.1, invested: 0, incomplete: true })
  for (const gap of [{ current: null }, { currency: 'CAD' }, { type: 'other' as const }, { lastSync: null }]) {
    assert.equal(estimate([...rows, { ...account('gap', 'credit', 0), lastSync, ...gap }]), undefined)
  }
})

test('price changes, month-end renewals, expected paydays and minimum payments use local dates', () => {
  const sample = data(account('card', 'credit', 30))
  sample.transactions = [
    payment('2026-12-31', 10), payment('2027-01-31', 10), payment('2027-02-28', 12),
    { ...payment('2027-03-01', 1), pending: true },
    ...['2027-02-01', '2027-02-15', '2027-03-01'].flatMap(date => [
      payment(date, -80, 'Pay'), { ...payment(date, 80, 'Transfer'), transfer: true },
    ]),
  ]
  sample.liabilities = [{ accountId: 'card', minimum: 10, statement: 30, apr: null, due: '2027-03-04' }]
  const result = recurring(sample, '2027-03-01')
  assert.deepEqual(result.subscriptions, [
    { accountId: 'card', amount: 12, previous: 10, next: '2027-03-31', cadence: 'monthly', merchant: 'Cinema' },
  ])
  assert.deepEqual(result.upcoming.map(row => [row.kind, row.amount]), [
    ['payment', 10], ['payday', -80], ['payday', -80], ['subscription', 12],
  ])
  assert.deepEqual(recurring(sample, '2027-05-01').subscriptions, [])
})

test('only identified contributions in the current year count toward shared limits', () => {
  const sample = data({ ...account('card', 'investment', 100), subtype: '401k' })
  sample.transactions = ['2026-12-20', '2027-01-05'].map(date => ({
    ...payment(date, -20), contribution: true, investment: true,
  }))
  sample.transactions.push({ ...payment('2027-01-06', -50), investment: true })
  assert.deepEqual(contributions(sample, '2027-01-07'), [{ name: '401(k)', amount: 20, limit: 25500 }])
})

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'money-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const state = { time: Date.parse('2026-11-01T15:00Z'), reads: 0, exchanges: 0, fail: false, undated: false, lastSync: null as string | null, balance: 125, extra: false, cursor: '' }
  const api: FinanceProvider = {
    async start(kind, existing) {
      return { url: 'https://secure.plaid.com/hl/test', token: existing || kind }
    },
    async finish(token, update) {
      if (update) return 'updated'
      state.exchanges++
      return { itemId: String(state.exchanges), name: 'Test Bank', accessToken: 'private-access' }
    },
    async read(token, kind, institutionId, previous) {
      state.reads++
      state.cursor = previous.cursor
      if (state.fail) throw new Error('private-access')
      const sample = data({ ...account('card', 'depository', state.balance), institutionId, lastSync: state.lastSync, stale: state.undated || state.balance == null })
      if (state.extra) sample.accounts.push({ ...account('old', 'depository', 25), institutionId })
      return { ...sample, cursor: 'private-cursor', transactions: [
        { ...payment('2026-10-02', 25), category: 'Food and drink' }, payment('2026-11-01', 5),
      ] }
    },
  }
  const open = () => createFinance({ dir, timeZone: 'America/New_York', now: () => state.time, provider: () => api })
  return { dir, open, state }
}

const sandbox = { clientId: 'example', secret: 'private-key', environment: 'sandbox' as const }

test('one exchange across concurrent finishes, private storage, filtered reads, catch-up and daily snapshots', async t => {
  const { dir, open, state } = fixture(t)
  let service = open()
  assert.equal(service.configured(), false)
  await service.configure(sandbox)
  const { id } = await service.start({ kind: 'bank' })
  await Promise.all([service.finish(id), service.finish(id)])
  assert.equal(state.exchanges, 1)
  assert.equal(state.reads, 1)
  assert.doesNotMatch(JSON.stringify(service.dashboard([])), /private-/)
  assert.doesNotMatch(readFileSync(join(dir, 'finance.json'), 'utf8'), /private-key|private-access/)
  for (const file of ['finance.json', 'finance-tokens.json']) assert.equal(statSync(join(dir, file)).mode & 0o777, 0o600)
  const report = query(service, 'cashflow', { group: 'category', category: 'food', from: '2026-10-01', to: '2026-10-31' })
  assert.ok('cashflow' in report)
  assert.deepEqual(report.cashflow, [{ name: 'Food and drink', income: 0, spending: 25, net: -25 }])
  const recent = query(service, 'transactions')
  assert.ok('transactions' in recent)
  assert.deepEqual(recent.transactions.map(tx => tx.date), ['2026-11-01'])
  await service.tick()
  assert.equal(state.reads, 1)
  state.time += 600000
  state.balance = 126
  await service.tick()
  assert.equal(state.reads, 2)
  await Promise.all([service.sync(), service.sync(), service.score(700)])
  assert.equal(state.reads, 3)
  service = open()
  assert.deepEqual(service.dashboard([]).snapshots, [{ date: '2026-11-01', netWorth: 126 }])
  assert.equal(service.dashboard([]).scores[0].score, 700)
  state.time += 86400000
  assert.equal(service.dashboard([]).accounts[0].stale, true)
  await service.tick()
  assert.equal(service.dashboard([]).snapshots.length, 2)
  assert.equal(service.dashboard([]).accounts[0].stale, false)
})

test('balance age follows the provider clock even when a poll just succeeded', async t => {
  const { open, state } = fixture(t)
  const service = open()
  await service.configure(sandbox)
  state.lastSync = new Date(state.time - 86_400_000).toISOString()
  await service.finish((await service.start({ kind: 'bank' })).id)
  const [login] = service.status().institutions
  assert.equal(login.balanceAsOf, state.lastSync)
  assert.equal(login.stale, false)
  assert.equal(service.dashboard([]).totals.netWorth, 125)
  state.time++
  assert.equal(service.status().institutions[0].stale, true)
  assert.equal(service.dashboard([]).accounts[0].stale, true)
  state.balance = 135
  await service.sync()
  const report = service.dashboard([])
  assert.equal(report.totals.netWorth, null)
  assert.equal(report.totals.estimate?.netWorth, 135)
  assert.equal(report.snapshots[0].netWorth, 125)
  assert.equal(report.institutions[0].balanceAsOf, state.lastSync)
  assert.notEqual(report.institutions[0].lastSync, state.lastSync)
})

test('failed reads and missing balances preserve the prior sync time and mark totals incomplete', async t => {
  const { open, state } = fixture(t)
  const service = open()
  await service.configure(sandbox)
  await service.finish((await service.start({ kind: 'bank' })).id)
  const before = service.dashboard([]).accounts[0]
  state.time += 86400000
  state.fail = true
  assert.equal((await service.sync()).ok, false)
  assert.equal(service.dashboard([]).totals.netWorth, null)
  const report = query(service, 'networth')
  assert.ok('snapshots' in report)
  assert.equal(report.snapshots.length, 1)
  assert.deepEqual(report.totals.estimate, { netWorth: 125, cash: 125, debt: 0, invested: 0, oldestStaleAt: before.lastSync })
  assert.doesNotMatch(JSON.stringify(service.status()), /private-access/)
  assert.deepEqual(service.dashboard([]).accounts[0], { ...before, stale: true })
  state.fail = false
  state.balance = null
  await service.sync()
  assert.deepEqual(service.dashboard([]).accounts[0], { ...before, stale: true })
  assert.equal(service.dashboard([]).totals.estimate?.netWorth, 125)
  state.undated = true
  state.balance = 130
  await service.sync()
  assert.deepEqual(service.dashboard([]).accounts[0], { ...before, stale: true })
  assert.equal(service.dashboard([]).totals.estimate?.netWorth, 125)
  state.undated = false
  await service.sync()
  assert.equal(service.dashboard([]).totals.estimate, undefined)
  assert.equal(service.dashboard([]).snapshots.at(-1).netWorth, 130)
})

test('a stale account leaves a dated estimate in the history, never a confirmed snapshot', async t => {
  const { open, state } = fixture(t)
  let service = open()
  await service.configure(sandbox)
  await service.finish((await service.start({ kind: 'bank' })).id)
  await service.finish((await service.start({ kind: 'bank' })).id)
  assert.deepEqual(service.netWorthHistory(), [{ date: '2026-11-01', netWorth: 250, estimate: false }])
  const shown = service.dashboard([]).snapshots
  // Later the same day a read fails: the confirmed figure stands.
  state.time += 7 * 3600000
  state.fail = true
  await service.sync()
  assert.deepEqual(service.netWorthHistory(), [{ date: '2026-11-01', netWorth: 250, estimate: false }])
  // The next day nothing answers: the day is kept as an estimate, and Money and its tool show what they did.
  state.time += 86400000
  await service.sync()
  service = open()
  assert.deepEqual(service.netWorthHistory().at(-1), { date: '2026-11-02', netWorth: 250, estimate: true })
  assert.deepEqual(service.dashboard([]).snapshots, shown)
  assert.doesNotMatch(JSON.stringify(query(service, 'networth')), /2026-11-02","netWorth|"estimates"/)
  // One login recovers, then the other: the estimate gives way to the confirmed figure.
  state.fail = false
  state.balance = 130
  const [first, second] = service.status().institutions
  await service.sync(first.id)
  assert.deepEqual(service.netWorthHistory().at(-1), { date: '2026-11-02', netWorth: 255, estimate: true })
  await service.sync(second.id)
  assert.deepEqual(service.netWorthHistory().slice(1), [{ date: '2026-11-02', netWorth: 260, estimate: false }])
})

test('a day saved both as an estimate and as confirmed is one day, the confirmed one', async t => {
  const { dir, open } = fixture(t)
  const service = open()
  await service.configure(sandbox)
  await service.finish((await service.start({ kind: 'bank' })).id)
  // What an older version leaves: it confirms a day without knowing of its estimate.
  const file = join(dir, 'finance.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  saved.estimates = [{ ...saved.snapshots[0], netWorth: 1 }, { ...saved.snapshots[0], date: '2026-10-31', netWorth: 2 }]
  writeFileSync(file, JSON.stringify(saved))
  assert.deepEqual(open().netWorthHistory(), [{ date: '2026-10-31', netWorth: 2, estimate: true }, { date: '2026-11-01', netWorth: 125, estimate: false }])
})

test('an undated stale reading remains visible when no dated balance exists', async t => {
  const { open, state } = fixture(t)
  const service = open()
  await service.configure(sandbox)
  state.balance = null
  await service.finish((await service.start({ kind: 'bank' })).id)
  state.undated = true
  for (const balance of [120, 130]) {
    state.balance = balance
    await service.sync()
    const report = service.dashboard([])
    assert.equal(report.accounts[0].current, balance)
    assert.equal(report.accounts[0].lastSync, null)
    assert.equal(report.accounts[0].stale, true)
    assert.equal(report.totals.estimate, undefined)
    assert.deepEqual(report.snapshots, [])
  }
})

test('a new login with no reading blocks an estimate until it has data or is archived', async t => {
  const { open, state } = fixture(t)
  const service = open()
  await service.configure(sandbox)
  await service.finish((await service.start({ kind: 'bank' })).id)
  state.fail = true
  state.time += 86400000
  await service.finish((await service.start({ kind: 'card' })).id)
  assert.equal(service.dashboard([]).totals.estimate, undefined)
  await service.archive(service.status().institutions[1].id, true)
  assert.equal(service.dashboard([]).totals.estimate?.netWorth, 125)
})

test('only a successful read after relink replaces the account selection and backfills after restart', async t => {
  const { open, state } = fixture(t)
  let service = open()
  await service.configure(sandbox)
  state.extra = true
  await service.finish((await service.start({ kind: 'bank' })).id)
  assert.equal(service.dashboard([]).totals.netWorth, 150)
  const institutionId = service.status().institutions[0].id
  state.extra = false
  await service.sync()
  assert.equal(state.cursor, 'private-cursor')
  assert.match(service.status().institutions[0].error, /Relink/)
  assert.equal(service.dashboard([]).totals.netWorth, null)
  assert.equal(service.dashboard([]).totals.estimate, undefined)
  state.fail = true
  await service.sync()
  assert.equal(service.dashboard([]).totals.estimate, undefined)
  await service.finish((await service.start({ institutionId })).id)
  assert.equal(service.dashboard([]).accounts.length, 2)
  assert.equal(service.dashboard([]).totals.estimate, undefined)
  state.fail = false
  service = open()
  await service.sync()
  assert.equal(state.cursor, undefined)
  assert.equal(service.dashboard([]).totals.netWorth, 125)
  assert.equal(service.dashboard([]).snapshots.at(-1).netWorth, 125)
  await service.archive(institutionId, true)
  state.time += 86400000
  const reads = state.reads
  await service.tick()
  assert.equal(state.reads, reads)
  assert.equal(service.dashboard([]).accounts.length, 0)
  assert.equal(service.status().itemsUsed, 1)
  await service.archive(institutionId, false)
  assert.equal(service.dashboard([]).totals.netWorth, 125)
  assert.equal(state.exchanges, 1)
})

test('production reserves trial slots, allows update mode and rejects mixing environments', async t => {
  const { open, state } = fixture(t)
  const service = open()
  await service.configure({ ...sandbox, environment: 'production' })
  const links = await Promise.all(Array.from({ length: 10 }, () => service.start({ kind: 'bank' })))
  await assert.rejects(service.start({ kind: 'bank' }), /ten trial slots/)
  await service.finish(links[0].id)
  const update = await service.start({ institutionId: service.status().institutions[0].id })
  await service.finish(update.id)
  assert.equal(state.exchanges, 1)
  await assert.rejects(service.configure(sandbox), /same client ID/)
})

test('proposal fields reject account numbers and credential-bearing or executable links', () => {
  const card = { title: 'Review bill', reasoning: 'Price changed' }
  for (const link of ['javascript:alert(1)', 'https://example.org/?key=test', 'https://user@example.org/']) {
    assert.throws(() => proposal({ ...card, link }))
  }
  assert.throws(() => proposal({ ...card, fromAccount: '9'.repeat(12) }))
  assert.throws(() => proposal({ ...card, reasoning: 'Due 2026-15-40' }))
  const reasoning = 'Check the payment due 2026-12-28.'
  assert.equal(proposal({ ...card, reasoning }).reasoning, reasoning)
  const title = 'Review the $250.00 payment on an $8,432.10 statement'
  const details = { title, reasoning: 'Due 12/27/2026.\nCheck the 2026 401(k) limit.', link: 'https://example.org/limits-25500' }
  assert.deepEqual(proposal(details), details)
  const plans = 'Review the 2025-2026 tax year.\n2026 401k, 2026 403(b) and 2026 529 plan\t$1250000'
  assert.equal(proposal({ ...card, reasoning: plans }).reasoning, plans)
  assert.throws(() => proposal({ ...card, reasoning: 'Routing ' + '8'.repeat(9) }), /reasoning/)
  assert.throws(() => proposal({ ...card, reasoning: 'Payment for $250.00 from ' + '8'.repeat(9) }))
})
