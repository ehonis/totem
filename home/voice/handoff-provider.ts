// home/voice/handoff-provider.ts — which account a voice hand-off's chat runs on
// (docs/home.md → Voice). Pure: the bridge supplies each account's health and the
// usage snapshot.
//
// A healthy Claude account first (signed in, not out of usage), the chosen one before
// the rest, since Claude asks before every connector, browser and web call; else Codex,
// which the bridge runs isolated; else a Claude account that looks unwell; Cursor and
// OpenCode never.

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
