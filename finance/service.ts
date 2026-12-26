import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { todayKey } from '../dates/day-keys.ts'
import { tracker, unconfiguredMarker } from '../sources/track.ts'
import type { Environment, FinanceData, FinanceStatus, Institution, LinkKind, Money } from '../web/src/finance/types.ts'
import { oldestBalance, recentBalance } from '../web/src/finance/cashflow.ts'
import { createPlaid } from './providers/plaid.ts'
import { ProviderError, type FinanceProvider, type ProviderData } from './providers/types.ts'
import { contributions, estimate, recurring, totals } from './summary.ts'

const HOUR = 3600000
const INTERVAL = 6 * HOUR
const CATCH_UP = 10 * 60000

interface Settings { environment: Environment; clientId: string; secret: string }
interface Connection {
  id: string
  kind: LinkKind
  name: string
  accessToken: string
  itemId: string
  linkedAt: number
  selection: string
  archived?: boolean
}
interface Pending { id: string; kind: LinkKind; institutionId?: string; token: string; started: number }
interface Vault {
  settings?: Settings
  connections: Connection[]
  pending: Pending[]
  finished: string[]
}
interface RecordSet {
  missingAccount?: boolean
  selection?: string
  lastSync: string | null
  attempted: number
  error: string | null
  data: ProviderData
}
interface Cache {
  records: Record<string, RecordSet>
  scores: Money['scores']
  snapshots: Money['snapshots']
  /** Days with no confirmed snapshot: estimate() from the balances known then. Never shown as confirmed. */
  estimates?: { date: string; netWorth: number; oldestStaleAt: string }[]
}

function read<T>(file: string, empty: T): T {
  try { return JSON.parse(readFileSync(file, 'utf8')) }
  catch (error) {
    if (error.code === 'ENOENT') return empty
    throw new Error('Unable to read private Money storage.')
  }
}

export async function privateWrite(file: string, value: unknown) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true })
    await rename(tmp, file)
  } finally {
    await rm(tmp, { force: true }).catch(() => {})
  }
}

export class FinanceError extends Error {}
export function safeMessage(error: unknown) {
  return error instanceof FinanceError || error instanceof ProviderError ? error.message : 'Money is unavailable. Try again.'
}

function blank(): ProviderData {
  return { institutions: [], accounts: [], transactions: [], holdings: [], liabilities: [] }
}

// If a previously linked account disappears, retain its history and explicitly
// flag the last reading. A partial response must never look like a payoff.
function reconcile(previous: ProviderData, fresh: ProviderData, stamp: string): ProviderData {
  const present = new Set(fresh.accounts.map(a => a.id))
  const missing = previous.accounts.filter(a => !present.has(a.id))
  const absent = (row: { accountId: string }) => !present.has(row.accountId)
  return {
    cursor: fresh.cursor,
    institutions: [],
    accounts: [
      ...fresh.accounts.map(a => {
        const old = previous.accounts.find(row => row.id === a.id)
        if (old && a.current === null) return { ...old, stale: true }
        if (a.stale && !a.lastSync && old?.lastSync && old.current != null) return { ...old, stale: true }
        return { ...a, lastSync: a.lastSync ?? (a.stale ? null : stamp) }
      }),
      ...missing.map(a => ({ ...a, stale: true })),
    ],
    transactions: [...fresh.transactions.filter(row => !absent(row)), ...previous.transactions.filter(absent)],
    holdings: [...fresh.holdings, ...previous.holdings.filter(absent)],
    liabilities: [...fresh.liabilities, ...previous.liabilities.filter(absent)],
  }
}

export function createFinance({ dir, timeZone, runs, audit, now = Date.now, provider = createPlaid }: {
  dir: string
  timeZone: string
  runs?: unknown
  audit?: (action: string, summary: string) => void
  now?: () => number
  provider?: (keys: Settings) => FinanceProvider
}) {
  const secrets = join(dir, 'finance-tokens.json')
  const file = join(dir, 'finance.json')
  const track = tracker(runs)
  const markArchived = unconfiguredMarker(runs)
  const today = () => todayKey(now(), timeZone)
  let vault: Vault
  let cache: Cache
  try {
    vault = read(secrets, { connections: [], pending: [], finished: [] })
    cache = read(file, { records: {}, snapshots: [], scores: [] })
    if (!Array.isArray(vault.connections) || !cache.records || (Object.keys(cache.records).length && !vault.settings)) throw new Error()
  } catch {
    // Don't replace an unreadable store with an empty one, or prevent the rest of Totem starting.
    vault = null
  }

  function available() {
    if (!vault) throw new FinanceError('Money storage is unreadable. Check the private files before reconnecting.')
  }
  function client() {
    available()
    if (!vault.settings) throw new FinanceError('Set up Money in Settings → Connections first.')
    return provider(vault.settings)
  }

  // Only Link exchanges, settings and short atomic commits enter this queue.
  // Slow reads run outside it and merge into the latest committed cache.
  let queue = Promise.resolve()
  function change<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(() => { available(); return fn() })
    queue = next.then(() => {}, () => {})
    return next
  }
  async function saveVault(next: Vault) {
    await privateWrite(secrets, next)
    vault = next
  }
  async function saveCache(next: Cache) {
    await privateWrite(file, next)
    cache = next
  }
  function staleReading(connection: Connection, record?: RecordSet) {
    return !record?.lastSync || connection.selection !== record.selection || !!record.error
      || now() - Date.parse(record.lastSync) > INTERVAL + HOUR
  }
  function staleBalance(account: FinanceData['accounts'][number]) {
    return account.stale || !recentBalance(account.lastSync, now())
  }
  function status(records = cache?.records): FinanceStatus {
    available()
    const institutions: Institution[] = vault.connections.filter(c => !c.archived).map(connection => {
      const { id, name, kind } = connection
      const record = records[id]
      const lastSync = record?.lastSync ?? null
      const balanceAsOf = record && record.selection === connection.selection && record.missingAccount === false
        ? oldestBalance(record.data.accounts, now()) : null
      const stale = staleReading(connection, record) || record.data.accounts.some(staleBalance)
      const warning = record?.missingAccount ? 'An account is missing. Relink to update the selection or archive a closed login.' : null
      return { id, name, kind, lastSync, balanceAsOf, stale, error: record?.error ?? warning }
    })
    return {
      configured: !!vault.settings, environment: vault.settings?.environment ?? 'production',
      itemsUsed: vault.connections.length, institutions,
      archived: vault.connections.filter(c => c.archived).map(({ id, name }) => ({ id, name })),
    }
  }

  function data(records = cache?.records): FinanceData {
    const result = blank()
    result.institutions = status(records).institutions
    for (const item of vault.connections) {
      const record = records[item.id]
      if (!record || item.archived) continue
      const stale = staleReading(item, record)
      for (const account of record.data.accounts) result.accounts.push({ ...account, stale: stale || staleBalance(account) })
      result.transactions = result.transactions.concat(record.data.transactions)
      result.holdings = result.holdings.concat(record.data.holdings)
      result.liabilities = result.liabilities.concat(record.data.liabilities)
    }
    return result
  }
  // An estimate stands only when every active login's current selection has been read in full.
  function estimated(current: FinanceData, records = cache.records) {
    const completeSelection = vault.connections.every(item => {
      if (item.archived) return true
      const record = records[item.id]
      return record && record.selection === item.selection && record.missingAccount === false && record.data.accounts.length > 0
    })
    return completeSelection ? estimate(current.accounts) : undefined
  }
  /** Every saved day once, oldest first; `estimate` marks one that had a stale account. For Analytics. */
  function netWorthHistory() {
    available()
    // An older version run in between saves a confirmed day without clearing its estimate.
    const days = new Map<string, { date: string; netWorth: number; estimate: boolean }>()
    for (const { date, netWorth } of cache.estimates ?? []) days.set(date, { date, netWorth, estimate: true })
    for (const { date, netWorth } of cache.snapshots) days.set(date, { date, netWorth, estimate: false })
    return [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
  }
  function dashboard(proposals: Money['proposals']): Money {
    const current = data()
    const day = today()
    const balances = totals(current)
    if (balances.incomplete) {
      const value = estimated(current)
      if (value) balances.estimate = value
    }
    return {
      ...status(), ...current, totals: balances, ...recurring(current, day),
      contributions: contributions(current, day), snapshots: cache.snapshots, scores: cache.scores, proposals,
    }
  }

  async function refresh(connection: Connection) {
    const { id, kind, accessToken, selection } = connection
    const previous = cache.records[id]
    const before = previous?.data ?? blank()
    // Only a completed owner relink can replace the selection. Start a fresh
    // history cursor and retry that backfill across failures and restarts.
    const baseline = previous?.selection === selection ? before : blank()
    let record: RecordSet
    try {
      const fresh = await track('finance:' + id, async () => {
        try {
          const result = await client().read(accessToken, kind, id, baseline)
          if (!result.accounts.length) throw new FinanceError('No accounts returned. Check account access and relink.')
          return result
        } catch (error) { throw new FinanceError(safeMessage(error)) }
      })
      const stamp = new Date(now()).toISOString()
      const data = reconcile(baseline, fresh, stamp)
      const missingAccount = data.accounts.length > fresh.accounts.length
      record = { selection, missingAccount, attempted: now(), error: null, lastSync: stamp, data }
    } catch (error) {
      record = { selection: previous?.selection, missingAccount: previous?.missingAccount, attempted: now(),
        error: safeMessage(error), lastSync: previous?.lastSync ?? null, data: before }
    }
    await change(async () => {
      if (!vault.connections.includes(connection)) {
        if (vault.connections.some(c => c.id === id && c.archived)) markArchived('finance:' + id, 'Archived in Money')
        return
      }
      const records = { ...cache.records, [id]: record }
      const current = data(records)
      const { netWorth } = totals(current)
      const date = today()
      const snapshots = netWorth === null ? cache.snapshots : [
        ...cache.snapshots.filter(s => s.date !== date), { date, netWorth },
      ].sort((a, b) => a.date.localeCompare(b.date))
      // A confirmed reading replaces the day's estimate and is never replaced by one.
      const confirmed = snapshots.some(s => s.date === date)
      const guess = confirmed ? undefined : estimated(current, records)
      let estimates = cache.estimates ?? []
      if (confirmed || guess) estimates = estimates.filter(s => s.date !== date)
      if (guess) estimates = [...estimates, { date, netWorth: guess.netWorth, oldestStaleAt: guess.oldestStaleAt }]
      await saveCache({ ...cache, records, snapshots, estimates })
    })
  }

  const running = new Map<string, Promise<void>>()
  function syncOne(connection: Connection) {
    if (!running.has(connection.id)) {
      running.set(connection.id, refresh(connection).finally(() => running.delete(connection.id)))
    }
    return running.get(connection.id)
  }
  async function sync(id?: string) {
    client()
    const targets = vault.connections.filter(c => !c.archived && (id === undefined || c.id === id))
    if (!targets.length) throw new FinanceError('Link an account in Settings → Connections first.')
    await Promise.all(targets.map(syncOne))
    const { institutions } = status()
    return { ok: institutions.every(i => (id && id !== i.id) || !i.stale), institutions }
  }

  async function archive(id: string, archived: boolean) {
    await change(async () => {
      const item = vault.connections.find(c => c.id === id)
      if (!item || typeof archived !== 'boolean') throw new FinanceError('Choose a linked institution.')
      const connections = vault.connections.map(c => c === item ? { ...c, archived } : c)
      await saveVault({ ...vault, connections, pending: vault.pending.filter(p => p.institutionId !== id) })
      if (archived) markArchived('finance:' + id, 'Archived in Money')
      audit?.(archived ? 'archive' : 'restore', archived ? 'Archived a Money login' : 'Restored a Money login')
    })
    if (!archived) {
      await running.get(id)
      await sync(id)
    }
    return status()
  }

  function configure(values: Settings) {
    return change(async () => {
      const { environment, clientId, secret } = values
      if (!['sandbox', 'production'].includes(environment) || ![clientId, secret].every(s => typeof s === 'string' && /^[\w-]{5,256}$/.test(s))) {
        throw new FinanceError('Enter a valid environment, client ID and secret.')
      }
      const same = vault.settings?.environment === environment && vault.settings.clientId === clientId
      if (!same && vault.connections.length) throw new FinanceError('Keep the same client ID and environment for linked accounts.')
      await saveVault({ ...vault, settings: { environment, clientId, secret }, pending: same ? vault.pending : [] })
      audit?.('settings', 'Saved Money settings')
      return status()
    })
  }

  const live = (link: Pending) => now() - link.started < 30 * 60000
  function start({ kind, institutionId }: { kind?: LinkKind; institutionId?: string }) {
    return change(async () => {
      const api = client()
      const existing = vault.connections.find(c => !c.archived && c.id === institutionId)
      if (institutionId !== undefined && !existing) throw new FinanceError('Unknown institution.')
      kind = existing?.kind ?? kind
      if (!['bank', 'card', 'investment', 'loan'].includes(kind)) throw new FinanceError('Choose an account type.')
      const pending = vault.pending.filter(live)
      const reserved = pending.filter(p => !p.institutionId).length
      if (!existing && vault.settings.environment === 'production' && vault.connections.length + reserved >= 10) {
        throw new FinanceError('All ten trial slots are linked or in progress. Repair an existing link or wait for unfinished links to expire.')
      }
      const { token, url } = await api.start(kind, existing?.accessToken)
      const id = randomUUID()
      await saveVault({ ...vault, pending: [...pending, { id, token, kind, institutionId, started: now() }] })
      audit?.('start', 'Started a Money link')
      return { id, url }
    })
  }

  async function finish(id: string) {
    const connection = await change(async () => {
      if (vault.finished.includes(id)) return null
      const link = vault.pending.find(p => p.id === id)
      if (!link || !live(link)) throw new FinanceError('Link expired. Start again from Connections.')
      const result = await client().finish(link.token, !!link.institutionId)
      if (result === 'pending') return 'pending' as const
      if (result === 'closed') {
        await saveVault({ ...vault, pending: vault.pending.filter(p => p.id !== id) })
        throw new FinanceError('Link closed before completion.')
      }
      const existing = vault.connections.find(c => result === 'updated' ? c.id === link.institutionId : c.itemId === result.itemId)
      if (result === 'updated' && !existing) throw new FinanceError('Unknown institution.')
      const item = {
        ...(result === 'updated' ? existing : result), kind: link.kind,
        id: existing?.id ?? randomUUID(), linkedAt: now(), selection: id,
      }
      // Persist the one-time exchange before doing any account reads.
      await saveVault({
        ...vault, pending: vault.pending.filter(p => p.id !== id), finished: [...vault.finished.slice(-49), id],
        connections: [...vault.connections.filter(c => c.id !== item.id), item],
      })
      audit?.(existing ? 'relink' : 'link', existing ? 'Updated a Money link' : 'Linked a Money login')
      return item
    })
    if (connection === 'pending') return { pending: true }
    if (connection) {
      await running.get(connection.id)
      await syncOne(connection)
    }
    return { pending: false }
  }

  let ticking = false
  async function tick() {
    if (!vault?.settings || ticking) return
    ticking = true
    try {
      const pending = vault.pending.filter(live)
      if (pending.length !== vault.pending.length) await change(() => saveVault({ ...vault, pending: vault.pending.filter(live) }))
      // Recover a completed Hosted Link when the owner closed the tab.
      for (const link of pending) await finish(link.id).catch(() => {})
      const due = vault.connections.filter(c => {
        if (c.archived) return false
        const last = cache.records[c.id]?.attempted
        if (!last) return true
        const catchUp = c.linkedAt + CATCH_UP
        return now() - last >= INTERVAL || (last < catchUp && now() >= catchUp)
      })
      await Promise.all(due.map(syncOne))
    } finally { ticking = false }
  }

  function score(value: number) {
    return change(async () => {
      if (!Number.isInteger(value) || value < 300 || value > 850) throw new FinanceError('Enter a score between 300 and 850.')
      const date = today()
      await saveCache({ ...cache, scores: [...cache.scores.filter(s => s.date !== date), { date, score: value }] })
      audit?.('score', 'Recorded a credit score')
      return { ok: true }
    })
  }
  return { configured: () => !!vault?.settings, status, configure, archive, start, finish, sync, tick, dashboard, netWorthHistory, score, today }
}

export type Finance = ReturnType<typeof createFinance>
