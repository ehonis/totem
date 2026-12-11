// home/voice/handoff-provider.ts — which account a voice hand-off's chat runs on
// (docs/home.md → Voice). Pure: the bridge supplies each account's health and the
// usage snapshot.
//
// A healthy Claude account first (signed in, not out of usage), the chosen one before
// the rest, on Opus (Sonnet when Opus is spent); else Codex on its own default model;
// else a Claude account that looks unwell; Grok Build and OpenCode never. Every one runs
// at Full access like any chat (docs/home.md → Voice).

/** The model a voice hand-off runs on: the strongest Claude, and Sonnet once its Opus allowance is spent. */
export const HANDOFF_MODEL = 'claude-opus-5-5'
export const HANDOFF_FALLBACK_MODEL = 'claude-sonnet-5-5'

const norm = (path) => String(path || '').replace(/\/+$/, '')

/** The usage snapshot's account for a CLI account's home, if the snapshot has one. */
export function usageFor(accounts, { driver, home }) {
  const want = norm(home)
  if (!want) return null
  return (Array.isArray(accounts) ? accounts : []).find((a) => a?.backend === driver && a.home && norm(a.home) === want) || null
}

/** Signed in (or no way to tell) and not out of usage in the last poll. */
export function accountHealthy({ healthState, usage }) {
  if (healthState !== 'ready' && healthState !== 'unknown') return false
  return !(usage && usage.state === 'limited')
}

/** Whether the usage snapshot says the account's Opus allowance is used up (any meter scoped to Opus at 0%). */
export function opusSpent(usage) {
  const meters = Array.isArray(usage?.meters) ? usage.meters : []
  const left = (m) => (Number.isFinite(m?.remainingPct) ? m.remainingPct : Number.isFinite(m?.usedPct) ? 100 - m.usedPct : null)
  return meters.some((m) => /opus/i.test(`${m?.key ?? ''} ${m?.label ?? ''}`) && left(m) !== null && left(m) <= 0)
}

const hasOpusMeter = (usage) => (Array.isArray(usage?.meters) ? usage.meters : []).some((m) => /opus/i.test(`${m?.key ?? ''} ${m?.label ?? ''}`))

/**
 * The model for a hand-off on `driver`: Opus on Claude unless spent, then Sonnet; null
 * (the account's default) elsewhere. With no reading for the account itself (CLIProxy
 * pools the logins, and their snapshot rows carry no home), Opus counts as spent when
 * every routable CLIProxy Claude login that reports an Opus meter has it at 0%.
 */
export function handoffModel({ driver, usage = null, accounts = [] }: { driver: string; usage?: any; accounts?: any[] }) {
  if (driver !== 'claude') return null
  if (usage) return opusSpent(usage) ? HANDOFF_FALLBACK_MODEL : HANDOFF_MODEL
  // Only the proxy's logins it can route to now (ai-usage/pools.ts `usable`): another says nothing about
  // the Opus the run will get, and a local account is not in the pool at all.
  const pool = (Array.isArray(accounts) ? accounts : []).filter((a) => a?.backend === 'claude' && a.source === 'cliproxy' && (a.state === 'ok' || a.state === 'low') && hasOpusMeter(a))
  return pool.length && pool.every(opusSpent) ? HANDOFF_FALLBACK_MODEL : HANDOFF_MODEL
}

/**
 * The account id, or throws a 409 the lane speaks as "can't hand that off".
 * `healthy(id)` may be async.
 */
export async function pickHandoffProvider({ chosen, enabled = [], driverOf, healthy }) {
  const of = (driver) => [chosen, ...enabled].filter((id, i, all) => id && driverOf(id) === driver && all.indexOf(id) === i)
  const claude = of('claude')
  for (const id of claude) if (await healthy(id)) return id
  const codex = of('codex')
  if (codex.length) return codex[0]
  if (claude.length) return claude[0]
  throw Object.assign(new Error('a voice hand-off needs a Claude or Codex account'), { status: 409, code: 'handoff_provider' })
}
