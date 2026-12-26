// Money: local reads and inbox proposals only. Nothing here moves money: propose_action
// stages a card the owner acts on himself. Listed only once Money is set up (docs/finance.md).
import { ANN, S_STR, type ToolEntry, type ToolFamily, type VoiceRule } from './tool.ts'

/** The longest look-back a Money read takes. */
export const MAX_DAYS = 3660
export const CASHFLOW_GROUPS = ['month', 'category', 'merchant']
export const balanceGuidance = 'Fresh subtotals exclude stale balances. When totals.estimate is present, use its netWorth and subtotals, label them as estimates and report the oldest stale reading (oldestStaleAt).'

const days = { type: 'integer', minimum: 1, maximum: MAX_DAYS }
const criteria = {
  days, account: { ...S_STR, description: 'Account id from get_accounts.' },
  category: { ...S_STR, description: 'Case-insensitive category substring, for example food.' },
  from: { ...S_STR, description: 'First local date, YYYY-MM-DD.' },
  to: { ...S_STR, description: 'Last local date, YYYY-MM-DD.' },
}
const group = { type: 'string', enum: CASHFLOW_GROUPS }

const tool = (name: string, annotations: ToolEntry['annotations'], voice: VoiceRule, description: string, properties: object, required: string[] = []): ToolEntry => ({
  name: 'totem_finance_' + name,
  title: 'Money · ' + name.replaceAll('_', ' '),
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  outputSchema: { type: 'object', properties: { fetchedAt: S_STR }, required: ['fetchedAt'], additionalProperties: true },
  annotations,
  voice,
})
const read = (name: string, description: string, properties: object = {}) =>
  tool('get_' + name, ANN.readLocal, { chat: true, speaker: true, live: true }, description, properties)

export const finance: ToolFamily = {
  id: 'finance',
  gateway: 'bridge',
  about: 'Money, local reads and inbox proposals only',
  gatewayInstructions: 'finance__* reads the Money dashboard. Report stale readings and their dates. Use totals.estimate when present, including its subtotals, and label it stale with oldestStaleAt. finance__propose_action only stages a recommendation for the owner to carry out manually.',
  tools: [
    read('status', 'Connection status and last successful sync per institution.'),
    read('accounts', 'Masked accounts with institution, type, balances and freshness. ' + balanceGuidance),
    read('balances', 'Current and available balances, limits and USD totals. ' + balanceGuidance),
    read('transactions', 'Transactions, newest first, last 30 days by default. Positive amounts are outflows. Filter by date, category or account.', criteria),
    read('cashflow', 'Posted USD cash flow excluding transfers and investments. Filter before grouping.', { ...criteria, group }),
    read('holdings', 'Holdings by account with cost basis where supplied and detected YTD contributions.'),
    read('liabilities', 'Card and loan terms, due dates, credit utilization and manually recorded scores.'),
    read('networth', 'USD assets less debts and confirmed daily history. ' + balanceGuidance, { days }),
    read('upcoming', 'Payments due and estimated renewals and paydays in the next 30 days by default.', { days }),
    read('subscriptions', 'Likely recurring charges, previous prices and estimated next dates.'),
    tool('propose_action', ANN.stageLocal, { chat: true, live: true }, 'Stage a Money recommendation for the owner to accept or dismiss. The owner carries it out manually. Use masked labels and a public HTTPS page.', {
      title: S_STR, reasoning: S_STR, amount: { type: 'number', minimum: 0 },
      fromAccount: S_STR, toAccount: S_STR, link: S_STR,
    }, ['title', 'reasoning']),
  ],
}
