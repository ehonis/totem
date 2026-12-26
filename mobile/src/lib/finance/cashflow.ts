import type { Account, Holding, Institution, Money, Transaction } from './types.ts'

export type Group = 'month' | 'category' | 'merchant'
export type Flow = { name: string; income: number; spending: number; net: number }

// Count posted dollar inflows (including refunds) and outflows. Money moving
// between accounts, credit card payments and investment activity don't count.
export function cashflow(transactions: Transaction[], group: Group | 'total' = 'month'): Flow[] {
  const buckets = new Map<string, Flow>()
  for (const tx of transactions) {
    if (tx.pending || tx.transfer || tx.investment || tx.currency !== 'USD') continue
    const name = group === 'month' ? tx.date.slice(0, 7) : group === 'total' ? 'total' : tx[group]
    const bucket = buckets.get(name) ?? { name, income: 0, spending: 0, net: 0 }
    const cents = Math.round(tx.amount * 100)
    if (cents < 0) bucket.income -= cents
    else bucket.spending += cents
    bucket.net -= cents
    buckets.set(name, bucket)
  }
  return Array.from(buckets.values(), ({ name, income, spending, net }) => ({
    name, income: income / 100, spending: spending / 100, net: net / 100,
  })).sort((a, b) => group === 'month' ? a.name.localeCompare(b.name) : b.spending - a.spending || a.name.localeCompare(b.name))
}

export const delayedReading = 'Linked. Waiting for fresh data. Totem checks again automatically.'

const CLOCK_SKEW = 5 * 60_000
const MAX_BALANCE_AGE = 24 * 3_600_000

export function oldestBalance(accounts: Account[], now = Date.now()) {
  let oldest = Infinity
  for (const account of accounts) {
    if (account.current == null || !account.lastSync) return null
    const time = Date.parse(account.lastSync)
    if (time > now + CLOCK_SKEW) return null
    oldest = Math.min(oldest, time)
  }
  return Number.isFinite(oldest) ? new Date(oldest).toISOString() : null
}

export function recentBalance(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return false
  const age = now - Date.parse(iso)
  return age >= -CLOCK_SKEW && age <= MAX_BALANCE_AGE
}

export function updatedAgo(iso: string | null | undefined, now = Date.now()) {
  if (!iso || !recentBalance(iso, now)) return null
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000)
  if (minutes <= 0) return 'Updated just now'
  const n = minutes < 60 ? minutes : Math.floor(minutes / 60)
  return `Updated ${n} ${minutes < 60 ? 'minute' : 'hour'}${n === 1 ? '' : 's'} ago`
}

export function showStale(account: Account) {
  return account.current == null || !recentBalance(account.lastSync)
}

export function needsAttention(i: Institution) {
  return !!i.error || (i.balanceAsOf ? !recentBalance(i.balanceAsOf) : i.stale)
}

export function headlineAge(data: Money) {
  const hasTotal = !!data.totals.estimate || data.totals.netWorth != null
  const age = hasTotal ? updatedAgo(oldestBalance(data.accounts)) : null
  const stale = hasTotal && !age
  const label = stale ? 'Stale estimate' : data.totals.estimate ? 'Estimate' : ''
  return { stale, label, age }
}

export function freshnessMessage(data: Money) {
  const errors = data.institutions.filter(i => i.error).map(i => i.name)
  const action = errors.length ? 'Check Accounts for issues with ' + errors.join(', ') + '. ' : ''
  const caveat = data.institutions.some(i => i.stale) || data.accounts.some(showStale) ? ' Cash flow may lag.' : ''
  if (data.totals.estimate || data.totals.netWorth != null) {
    const oldest = oldestBalance(data.accounts)
    if (recentBalance(oldest)) return action ? action.trimEnd() + caveat : null
    const invalid = oldest ? '' : 'Could not verify a balance date. Check Accounts. '
    const overdue = oldest ?? oldestBalance(data.accounts.filter(a => a.lastSync && Date.now() - Date.parse(a.lastSync) > MAX_BALANCE_AGE))
    if (!overdue) return (action + invalid).trimEnd()
    const names = data.institutions.filter(i => data.accounts.some(a => a.institutionId === i.id && showStale(a))).map(i => i.name)
    const when = new Date(overdue).toLocaleString(undefined, {
      month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
    })
    const retry = errors.length ? '' : ' Totem retries automatically.'
    return action + invalid + 'Using last known balances from ' + names.join(', ') + '. Oldest stale reading ' + when + '.' + retry + caveat
  }
  const delayed = data.institutions.filter(i => !i.error && needsAttention(i)).map(i => i.name)
  const reason = delayed.length
    ? 'Waiting for fresh data from ' + delayed.join(', ') + '. Totem retries automatically.'
    : 'Totals include current USD balances only.'
  return action + 'Net worth is incomplete. ' + reason + caveat
}

export function syncNotice(result: { ok: boolean; institutions: Institution[] }) {
  if (result.ok) return null
  const failure = result.institutions.find(i => i.error)
  if (failure) return { kind: 'error', message: failure.name + ' · ' + failure.error } as const
  const names = result.institutions.filter(needsAttention).map(i => i.name)
  if (!names.length) return null
  return { kind: 'info', message: names.join(', ') + ' · ' + delayedReading } as const
}

export function accountLabel(account: Account) {
  return account.mask ? `${account.name} •${account.mask}` : account.name
}

const balanceTypes = { cash: ['depository'], debt: ['credit', 'loan'], invested: ['investment'] }
export function subtotal(data: Money, group: keyof typeof balanceTypes) {
  const accounts = data.accounts.filter((account) => balanceTypes[group].includes(account.type))
  const { estimate } = data.totals
  if (estimate || !data.totals.incomplete) {
    return { value: (estimate ?? data.totals)[group], status: accounts.some(showStale) ? 'Stale' : '' }
  }
  const fresh = accounts.filter(a => !a.stale && a.current != null && a.currency === 'USD')
  if (!fresh.length) return { value: null, status: '' }
  const labels = [fresh.length < accounts.length && 'Partial', fresh.some(showStale) && 'Stale']
  return { value: data.totals[group], status: labels.filter(Boolean).join(' · ') }
}

export function creditSummary(data: Money) {
  const cards = data.accounts.filter(a => a.type === 'credit')
  const measured = cards.filter(a => !showStale(a) && creditUsage([a]).percent != null
    && (!a.stale || data.institutions.some(i => i.id === a.institutionId && i.balanceAsOf)))
  const label = measured.some(a => a.stale) ? 'Overall utilization · Estimate' : 'Overall utilization'
  return { cards, measured, label }
}

export function creditUsage(accounts: Account[]) {
  let used = 0
  let limit = 0
  for (const card of accounts) {
    if (card.type !== 'credit' || card.currency !== 'USD' || card.current == null || card.limit == null || card.limit <= 0) continue
    used += Math.max(0, card.current)
    limit += card.limit
  }
  return { used, limit, percent: limit > 0 ? used / limit * 100 : null }
}

export function allocation(holdings: Holding[]) {
  const totals = new Map<string, number>()
  for (const holding of holdings) {
    if (holding.currency !== 'USD' || holding.value == null) continue
    const key = holding.allocation
    totals.set(key, (totals.get(key) ?? 0) + holding.value)
  }
  return Array.from(totals, ([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value)
}

// Daily net worth in a 500 × 84 viewBox. Preserve gaps between snapshot dates.
export function trendPoints(points: Money['snapshots']): string {
  if (points.length < 2) return ''
  const low = Math.min(...points.map((p) => p.netWorth))
  const high = Math.max(...points.map((p) => p.netWorth))
  const start = Date.parse(points[0].date)
  const duration = Date.parse(points[points.length - 1].date) - start
  return points.map(({ date, netWorth }) => {
    const x = (Date.parse(date) - start) / duration * 500
    const y = high === low ? 42 : 80 - (netWorth - low) / (high - low) * 76
    return `${x},${y}`
  }).join(' ')
}

/** "monthly" → "Monthly": a word from the data where a line starts. */
export const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)

/** How many rows a long list shows before its "Show all". */
const FOLD = 6
/** The rows to draw: all of them, or the first few and any that `keep` says must never be folded away. */
export function folded<T>(rows: T[], all: boolean, keep: (row: T) => boolean = () => false): T[] {
  return all || rows.length <= FOLD + 2 ? rows : rows.filter((row, i) => i < FOLD || keep(row))
}
