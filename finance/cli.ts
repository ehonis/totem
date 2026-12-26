#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs, parseEnv } from 'node:util'

const usage = 'node finance/cli.ts status|accounts|balances|transactions|cashflow|holdings|liabilities|networth|upcoming|subscriptions|sync [--days N] [--account ID] [--category TEXT] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--group month|category|merchant]'

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      days: { type: 'string' }, account: { type: 'string' }, category: { type: 'string' },
      group: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, help: { type: 'boolean' },
    },
  })
  if (values.help) return console.log(usage)
  const [command] = positionals
  if (positionals.length !== 1 || !/^(status|accounts|balances|transactions|cashflow|holdings|liabilities|networth|upcoming|subscriptions|sync)$/.test(command)) {
    throw new Error(usage)
  }
  let env: Record<string, string> = {}
  try { env = parseEnv(readFileSync(join(import.meta.dirname, '..', '.env'), 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('Cannot read bridge configuration.') }
  const { BRIDGE_SECRET, BRIDGE_PORT = '8787' } = { ...env, ...process.env }
  if (!BRIDGE_SECRET) throw new Error('Set BRIDGE_SECRET for the local bridge.')
  const url = new URL('http://127.0.0.1:' + Number(BRIDGE_PORT) + '/api/finance/' + command)
  for (const [key, value] of Object.entries(values)) url.searchParams.set(key, String(value))
  const sync = command === 'sync'
  const response = await fetch(url, {
    method: sync ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(180000),
    headers: { authorization: 'Bearer ' + BRIDGE_SECRET, 'content-type': 'application/json' },
    body: sync ? '{}' : undefined,
  })
  const result = await response.json() as { ok?: boolean }
  if (!response.ok || result.ok === false) process.exitCode = 1
  console.log(JSON.stringify(result, null, 2))
}

main().catch(error => {
  console.error(JSON.stringify({ error: error.message }))
  process.exitCode = 1
})
