// Which agent accounts still run this checkout's MCP gateway by its old name (#419).
// The boot reconcile in bridge.ts syncs exactly these again, which writes the .ts name.
import { realpathSync } from 'node:fs'
import { basename, dirname } from 'node:path'

export const OLD_GATEWAY_NAME = 'mcp-gateway.mjs'

/** True when the arguments run `checkout`'s gateway as mcp-gateway.mjs; another checkout's is left alone. */
export function namesOldGateway(args: string[], checkout: string): boolean {
  const real = (p: string) => { try { return realpathSync(p) } catch { return null } }
  const here = real(checkout)
  return here !== null && args.some((a) => basename(a) === OLD_GATEWAY_NAME && real(dirname(a)) === here)
}

type Account = { id: string }

/**
 * The ids to sync again, judged by each account's own config (so a disabled account is
 * moved too, and a config already on the .ts name is never touched). Nothing outside
 * gateway mode, nothing when the configured script itself is the old name (every write
 * would name it again), and one account per config file, since Codex accounts can
 * share one config.toml. A config that cannot be read is skipped.
 */
export async function staleGatewayAccounts<A extends Account>({ mode, script, checkout, accounts, configuredArgs, source }: {
  mode: string
  script: string
  checkout: string
  accounts: A[]
  configuredArgs: (account: A) => Promise<string[] | null>
  source: (account: A) => string | null
}): Promise<string[]> {
  if (mode !== 'gateway' || basename(script) === OLD_GATEWAY_NAME) return []
  const stale: string[] = []
  const seen = new Set<string>()
  for (const account of accounts) {
    let args: string[] | null = null
    try { args = await configuredArgs(account) } catch { continue }
    if (!args || !namesOldGateway(args, checkout)) continue
    const file = source(account)
    if (file && seen.has(file)) continue
    if (file) seen.add(file)
    stale.push(account.id)
  }
  return stale
}
