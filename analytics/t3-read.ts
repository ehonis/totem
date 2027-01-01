// Runs on the T3 machine, locally or over SSH stdin. Like "t3 usage cost", but the CLI
// hardcodes UTC. Ask the same RPC as UsagePage with the dashboard's calendar instead.
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const data = join(process.env.T3CODE_HOME || join(homedir(), '.t3'), 'userdata')
const read = name => JSON.parse(readFileSync(join(data, name), 'utf8'))
const { port } = read('server-runtime.json')
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid T3 port')
const request = JSON.parse(Buffer.from(process.argv[2], 'base64').toString())
let days: number | 'unlimited' = 92
try { days = read('settings.json').usageHistoryRetentionDays ?? days } catch (error) {
  if (error.code !== 'ENOENT') throw error
}
const installed = join(homedir(), '.local/bin/t3')
const cli = (...args: string[]) => execFileSync(existsSync(installed) ? installed : 't3', ['auth', 'session', ...args],
  { encoding: 'utf8', timeout: 6000, stdio: ['ignore', 'pipe', 'ignore'] })
const session = JSON.parse(cli('issue', '--scope', 'diagnostics:read', '--ttl', '1m', '--label', 'Totem Analytics', '--json'))
try {
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?orchestrationProtocol=2', {
    headers: { authorization: 'Bearer ' + session.token },
  } as any)
  const summaries: unknown[] = []
  const timer = setTimeout(() => ws.close(), 26_000)
  try {
    await new Promise<void>((resolve, reject) => {
      const send = () => ws.send(JSON.stringify({
        _tag: 'Request', id: String(summaries.length + 1), tag: 'server.getUsageSummary',
        payload: request[summaries.length], headers: [],
      }))
      ws.onopen = send
      ws.onclose = ws.onerror = () => reject(Error('T3 disconnected'))
      ws.onmessage = event => {
        try {
          const reply = JSON.parse(String(event.data))
          if (reply._tag === 'Ping') return ws.send('{"_tag":"Pong"}')
          if (reply._tag !== 'Exit' || reply.requestId !== String(summaries.length + 1)) return
          if (reply.exit._tag !== 'Success') throw Error('T3 usage failed')
          summaries.push(reply.exit.value)
          if (summaries.length < request.length) send()
          else resolve()
        } catch (e) { reject(e) }
      }
    })
  } catch (error) {
    if (!summaries.length) throw error
  } finally {
    clearTimeout(timer)
    ws.close()
  }
  console.log(JSON.stringify({ days, summaries }))
} finally {
  try { cli('revoke', session.sessionId) } catch { /* Expires within a minute even on disconnect. */ }
}
