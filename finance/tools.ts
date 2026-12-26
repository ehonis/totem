import { CASHFLOW_GROUPS, MAX_DAYS, finance } from '../mcp/registry/finance.ts'
import { addDays, isDayKey } from '../dates/day-keys.ts'
import { cashflow, creditUsage } from '../web/src/finance/cashflow.ts'
import type { Proposal } from '../web/src/finance/types.ts'
import { recurring } from './summary.ts'
import { FinanceError, type Finance } from './service.ts'
import { proposal } from './proposals.ts'

const PREFIX = 'totem_finance_get_'
const commands = finance.tools.filter(t => t.name.startsWith(PREFIX)).map(t => t.name.slice(PREFIX.length))

function count(value: unknown, fallback: number) {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > MAX_DAYS) throw new FinanceError('Days must be an integer from 1 to 3660.')
  return n
}

export function query(service: Finance, command: string, args: Record<string, any> = {}) {
  if (!commands.includes(command)) throw new FinanceError('Unknown Money read.')
  if (command === 'status') return service.status()
  const money = service.dashboard([])
  const today = service.today()
  const { institutions, accounts, totals } = money
  const context = { institutions, incomplete: totals.incomplete, environment: money.environment }
  switch (command) {
    case 'accounts':
    case 'balances': return { ...context, accounts, totals }
    case 'networth': {
      const start = addDays(today, 1 - count(args.days, 365))
      return { ...context, totals, snapshots: money.snapshots.filter(s => s.date >= start) }
    }
    case 'holdings': return { ...context, accounts, holdings: money.holdings, contributions: money.contributions }
    case 'liabilities': return { ...context, accounts, liabilities: money.liabilities, utilization: creditUsage(accounts.filter(a => !a.stale)), scores: money.scores }
    case 'subscriptions': return { ...context, subscriptions: money.subscriptions }
    case 'upcoming': return { ...context, upcoming: recurring(money, today, count(args.days, 30)).upcoming }
    case 'transactions':
    case 'cashflow': {
      const end = args.to ?? today
      if (!isDayKey(end)) throw new FinanceError('Use an end date in YYYY-MM-DD.')
      const bounded = command === 'transactions' || args.days !== undefined
      const start = args.from ?? (bounded ? addDays(end, 1 - count(args.days, 30)) : null)
      if (start !== null && (!isDayKey(start) || end < start)) throw new FinanceError('Use an ordered date range in YYYY-MM-DD.')
      const category = String(args.category ?? '').toLowerCase()
      const rows = money.transactions.filter(t =>
        (!start || t.date >= start) && t.date <= end && (!args.account || t.accountId === args.account)
        && t.category.toLowerCase().includes(category))
      if (command === 'transactions') return { ...context, transactions: rows.sort((a, b) => b.date.localeCompare(a.date)) }
      const by = args.group ?? 'month'
      if (!CASHFLOW_GROUPS.includes(by)) throw new FinanceError('Group by month, category or merchant.')
      return { ...context, group: by, cashflow: cashflow(rows, by) }
    }
  }
}

/** What runs behind the Money tools, by name (mcp/registry/finance.ts). */
export function financeTools(service: Finance, stage: (card: Proposal, session: unknown) => Promise<unknown>) {
  return [
    ...commands.map(command => ({ name: PREFIX + command, handler: (args: any) => query(service, command, args) as any })),
    { name: 'totem_finance_propose_action', handler: (args: any, session: unknown) => stage(proposal(args), session) },
  ]
}
