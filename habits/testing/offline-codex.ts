// Stand-in for one restricted exec. The test writes it to the fixture's PATH.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { text } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'

const prompt = await text(process.stdin)
const marker = prompt.match(/HABIT_EDITS_[a-f0-9-]+:/)?.[0]
const { edits, incomplete, limit, probe } = JSON.parse(readFileSync('agent-input.json', 'utf8'))
if (probe) {
  assert.equal(marker, undefined)
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'No edit grant' } }))
  console.log(JSON.stringify({ type: 'turn.completed' }))
  process.exit(0)
}
assert.ok(marker)
assert.doesNotMatch(prompt, /habits\/cli\.ts|rewrite the whole file/)
assert.equal(process.argv[process.argv.indexOf('--sandbox') + 1], 'workspace-write')
assert.ok(!process.argv.some(arg => arg.includes('network_access=true')))
assert.equal(process.env.BRIDGE_SECRET, undefined)
assert.equal(process.env.SPANISH_PRACTICE_TOKEN, undefined)
Socket.prototype.connect = () => { throw Object.assign(new Error('Offline'), { code: 'EPERM' }) }
assert.throws(() => new Socket().connect(Number(process.env.BRIDGE_PORT), '127.0.0.1'), { code: 'EPERM' })

writeFileSync('agent-ready', '')
for (let i = 0; existsSync('hold-agent') && i < 500; i++) await delay(10)
assert.ok(!existsSync('hold-agent'))
if (limit) {
  console.log(JSON.stringify({ type: 'turn.failed', error: { message: 'Usage limit reached. Try again later.' } }))
  process.exit(0)
}
const reply = marker + JSON.stringify(edits)
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: reply } }))
if (!incomplete) console.log(JSON.stringify({ type: 'turn.completed' }))
