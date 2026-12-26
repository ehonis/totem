// Local agent edits use the dashboard's queue, including when MCP is off.
// Example: echo '{"name":"Walk"}' | node habits/cli.ts create
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { json } from 'node:stream/consumers'
import { parseEnv } from 'node:util'

const routes = new Map([
  ['log', ['POST', '/log']],
  ['create', ['POST', '']],
  ['update', ['PATCH', '']],
  ['delete', ['DELETE', '']],
  ['reorder', ['POST', '/reorder']],
])

async function edit() {
  const route = routes.get(process.argv[2])
  if (!route) throw new Error('Expected log, create, update, delete or reorder')
  const [method, suffix] = route
  // Some agent shells filter secret variables. Read the local bridge settings
  // without loading the checkout's other credentials into the environment.
  let settings: NodeJS.ProcessEnv = {}
  if (!process.env.BRIDGE_SECRET || !process.env.BRIDGE_PORT) {
    try { settings = parseEnv(readFileSync(join(import.meta.dirname, '..', '.env'), 'utf8')) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  const secret = process.env.BRIDGE_SECRET || settings.BRIDGE_SECRET
  const port = Number(process.env.BRIDGE_PORT || settings.BRIDGE_PORT || 8787)
  if (!secret || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('The local bridge needs BRIDGE_SECRET and a valid port')
  }
  const body = await json(process.stdin)
  const response = await fetch(`http://127.0.0.1:${port}/api/habits${suffix}`, {
    method, redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  await response.body?.cancel().catch(() => {})
  if (!response.ok) throw new Error(`Bridge returned HTTP ${response.status}`)
  console.log('Habit edit saved')
}

edit().catch(() => {
  // A parser or HTTP error can include part of the note or a header.
  console.error('Habit edit could not be confirmed. Check the dashboard before retrying.')
  process.exitCode = 1
})
