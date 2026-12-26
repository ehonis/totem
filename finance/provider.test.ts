import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createPlaid } from './providers/plaid.ts'
import { ProviderError, type ProviderData } from './providers/types.ts'

// Offline Plaid Sandbox response shapes. No dashboard account or keys needed.
const empty: ProviderData = { institutions: [], accounts: [], holdings: [], transactions: [], liabilities: [] }
const currency = { iso_currency_code: 'USD' }
const number = '9'.repeat(12)
const rawAccount = {
  account_id: 'acct', name: 'Example ' + number, mask: number, type: 'credit', subtype: 'credit card',
  balances: { ...currency, current: 125, limit: 700, available: null },
}
const payment = {
  ...currency, account_id: 'acct', transaction_id: 'p', name: 'Cafe ' + number,
  pending: true, date: '2026-01-02', amount: 5, personal_finance_category: { primary: 'FOOD_AND_DRINK' },
}
const page = { added: [], modified: [], removed: [], has_more: false, next_cursor: 'saved' }

function sandbox(routes: Record<string, object[]>) {
  const calls: { path: string; body: Record<string, any>; redirect?: string }[] = []
  const client = createPlaid({
    environment: 'sandbox', clientId: 'test', secret: 'sandbox-only',
    async fetchImpl(input, init) {
      const path = String(input).replace(/^https:\/\/sandbox\.plaid\.com/, '')
      calls.push({ path, body: JSON.parse(String(init?.body)), redirect: init?.redirect })
      const reply = routes[path]?.shift()
      if (reply instanceof Error) throw reply
      if (!reply) throw new Error('Unexpected sandbox request')
      return Response.json(reply, { status: 'error_code' in reply ? 400 : 200 })
    },
  })
  return { client, calls }
}

test('hosted Link requests full history, polls, and exchanges only new Items', async () => {
  const link = { link_token: 'link', hosted_link_url: 'https://secure.plaid.com/hl/test' }
  const item = { public_token: 'public', institution: { name: 'Example' } }
  const { client, calls } = sandbox({
    '/link/token/create': [link, link],
    '/link/token/get': [
      { link_sessions: [{ exit: {} }, { events: [] }] },
      { link_sessions: [{ results: { item_add_results: [item] } }] },
      { link_sessions: [{ events: [{ event_name: 'HANDOFF' }], results: { item_add_results: [] } }] },
    ],
    '/item/public_token/exchange': [{ access_token: 'private', item_id: 'item' }],
  })
  assert.deepEqual(await client.start('card'), { token: 'link', url: link.hosted_link_url })
  assert.equal(calls[0].body.transactions.days_requested, 730)
  assert.deepEqual(calls[0].body.products, ['transactions', 'liabilities'])
  assert.deepEqual(calls[0].body.hosted_link, {})
  assert.equal(await client.finish('link', false), 'pending')
  assert.deepEqual(await client.finish('link', false), { accessToken: 'private', itemId: 'item', name: 'Example' })
  await client.start('card', 'private')
  assert.equal(calls[4].body.access_token, 'private')
  assert.equal(calls[4].body.products, undefined)
  assert.equal(calls[4].body.transactions, undefined)
  assert.equal(await client.finish('link', true), 'updated')
  assert.equal(calls.filter(c => c.path === '/item/public_token/exchange').length, 1)
  assert.ok(calls.every(c => c.redirect === 'error'))
})

test('bank and card sync projects safe fields, paginates atomically and handles pending replacements', async () => {
  const item = { item: { products: ['transactions', 'liabilities'] } }
  const accounts = { accounts: [rawAccount] }
  const card = {
    account_id: 'acct', account_number: number, last_statement_balance: 90, minimum_payment_amount: 20,
    next_payment_due_date: '2026-02-02', aprs: [{ apr_type: 'cash_apr', apr_percentage: 30 }, { apr_type: 'purchase_apr', apr_percentage: 17 }],
  }
  const debt = { liabilities: { credit: [{ ...card, account_id: null }, card], loan: null } }
  const posted = { ...payment, pending: false, transaction_id: 'settled', pending_transaction_id: 'p' }
  const { client, calls } = sandbox({
    '/item/get': [item, item],
    '/accounts/get': [accounts, accounts],
    '/transactions/sync': [
      { ...page, added: [payment] },
      { ...page, has_more: true, next_cursor: 'temp', added: [{ ...payment, transaction_id: 'discard' }] },
      { error_code: 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' },
      { ...page, has_more: true, next_cursor: 'next', added: [posted] },
      { ...page, next_cursor: 'final', modified: [{ ...posted, amount: 7 }], removed: [{ transaction_id: 'p' }] },
    ],
    '/liabilities/get': [debt, debt],
  })
  const before = await client.read('token', 'card', 'local', empty)
  const after = await client.read('token', 'card', 'local', before)
  assert.deepEqual(calls.filter(c => c.path === '/transactions/sync').map(c => c.body.cursor),
    [undefined, 'saved', 'temp', 'saved', 'next'])
  assert.equal(before.transactions[0].pending, true)
  assert.equal(after.transactions.length, 1)
  assert.equal(after.transactions[0].amount, 7)
  assert.equal(after.transactions[0].category, 'Food and drink')
  assert.equal(after.cursor, 'final')
  const account = after.accounts[0]
  assert.equal(account.mask, '9999')
  assert.equal(account.available, null)
  assert.equal(account.id, after.transactions[0].accountId)
  assert.deepEqual(after.liabilities, [{ accountId: account.id, apr: 17, due: '2026-02-02', minimum: 20, statement: 90 }])
  assert.ok(!JSON.stringify(after).includes(number))
})

test('investments replace the entire snapshot, keep separate lots and count contributions only', async () => {
  const tx = { ...currency, date: '2026-03-01', amount: -40, account_id: 'acct', investment_transaction_id: 'first', subtype: 'contribution' }
  const lot = { ...currency, account_id: 'acct', security_id: 'bond', quantity: 2, institution_value: 10 }
  const { client, calls } = sandbox({
    '/item/get': [{ item: {}, status: { investments: { last_successful_update: '2001-01-01T00:00:00Z', last_failed_update: '2001-01-02T00:00:00Z' } } }],
    '/accounts/get': [{ accounts: [{ ...rawAccount, type: 'investment', subtype: '401k' }] }],
    '/investments/holdings/get': [{
      securities: [{ security_id: 'bond', name: 'Example', type: 'fixed income' }],
      holdings: [lot, { ...lot, cost_basis: 3 }],
    }],
    '/investments/transactions/get': [
      { investment_transactions: [tx], total_investment_transactions: 2 },
      { investment_transactions: [{ ...tx, subtype: 'dividend', investment_transaction_id: 'second' }], total_investment_transactions: 2 },
    ],
  })
  const data = await client.read('token', 'investment', 'local', empty)
  assert.equal(data.accounts[0].stale, true)
  assert.equal(data.accounts[0].lastSync, '2001-01-01T00:00:00.000Z')
  assert.deepEqual(data.holdings.map(h => [h.allocation, h.costBasis]), [['bond', null], ['bond', 3]])
  assert.deepEqual(data.transactions.map(t => t.contribution), [true, false])
  assert.deepEqual(calls.slice(-2).map(c => c.body.options.offset), [0, 1])
})

test('auto loans use scheduled amounts without retaining account numbers or addresses', async () => {
  const { client } = sandbox({
    '/item/get': [{ item: {} }],
    '/accounts/get': [{ accounts: [{ ...rawAccount, type: 'loan', subtype: 'auto' }] }],
    '/liabilities/get': [{ liabilities: { loan: [{
      account_id: 'acct', account_number: number, address: 'private', interest_rate: { percentage: 4 },
      next_payment_due_date: '2026-03-08', next_payment_amount: 200,
    }] } }],
  })
  const data = await client.read('token', 'loan', 'local', empty)
  assert.deepEqual(data.liabilities, [{
    accountId: data.accounts[0].id, apr: 4, due: '2026-03-08', minimum: 200, statement: null,
  }])
  assert.ok(!JSON.stringify(data).includes(number))
})

test('an account without eligible liability details still returns balances and history', async () => {
  const { client } = sandbox({
    '/item/get': [{ item: {} }],
    '/accounts/get': [{ accounts: [rawAccount] }],
    '/transactions/sync': [{ ...page, added: [payment] }],
    '/liabilities/get': [{ error_code: 'NO_LIABILITY_ACCOUNTS' }],
  })
  const result = await client.read('token', 'card', 'local', empty)
  assert.equal(result.accounts[0].current, 125)
  assert.equal(result.transactions.length, 1)
  assert.deepEqual(result.liabilities, [])
})

test('an unfinished bank history is a retryable failure, never an empty successful sync', async () => {
  const { client } = sandbox({
    '/item/get': [{ item: {} }],
    '/accounts/get': [{ accounts: [rawAccount] }],
    '/transactions/sync': [{ ...page, next_cursor: '', transactions_update_status: 'NOT_READY' }],
  })
  await assert.rejects(client.read('token', 'bank', 'local', empty), /preparing/)
})

test('Plaid errors, redirects and transport failures never expose raw payloads', async () => {
  const { client } = sandbox({
    '/link/token/create': [
      { link_token: 'link', hosted_link_url: 'https://secure.plaid.com.invalid/hl/test' },
      { error_code: 'ITEM_LOGIN_REQUIRED', error_message: number }, new Error(number),
    ],
  })
  for (const reason of [/invalid Link/, /Reconnect/, /Could not read/]) {
    await assert.rejects(client.start('bank'), (error: Error) => {
      assert.ok(error instanceof ProviderError)
      assert.match(error.message, reason)
      assert.ok(!error.message.includes(number))
      return true
    })
  }
})
