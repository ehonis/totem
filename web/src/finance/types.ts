export type LinkKind = 'bank' | 'card' | 'investment' | 'loan'
export type Environment = 'sandbox' | 'production'

export interface Institution {
  id: string
  name: string
  kind: LinkKind
  lastSync: string | null
  balanceAsOf?: string | null
  stale: boolean
  error: string | null
}

export interface Account {
  id: string
  institutionId: string
  name: string
  type: 'depository' | 'credit' | 'investment' | 'loan' | 'other'
  subtype: string
  mask: string | null
  current: number | null
  available: number | null
  limit: number | null
  currency: string
  lastSync: string | null
  stale: boolean
}

// ISO calendar dates. Positive amounts are outflows, negative amounts inflows.
export interface Transaction {
  id: string
  accountId: string
  date: string
  amount: number
  merchant: string
  category: string
  pending: boolean
  currency: string
  transfer: boolean
  investment: boolean
  contribution: boolean
}

export interface Holding {
  accountId: string
  security: string
  ticker: string | null
  allocation: 'stock' | 'bond' | 'cash' | 'other'
  quantity: number | null
  value: number | null
  costBasis: number | null
  currency: string
}

export interface Liability {
  accountId: string
  apr: number | null
  statement: number | null
  minimum: number | null
  due: string | null
}

export interface Proposal {
  title: string
  reasoning: string
  amount?: number
  fromAccount?: string
  toAccount?: string
  link?: string
}

export interface FinanceData {
  institutions: Institution[]
  accounts: Account[]
  transactions: Transaction[]
  holdings: Holding[]
  liabilities: Liability[]
}

export interface FinanceStatus {
  configured: boolean
  environment: Environment
  itemsUsed: number
  archived?: { id: string; name: string }[]
  institutions: Institution[]
}

interface Balances {
  cash: number
  debt: number
  invested: number
}

export interface Money extends FinanceData, FinanceStatus {
  totals: Balances & {
    netWorth: number | null
    incomplete: boolean
    estimate?: Balances & { netWorth: number; oldestStaleAt: string }
  }
  snapshots: { date: string; netWorth: number }[]
  subscriptions: { merchant: string; accountId: string; amount: number; previous: number; next: string; cadence: string }[]
  upcoming: { name: string; accountId: string; date: string; amount: number | null; statement?: number | null; kind: 'payment' | 'subscription' | 'payday' }[]
  contributions: { name: string; amount: number; limit: number | null }[]
  scores: { date: string; score: number }[]
  proposals: (Proposal & { id: string; digest: string })[]
}
