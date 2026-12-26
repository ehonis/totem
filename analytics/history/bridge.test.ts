// Run with: node --test analytics/history/bridge.test.ts
//
// Page opens against a real bridge.ts: only a known page and client are kept, nothing
// else sent with them is, and nobody signed out can add one. The bridge runs from a
// shadow checkout with its own data/, on its own port, with no scheduler.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bridgePort, untilListening } from '../../scripts/test-bridge.ts'
import { openHistoryStore } from './store.ts'

const REPO = fileURLToPath(new URL('../../', import.meta.url))
const SECRET = 'analytics-history-test-secret'
const B: Record<string, any> = {}

const open = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${SECRET}` }) => fetch(`${B.base}/api/analytics/page-opens`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
}).then((res) => res.status)

before(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-page-opens-')))
  B.root = root
  for (const entry of readdirSync(REPO)) {
    if (entry === 'data' || entry === '.env' || entry === '.git' || entry === 'AGENTS.local.md') continue
    symlinkSync(join(REPO, entry), join(root, entry))
  }
  mkdirSync(join(root, 'data'))
  mkdirSync(join(root, 'user-home'))
  writeFileSync(join(root, 'data', 'auth.json'), '{}')
  B.file = join(root, 'data', 'analytics-history.db')
  for (let state = ''; state !== 'up';) {
    const port = await bridgePort()
    let output = ''
    const child = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(root, 'bridge.ts')], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: join(root, 'user-home'), BRIDGE_PORT: String(port), BRIDGE_SECRET: SECRET, BRIDGE_NO_SCHEDULER: '1', AGENT_CWD: root },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    B.child = child
    child.stdout.on('data', (d) => { output += d })
    child.stderr.on('data', (d) => { output += d })
    state = await untilListening(child, port, () => output)
    B.base = `http://127.0.0.1:${port}`
  }
})

after(async () => {
  if (B.child && B.child.exitCode === null && B.child.signalCode === null) {
    const gone = new Promise((resolve) => B.child.once('exit', resolve))
    B.child.kill('SIGTERM')
    const hard = setTimeout(() => B.child.kill('SIGKILL'), 3000)
    await gone
    clearTimeout(hard)
  }
  if (B.root) rmSync(B.root, { recursive: true, force: true })
})

test('a page open is kept as its id, its client and the time, and nothing else is accepted', async () => {
  assert.equal(await open({ page: 'chat', client: 'web' }, {}), 401)
  assert.equal(await open({ page: '/chat?thread=abc', client: 'web' }), 400)
  assert.equal(await open({ page: 'chat', client: 'curl' }), 400)
  assert.equal(await open({}), 400)
  assert.ok(!existsSync(B.file), 'nothing refused reaches the file')
  const before = Date.now()
  assert.equal(await open({ page: 'habits', client: 'app', ts: 5, title: 'private' }), 200)
  assert.equal(await open({ page: 'settings', client: 'desktop' }), 200)
  // The answer does not wait for the write.
  let kept: any[] = []
  for (const end = Date.now() + 10_000; kept.length < 2 && Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    // Opened as the bridge makes it, a new file can refuse the bridge's write as locked.
    if (!existsSync(`${B.file}-wal`)) continue
    try {
      const store = openHistoryStore({ file: B.file })
      kept = store.pageOpens()
      store.close()
    } catch { /* still being made */ }
  }
  assert.deepEqual(kept.map((row) => [Object.keys(row).join(), row.page, row.client]), [['ts,page,client', 'habits', 'app'], ['ts,page,client', 'settings', 'desktop']])
  assert.ok(kept.every((row) => row.ts >= before && row.ts <= Date.now()))
})
