import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDayKey } from '../dates/day-keys.ts'
import type { Proposal } from '../web/src/finance/types.ts'
import { FinanceError, privateWrite } from './service.ts'

function field(value: unknown, limit: number, kind: 'account' | 'title' | 'reasoning' | 'link' = 'account') {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new FinanceError('Enter a short, nonempty label.')
  let checked = value.normalize('NFKC')
  if (kind === 'reasoning') checked = checked.replace(/\r?\n|\t/g, ' ')
  if (/[\p{Cf}\p{Cc}]/u.test(checked)) throw new FinanceError('Remove control characters from the proposal ' + kind + '.')
  if (kind === 'title' || kind === 'reasoning') {
    checked = checked
      .replace(/\b(?:401|403|457) ?(?:\([a-z]\)|[a-z])(?!\w)/gi, 'plan')
      .replace(/\b529(?= (?:plan|limit|account|contribution|savings)\b)/gi, 'plan')
      .replace(/\b(?:19|20)\d\d *[-–/] *(?:19|20)\d\d\b/g, 'years')
      .replace(/\b\d{4}-\d\d-\d\d\b/g, date => isDayKey(date) ? 'date' : date)
      .replace(/\b(\d\d?)\/(\d\d?)\/(\d{4})\b/g, (date, month, day, year) =>
        isDayKey([year, month.padStart(2, '0'), day.padStart(2, '0')].join('-')) ? 'date' : date)
      .replace(/\$ ?(?:\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.\d{2})?(?!\d|[.,]\d)/g, 'amount')
  }
  const digits = kind === 'account' ? /(?:\p{N}[\s./-]*){4}\p{N}/u : /(?:\p{N}[\s./-]*){6}\p{N}/u
  if (digits.test(checked)) {
    throw new FinanceError('Long number in the proposal ' + kind + '. Use only the last four digits of an account and prefix dollar amounts with $.')
  }
  return value.trim()
}

export function proposal(input: Proposal): Proposal {
  const card: Proposal = { title: field(input.title, 120, 'title'), reasoning: field(input.reasoning, 1500, 'reasoning') }
  if (input.amount != null) {
    if (!Number.isFinite(input.amount) || input.amount < 0 || input.amount > 1e12) throw new FinanceError('Enter a valid dollar amount.')
    card.amount = input.amount
  }
  if (input.fromAccount != null) card.fromAccount = field(input.fromAccount, 100)
  if (input.toAccount != null) card.toAccount = field(input.toAccount, 100)
  if (input.link != null) {
    const url = URL.parse(field(input.link, 500, 'link'))
    if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      throw new FinanceError('Use a public HTTPS page without sign-in details, query or fragment.')
    }
    card.link = url.href
  }
  return card
}

// Only the opaque reference and a generic title belong in the Markdown
// inbox, which may be synced to a notes repository.
export function financeCards(dir: string) {
  function file(id: string) {
    if (!/^P\d+$/.test(id)) throw new FinanceError('Invalid Money proposal.')
    return join(dir, 'finance-proposals', id + '.json')
  }
  return {
    write: (id: string, card: Proposal) => privateWrite(file(id), card),
    async read(id: string): Promise<Proposal> {
      try { return proposal(JSON.parse(await readFile(file(id), 'utf8'))) }
      catch { throw new FinanceError('This Money proposal is unreadable.') }
    },
  }
}

export function preview(card: Proposal) {
  const fields = [['Proposal', card.title], ['Why', card.reasoning]]
  if (card.amount != null) fields.push(['Amount', '$' + card.amount.toFixed(2)])
  if (card.fromAccount) fields.push(['From', card.fromAccount])
  if (card.toAccount) fields.push(['To', card.toAccount])
  if (card.link) fields.push(['Link', card.link])
  return { summary: 'Accept to record your decision. You carry out the action yourself.', fields }
}
