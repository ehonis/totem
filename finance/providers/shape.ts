import { createHash } from 'node:crypto'
import { isDayKey } from '../../dates/day-keys.ts'
import type { Account, Holding, Liability, Transaction } from '../../web/src/finance/types.ts'
import { ProviderError } from './types.ts'

// Project provider JSON onto a fixed set of fields here. In particular, loan
// records can contain account numbers and addresses, including in display text.
export type Row = Record<string, any>

export function display(value: unknown, fallback = ''): string {
  if (typeof value !== 'string') return fallback
  return value.normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\b(?:access|public|link)-(?:sandbox|development|production)-[\w-]+/gi, '…')
    .replace(/(?:\p{N}[\s./-]*){4,}\p{N}/gu, '…')
    .replace(/\s+/g, ' ').trim().slice(0, 160) || fallback
}

export function required(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new ProviderError('Plaid returned incomplete data. Try syncing again.')
  return value
}

export function localId(institutionId: string, id: unknown): string {
  return createHash('sha256').update(institutionId).update('\0').update(required(id)).digest('hex').slice(0, 32)
}

function numeric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function currency(row: Row): string {
  return display(row.iso_currency_code ?? row.unofficial_currency_code, 'Unknown')
}

function day(value: unknown): string | null {
  return typeof value === 'string' && isDayKey(value) ? value : null
}

export function account(row: Row, institutionId: string): Account {
  const { balances, mask, type } = row
  const current = numeric(balances.current)
  return {
    id: localId(institutionId, row.account_id), institutionId,
    name: display(row.name, 'Account'),
    type: ['depository', 'credit', 'loan', 'investment'].includes(type) ? type : 'other',
    subtype: display(row.subtype),
    mask: typeof mask === 'string' && /\d{4}$/.test(mask) ? mask.slice(-4) : null,
    current, available: numeric(balances.available), limit: numeric(balances.limit),
    currency: currency(balances), lastSync: null, stale: current == null,
  }
}

function category(value: unknown) {
  const words = display(value, 'Uncategorized').toLowerCase().replaceAll('_', ' ')
  return words[0].toUpperCase() + words.slice(1)
}

export function transaction(row: Row, institutionId: string, investment: false): Transaction
export function transaction(row: Row, institutionId: string, investment: true): Transaction | null
export function transaction(row: Row, institutionId: string, investment: boolean): Transaction | null {
  const amount = numeric(row.amount)
  // Noncash investment events (e.g. a split) can have no amount.
  if (investment && amount === null) return null
  if (amount === null) throw new ProviderError('Plaid returned a transaction without an amount.')
  const pfc = row.personal_finance_category
  return {
    id: localId(institutionId, investment ? row.investment_transaction_id : row.transaction_id),
    accountId: localId(institutionId, row.account_id),
    date: required(day(row.date)), amount, currency: currency(row),
    merchant: display(row.merchant_name, display(row.name, 'Unknown')),
    category: category(investment ? row.subtype ?? row.type : pfc?.primary),
    pending: row.pending === true,
    transfer: pfc?.primary === 'TRANSFER_IN' || pfc?.primary === 'TRANSFER_OUT'
      || pfc?.detailed === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
    investment,
    contribution: investment && row.subtype === 'contribution',
  }
}

function allocation(security: Row): Holding['allocation'] {
  if (security.is_cash_equivalent || security.type === 'cash') return 'cash'
  if (security.type === 'fixed income') return 'bond'
  if (security.type === 'equity') return 'stock'
  // An ETF or mutual fund may mix asset classes.
  return 'other'
}

export function holdings(result: Row, institutionId: string): Holding[] {
  const securities = new Map<string, Row>(result.securities.map((s: Row) => [required(s.security_id), s]))
  // One security can appear in multiple lots with distinct cost bases.
  return result.holdings.map((row: Row) => {
    const security = securities.get(row.security_id) ?? {}
    return {
      accountId: localId(institutionId, row.account_id),
      security: display(security.name, display(security.ticker_symbol, 'Unknown security')),
      ticker: display(security.ticker_symbol) || null, allocation: allocation(security),
      quantity: numeric(row.quantity), value: numeric(row.institution_value),
      costBasis: numeric(row.cost_basis), currency: currency(row),
    }
  })
}

export function liabilities(data: Row, institutionId: string): Liability[] {
  return ['credit', 'loan', 'student', 'mortgage', 'line_of_credit'].flatMap(key =>
    (data[key] ?? []).filter((row: Row) => typeof row.account_id === 'string' && row.account_id).map((row: Row) => {
      const purchase = row.aprs?.find((apr: Row) => apr.apr_type === 'purchase_apr')
      return {
        accountId: localId(institutionId, row.account_id),
        apr: numeric(purchase?.apr_percentage ?? row.interest_rate?.percentage ?? row.interest_rate_percentage),
        statement: numeric(row.last_statement_balance),
        minimum: numeric(row.minimum_payment_amount ?? row.next_payment_amount ?? row.next_monthly_payment),
        due: day(row.next_payment_due_date),
      }
    }),
  )
}
