import type { Account, Environment, LinkKind, Transaction } from '../../web/src/finance/types.ts'
import { ProviderError, type FinanceProvider, type ProviderData } from './types.ts'
import { account, display, holdings, liabilities, localId, required, transaction, type Row } from './shape.ts'

interface Options {
  clientId: string
  secret: string
  environment: Environment
  fetchImpl?: typeof fetch
}

// Transactions and Investments require different account types. Requesting
// both as mandatory would hide investment-only plans in Link.
const PRODUCTS = {
  bank: { products: ['transactions'], optional_products: ['liabilities'] },
  card: { products: ['transactions', 'liabilities'] },
  investment: { products: ['investments'], optional_products: ['transactions'] },
  loan: { products: ['liabilities'] },
}

class PaginationChanged extends ProviderError {}

function failure(code: unknown): ProviderError {
  switch (code) {
    case 'ITEM_LOGIN_REQUIRED':
    case 'ACCESS_NOT_GRANTED':
    case 'ITEM_LOCKED':
      return new ProviderError('Reconnect this institution to restore access.')
    case 'PRODUCT_NOT_READY':
      return new ProviderError('Plaid is preparing the account history. Sync again in a few minutes.')
    case 'INVALID_API_KEYS':
      return new ProviderError('Check the Plaid keys and environment in Connections.')
    case 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION':
      return new PaginationChanged('Transactions changed during sync. Try syncing again.')
    default:
      return new ProviderError('Plaid could not complete the request. Try again.')
  }
}

// Raw network and parsing errors may quote a response, a key or a token.
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof ProviderError) throw error
    throw new ProviderError('Could not read data from Plaid. Try again.')
  }
}

type Post = (path: string, body: Row) => Promise<Row>

async function bankHistory(post: Post, accessToken: string, institutionId: string, previous: ProviderData) {
  let cursor = previous.cursor
  const seen = new Set<string>()
  const rows = new Map<string, Transaction>()
  if (cursor) {
    for (const row of previous.transactions) if (!row.investment) rows.set(row.id, row)
  }
  // Apply every page in memory. An interrupted run must leave both the prior
  // rows and their checkpoint intact, including pending-to-posted replacements.
  while (true) {
    const page = await post('/transactions/sync', { access_token: accessToken, cursor, count: 500 })
    if (!page.next_cursor || page.transactions_update_status === 'NOT_READY') throw failure('PRODUCT_NOT_READY')
    for (const raw of [...page.added, ...page.modified]) {
      const row = transaction(raw, institutionId, false)
      if (raw.pending_transaction_id) rows.delete(localId(institutionId, raw.pending_transaction_id))
      rows.set(row.id, row)
    }
    for (const removed of page.removed) rows.delete(localId(institutionId, removed.transaction_id))
    const next = required(page.next_cursor)
    if (page.has_more === false) return { cursor: next, transactions: [...rows.values()] }
    if (page.has_more !== true || next === cursor || seen.has(next)) throw new PaginationChanged('Could not finish reading transactions.')
    seen.add(next)
    cursor = next
  }
}

async function investmentHistory(post: Post, accessToken: string, institutionId: string) {
  // Plaid keeps up to two years before Link, then accumulates newer events.
  // Re-read that full history to pick up async backfills and cancellations.
  const rows: Transaction[] = []
  const end = new Date().toISOString().slice(0, 10)
  let offset = 0
  let total: number | undefined
  while (true) {
    const page = await post('/investments/transactions/get', {
      access_token: accessToken, start_date: '1970-01-01', end_date: end, options: { count: 500, offset },
    })
    total ??= page.total_investment_transactions
    if (total == null || !Number.isSafeInteger(total) || total !== page.total_investment_transactions) {
      throw new ProviderError('Investment history changed. Try syncing again.')
    }
    for (const raw of page.investment_transactions) {
      const row = transaction(raw, institutionId, true)
      if (row) rows.push(row)
    }
    offset += page.investment_transactions.length
    if (offset === total) return rows
    if (!page.investment_transactions.length || offset > total) {
      throw new ProviderError('Could not finish reading investment history.')
    }
  }
}

function checkFreshness(row: Account, status: Row | undefined) {
  // A successful request can still return cached balances after the upstream
  // institution stopped updating. Plaid normally checks once or more per day.
  const update = row.type === 'investment' ? status?.investments : status?.transactions
  if (!update) return
  const success = Date.parse(update.last_successful_update)
  const failure = Date.parse(update.last_failed_update)
  if (Number.isFinite(success)) {
    row.lastSync = new Date(success).toISOString()
    if (failure > success) row.stale = true
  } else if (Number.isFinite(failure)) row.stale = true
}

export function createPlaid({ clientId, secret, environment, fetchImpl = fetch }: Options): FinanceProvider {
  const base = environment === 'production' ? 'https://production.plaid.com' : 'https://sandbox.plaid.com'
  const post: Post = async (path, body) => {
    const response = await fetchImpl(base + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
      headers: { 'Content-Type': 'application/json', 'Plaid-Version': '2020-09-14' },
      body: JSON.stringify({ client_id: clientId, secret, ...body }),
    })
    const data = await response.json() as Row
    if (path === '/liabilities/get' && data.error_code === 'NO_LIABILITY_ACCOUNTS') return { liabilities: {} }
    if (!response.ok || data.error_code) throw failure(data.error_code)
    return data
  }

  return {
    start: (kind, accessToken) => guarded(async () => {
      const request: Row = {
        client_name: 'Totem', user: { client_user_id: 'owner' },
        language: 'en', country_codes: ['US'], hosted_link: {},
      }
      if (accessToken) {
        request.access_token = accessToken
        request.update = { account_selection_enabled: true }
      } else {
        Object.assign(request, PRODUCTS[kind])
        // Plaid fixes the historical window when Transactions is initialized.
        if (kind !== 'loan') request.transactions = { days_requested: 730 }
      }
      const data = await post('/link/token/create', request)
      const url = new URL(required(data.hosted_link_url))
      if (url.origin !== 'https://secure.plaid.com' || url.username || url.password) {
        throw new ProviderError('Plaid returned an invalid Link address.')
      }
      return { url: url.href, token: required(data.link_token) }
    }),

    finish: (token, update) => guarded(async () => {
      const data = await post('/link/token/get', { link_token: token })
      for (const session of data.link_sessions ?? []) {
        const result = session.results?.item_add_results?.[0] ?? session.on_success
        if (session.exit || session.on_exit) continue
        if (update) {
          // Update mode keeps the original token. HANDOFF marks successful Link.
          if (result || session.events?.some((event: Row) => event.event_name === 'HANDOFF')) return 'updated'
        } else if (result?.public_token) {
          const credentials = await post('/item/public_token/exchange', { public_token: required(result.public_token) })
          return {
            accessToken: required(credentials.access_token), itemId: required(credentials.item_id),
            name: display(result.institution?.name ?? result.metadata?.institution?.name, 'Linked institution'),
          }
        }
      }
      if (data.link_sessions?.length && data.link_sessions.every((s: Row) => s.exit || s.on_exit)) return 'closed'
      return 'pending'
    }),

    read: (accessToken, kind, institutionId, previous) => guarded(async () => {
      const auth = { access_token: accessToken }
      const { item, status } = await post('/item/get', auth)
      if (item.error) throw failure(item.error.error_code)
      // /accounts/get returns all accounts, even ones without transactions.
      // /accounts/balance/get would force a separately billable live refresh.
      const result = await post('/accounts/get', auth)
      const accounts: Account[] = result.accounts.map((row: Row) => account(row, institutionId))
      if (!accounts.length) throw new ProviderError('No accounts available. Check account access in Link.')
      const ids = new Set(accounts.map(a => a.id))
      if (ids.size !== accounts.length) throw new ProviderError('Plaid repeated an account. Try syncing again.')
      for (const row of accounts) checkFreshness(row, status)
      const data: ProviderData = { institutions: [], accounts, transactions: [], holdings: [], liabilities: [] }
      const products: string[] = item.products ?? item.billed_products ?? []
      const cashAccount = accounts.some(a => a.type === 'depository' || a.type === 'credit')
      if (kind === 'bank' || kind === 'card' || (cashAccount && products.includes('transactions'))) {
        const sync = () => bankHistory(post, accessToken, institutionId, previous)
        const history = await sync().catch(error => {
          // Plaid requires restarting *all* pages from the last committed cursor.
          if (error instanceof PaginationChanged) return sync()
          throw error
        })
        data.transactions = history.transactions
        data.cursor = history.cursor
      }
      if (kind === 'investment') {
        data.holdings = holdings(await post('/investments/holdings/get', auth), institutionId)
        data.transactions = data.transactions.concat(await investmentHistory(post, accessToken, institutionId))
      }
      const debtAccount = accounts.some(a => a.type === 'credit' || a.type === 'loan')
      if (debtAccount && (kind === 'loan' || kind === 'card' || products.includes('liabilities'))) {
        const result = await post('/liabilities/get', auth)
        data.liabilities = liabilities(result.liabilities, institutionId)
      }
      data.transactions = data.transactions.filter(row => ids.has(row.accountId))
      data.holdings = data.holdings.filter(row => ids.has(row.accountId))
      data.liabilities = data.liabilities.filter(row => ids.has(row.accountId))
      return data
    }),
  }
}
