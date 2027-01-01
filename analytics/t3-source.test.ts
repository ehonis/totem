import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WebSocketServer } from 'ws'
import { parseRange } from './range.ts'
import { readUsage } from './t3-source.ts'

test('the local reader keeps the primary result on a failed comparison and revokes its session', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'analytics-reader-'))
  const old = process.env
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  t.after(() => {
    process.env = old
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  await once(server, 'listening')
  process.env = { ...old, HOME: dir, T3CODE_HOME: join(dir, '.t3') }
  mkdirSync(join(dir, '.t3/userdata'), { recursive: true })
  mkdirSync(join(dir, '.local/bin'), { recursive: true })
  writeFileSync(join(dir, '.t3/userdata/server-runtime.json'), JSON.stringify(server.address()))
  writeFileSync(join(dir, '.local/bin/t3'), `#!/bin/sh
case "$*" in
  "auth session issue --scope diagnostics:read --ttl 1m --label Totem Analytics --json") echo '{"token":"test","sessionId":"temporary"}' ;;
  "auth session revoke temporary") echo revoked >> "$HOME/log" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 })
  const calls = []
  server.on('connection', (ws, req) => {
    assert.equal(req.headers.authorization, 'Bearer test')
    ws.on('message', data => {
      const { id, tag, payload } = JSON.parse(data.toString())
      assert.equal(tag, 'server.getUsageSummary')
      calls.push(payload)
      const exit = id === '1' ? { _tag: 'Success', value: { ...payload, contractVersion: 6, sources: [], buckets: [] } } : { _tag: 'Failure' }
      ws.send(JSON.stringify({ _tag: 'Exit', requestId: id, exit }))
    })
  })
  const file = join(dir, 'config.json')
  const range = parseRange({ from: '2026-05-02', to: '2026-05-03', compare: 'previous' },
    { tz: 'America/Chicago', now: Date.parse('2026-05-04T12:00Z') })
  assert.deepEqual(await readUsage(range, file), {})
  writeFileSync(file, JSON.stringify({ hosts: ['-bad'] }))
  await assert.rejects(readUsage(range, file), /Invalid T3 usage hosts/)
  writeFileSync(file, JSON.stringify({ hosts: ['local', 'local'] }))
  const logs: string[] = []
  const { machines } = await readUsage(range, file, msg => logs.push(msg))
  assert.deepEqual(logs, ['analytics: T3 Code on local: comparison unavailable'])
  assert.deepEqual(calls, [range, range.previous].map(({ from, to }) => ({
    sinceDay: from, untilDay: to, timeZone: range.tz, awaitRefresh: true,
  })))
  assert.deepEqual(machines, [{ days: 92, summaries: [{ ...calls[0], contractVersion: 6, sources: [], buckets: [] }] }])
  assert.equal(readFileSync(join(dir, 'log'), 'utf8'), 'revoked\n')
})
