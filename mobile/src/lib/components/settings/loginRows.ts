// What Settings → Usage and → Providers say about a login, on the web and in the app
// (copied byte for byte to mobile/src/lib/components/settings/loginRows.ts).
//
// A login is named once and its email is written once. A word of state shows only when
// something is wrong or running out; the state itself is the bridge's own reading
// (ai-usage/pools.ts), never worked out here.
import { providerGroups, whenLabel } from '../../usagePools'
import type { UsageAccount, UsageMeter } from '../../usagePools'

const DRIVER_NAMES: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
  cursor: 'Grok Build',
  opencode: 'OpenCode',
}

/** The driver behind an account id: `claude_work` runs on `claude`. */
export const driverOfId = (id: string) => {
  const base = String(id || '').split(/[_:]/)[0]
  return DRIVER_NAMES[id] ? id : DRIVER_NAMES[base] ? base : id
}

/** What a provider is called: "Claude", and "Claude (work)" for a second account of it. */
export function driverName(id: string): string {
  if (DRIVER_NAMES[id]) return DRIVER_NAMES[id]
  const driver = driverOfId(id)
  if (driver === id) return id
  const rest = id.slice(driver.length + 1).replace(/[_:]+/g, ' ').trim()
  return rest ? `${DRIVER_NAMES[driver]} (${rest})` : DRIVER_NAMES[driver]
}

export type Tone = '' | 'warn' | 'bad' | 'off'
export interface State { word: string; tone: Tone }
const QUIET: State = { word: '', tone: '' }

// Whole words only: the plan "max" is not already said by max@example.com.
const words = (text: string) => ` ${text.toLowerCase().split(/[\s()·,]+/).filter(Boolean).join(' ')} `
const has = (text: string, part: string) => words(text).includes(words(part))
/** The parts worth saying after a title: nothing empty, and nothing already said. */
function saysOnce(title: string, parts: (string | null | undefined)[]): string {
  const out: string[] = []
  for (const part of parts) {
    const text = String(part || '').trim()
    if (text && !has(title, text) && !out.some((said) => has(said, text))) out.push(text)
  }
  return out.join(' · ')
}

// ---- Usage: one row per login, from the live snapshot ----

export interface LoginRow {
  id: string
  driver: string
  title: string
  /** Provider, email, organisation and plan, each only when the title does not say it. */
  line: string
  state: State
  /** Why it could not be read, or how old the reading is. */
  problem: string
  meters: UsageMeter[]
  notes: string
  url: string
}

export function loginState(a: UsageAccount, now = Date.now()): State {
  switch (a.state) {
    case 'error': return { word: a.authProblem ? 'Sign in again' : 'Can’t read', tone: 'bad' }
    case 'limited': return { word: a.limitedUntil ? `Limited, back ${whenLabel(a.limitedUntil, now)}` : 'Limited', tone: 'bad' }
    case 'disabled': return { word: 'Off', tone: 'off' }
    case 'low': return { word: 'Low', tone: 'warn' }
    default: return QUIET
  }
}

const clock = (ts?: number) => (ts ? new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '')

export function loginRow(a: UsageAccount & { org?: string | null; notes?: string[]; staleError?: string; detailUrl?: string }, provider: string, now = Date.now()): LoginRow {
  const named = String(a.displayName || a.label || '').trim()
  const title = named || a.email || provider
  const failed = a.state === 'error'
  return {
    id: a.id,
    driver: a.backend,
    title,
    line: saysOnce(title, [provider, a.email, a.org, a.plan]),
    state: loginState(a, now),
    problem: failed ? String(a.error || a.statusReason || 'The last read failed.')
      : a.stale ? `${a.fetchedAt ? `As of ${clock(a.fetchedAt)}. ` : ''}The latest read failed${a.staleError ? `: ${a.staleError}` : '.'}`
        : '',
    meters: failed || a.state === 'disabled' ? [] : (a.meters || []).filter((m) => typeof m.remainingPct === 'number'),
    notes: (a.notes || []).join(' · '),
    url: a.detailUrl || '',
  }
}

/** Every login the snapshot shows (a hidden one is left out), grouped by provider in the usual order. */
export const loginRows = (snapshot: any, now = Date.now()): LoginRow[] =>
  providerGroups(snapshot, { all: true }).flatMap((g) => g.accounts.map((a) => loginRow(a as any, g.name, now)))

/** A window's own state, by what is left in it: the same lines the bridge draws. */
export function meterState(left?: number | null): State {
  if (left == null) return QUIET
  if (Math.round(left) <= 0) return { word: 'Used up', tone: 'bad' }
  return left < 25 ? { word: 'Low', tone: left < 10 ? 'bad' : 'warn' } : QUIET
}

/** What is left, in words; nothing at zero, where `meterState` already says "Used up". */
export const leftWords = (left?: number | null) => (left == null ? 'No reading' : Math.round(left) <= 0 ? '' : `${Math.round(left)}% left`)
export const resetWords = (m: UsageMeter, now = Date.now()) => (m.resetsAt ? `Resets ${whenLabel(m.resetsAt, now)}` : '')

// ---- Providers: one row per account, from /api/connections ----

export interface AccountFacts {
  name?: string
  driver?: string
  id?: string
  cli?: string
  enabled?: boolean
  installed?: boolean
  authenticated?: boolean | null
  account?: { email?: string | null; plan?: string | null; organization?: string | null } | null
}

/** Who is signed in and on what plan, or what the CLI is when it does not say. */
export function accountLine(p: AccountFacts): string {
  if (!p.installed) return `${p.cli || 'Its CLI'} not found`
  const named = p.name || ''
  const said = saysOnce(named, [driverName(p.driver || p.id || ''), p.account?.email, p.account?.plan || p.account?.organization])
  // Not beside "Not signed in", which `accountState` says.
  return said || (p.account?.email || p.authenticated === false ? '' : 'Signs in from its own CLI')
}

/** Said only when the account cannot answer; quietly when it is switched off, since nothing asks it. */
export function accountState(p: AccountFacts): State {
  const tone: Tone = p.enabled === false ? 'off' : 'bad'
  if (!p.installed) return { word: 'Not installed', tone }
  if (p.authenticated === false) return { word: 'Not signed in', tone }
  return QUIET
}
