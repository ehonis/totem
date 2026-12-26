// Run with: node --test totems/report-bridge.test.ts
//
// A totem's run against a real bridge.ts: its whole report lands in its chat, line
// breaks kept, while the run history keeps the short preview. Claude Code is a fake.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeTree, shadowCheckout, startBridge } from '../scripts/test-bridge.ts'

const SECRET = 'totem-report-bridge-test-secret'
const REPORT = `# Report\n\n${Array.from({ length: 40 }, (_, i) => `- finding ${i + 1}, said in full`).join('\n')}\n\nThe last line.`

test("a totem's whole report is posted to its chat", { timeout: 60_000 }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-report-')))
  let bridge
  try {
    shadowCheckout(root)
    mkdirSync(join(root, 'data'))
    mkdirSync(join(root, 'user-home'))
    const claude = join(root, 'user-home', 'fake-claude.cjs')
    writeFileSync(claude, `#!/usr/bin/env node
if (process.argv[2] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })); process.exit(0) }
const text = ${JSON.stringify(REPORT)}
const done = () => { console.log(JSON.stringify({ type: 'result', subtype: 'success', session_id: 's', result: text, usage: { input_tokens: 1, output_tokens: 1 } })); process.exit(0) }
console.log(JSON.stringify({ type: 'assistant', session_id: 's', parent_tool_use_id: null, message: { model: 'claude-sonnet-5-5', content: [{ type: 'text', text }] } }))
if (process.argv.includes('--input-format')) process.stdin.once('data', done); else done()
`, { mode: 0o755 })
    writeFileSync(join(root, 'data', 'provider-config.json'), JSON.stringify({ defaultProvider: 'claude', enabledProviders: ['claude'], instances: { claude: { driver: 'claude', config: { binaryPath: claude } } } }))
    bridge = await startBridge(root, { HOME: join(root, 'user-home'), BRIDGE_SECRET: SECRET, AGENT_CWD: root })
    const api = async (path, body?) => {
      const r = await fetch(`${bridge.base}${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
      const text = await r.text()
      assert.equal(r.status, 200, `${path}: ${text}`)
      return JSON.parse(text)
    }
    const { job } = await api('/api/jobs', { name: 'Reporter', prompt: 'Report.', schedule: { type: 'daily', time: '09:00' } })
    const { run } = await api('/api/jobs/run', { id: job.id })
    assert.equal(run.status, 'ok', JSON.stringify(run))
    assert.ok(run.preview.length <= 400)
    const thread = await api(`/api/threads/totem-${job.id}`)
    assert.equal((thread.thread || thread).messages.at(-1).content, REPORT)
  } finally {
    await bridge?.stop()
    await removeTree(root)
  }
})
