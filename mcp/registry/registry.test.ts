// The rules the registry is built on: every tool has one entry and one handler, voice
// gets only what an entry opens, and the generated text names tools that exist. What the
// surfaces look like as a result is in surfaces.test.ts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { FAMILIES, gatewayTool, toolNamed } from './index.ts'
import { bindTools, entryProblems, lateTools, requireAttached } from './bind.ts'
import { gatewayInstructions, mcpInstructions } from './instructions.ts'
import { run } from './run.ts'
import { lists } from './lists.ts'
import { ANN, out, type ToolEntry, type ToolFamily } from './tool.ts'
import { liveVoiceTool, realtimeTools } from '../../chat/voice.ts'
import { createVoiceReads } from '../../home/voice/connectors.ts'
import { voiceRefusal } from '../../home/voice/outward.ts'

const entry = (rest: Partial<ToolEntry> = {}): ToolEntry => ({
  name: 'totem_demo_read', title: 'Read', description: 'Reads.', inputSchema: { type: 'object', properties: {} },
  outputSchema: out({}), annotations: ANN.readLocal, ...rest,
})
const family = (...tools: ToolEntry[]): ToolFamily => ({ id: 'demo', gateway: 'bridge', about: 'Demo', tools })
const handler = () => ({})
const every = FAMILIES.flatMap((f) => f.tools)

/** Runs `check` with one real tool's voice rule taken away. */
async function withoutVoice(name: string, check: () => unknown) {
  const { tool } = toolNamed(name)
  const rule = tool.voice
  assert.ok(rule, `${name} has a voice rule to lose`)
  delete tool.voice
  try { await check() } finally { tool.voice = rule }
}

test('a tool with no voice rule is refused by every voice lane', async () => {
  const name = 'totem_lists_list'
  const { tool } = toolNamed(name)
  const reads = createVoiceReads({ local: () => [tool], invoke: async () => 'read', gateway: async () => null, callRemote: async () => assert.fail('never leaves the bridge'), disabled: () => false })
  const signal = new AbortController().signal
  const chat = () => voiceRefusal({ name: 'lists__list', builtin: true, tool, args: {} })
  const live = () => realtimeTools([tool]).some((t) => t.name === name)

  assert.equal(chat(), null)
  assert.equal(await reads.read(name, {}, signal), 'read')
  assert.equal(live(), true)
  await withoutVoice(name, async () => {
    assert.match(chat(), /not available in a chat started by voice/)
    assert.equal(await reads.read(name, {}, signal), null)
    assert.deepEqual(await reads.find('lists', signal), [])
    assert.equal(live(), false)
    assert.equal(liveVoiceTool(name), false)
  })
})

test('a voice chat is refused a Totem tool nobody defined', () => {
  assert.match(voiceRefusal({ name: 'lists__no_such_tool', builtin: true }), /not available/)
  assert.equal(gatewayTool('browser__server_read'), null)
})

test('the speaker only reads', () => {
  const speaker = every.filter((t) => t.voice?.speaker)
  assert.ok(speaker.length)
  for (const t of speaker) assert.ok(t.annotations.readOnlyHint && !t.annotations.destructiveHint, t.name)
  assert.match(entryProblems(entry({ annotations: ANN.editLocal, voice: { speaker: true } })).join(), /the speaker only reads/)
})

test('binding refuses a missing, unknown or second handler', () => {
  const one = [family(entry())]
  assert.equal(bindTools([{ name: 'totem_demo_read', handler }], one)[0].family, 'demo')
  assert.throws(() => bindTools([], one), /totem_demo_read: an entry, but no handler/)
  assert.throws(() => bindTools([{ name: 'totem_demo_read', handler }, { name: 'totem_demo_gone', handler }], one), /totem_demo_gone: a handler, but no entry/)
  assert.throws(() => bindTools([{ name: 'totem_demo_read', handler }, { name: 'totem_demo_read', handler }], one), /totem_demo_read: two handlers/)
})

test('binding refuses an entry that does not say what it does', () => {
  assert.deepEqual(entryProblems(entry()), [])
  const { openWorldHint, ...three } = ANN.readLocal
  assert.match(entryProblems(entry({ annotations: three as any })).join(), /openWorldHint must be an explicit boolean/)
  assert.match(entryProblems(entry({ annotations: { ...ANN.readLocal, destructiveHint: true } })).join(), /cannot both be true/)
  assert.match(entryProblems(entry({ annotations: { ...ANN.readLocal, idempotentHint: false } })).join(), /idempotent/)
  assert.match(entryProblems(entry({ title: '' })).join(), /no title/)
  assert.match(entryProblems(entry({ outputSchema: { type: 'object', properties: {} } })).join(), /requires fetchedAt/)
  assert.throws(() => bindTools([{ name: 'totem_demo_read', handler }], [family(entry({ title: '' }))]), /no title/)
})

test('a family whose service comes later answers only once it is attached, and stops the boot until then', async () => {
  const late = lateTools(family(entry()), (session) => session.client)
  await assert.rejects(late.tools[0].handler({}, {}), /not ready yet/)
  assert.throws(requireAttached, /nothing to run them: demo/)
  assert.throws(() => late.attach({}), /no handler for totem_demo_read/)
  assert.throws(() => late.attach({ totem_demo_read: handler, totem_demo_gone: handler }), /no entry for totem_demo_gone/)
  late.attach({ totem_demo_read: (args, client) => ({ args, client }) })
  assert.deepEqual(await late.tools[0].handler({ a: 1 }, { client: 'x' }), { args: { a: 1 }, client: 'x' })
  requireAttached()
})

test('the server instructions name only tools that exist', () => {
  const gateway = gatewayInstructions()
  // The example of another server's tool is not one of Totem's.
  const named = [...gateway.matchAll(/\b([a-z0-9-]+__[a-z0-9_-]+)\b/g)].map((m) => m[1]).filter((n) => !n.startsWith('google-calendar__'))
  assert.ok(named.length > 10)
  for (const n of named) assert.ok(gatewayTool(n), `${n} in the gateway's instructions`)
  const mcp = [...mcpInstructions('').matchAll(/\btotem_[a-z0-9_]*[a-z0-9]\b(?!_?\*)/g)].map((m) => m[0])
  assert.ok(mcp.length > 5)
  for (const n of mcp) assert.ok(toolNamed(n), `${n} in the /mcp instructions`)
})

test('no two tools share a name on a surface', () => {
  const names = every.map((t) => t.name)
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [])
  const runNames = run.tools.map((t) => t.name)
  assert.deepEqual(runNames.filter((n, i) => runNames.indexOf(n) !== i), [])
  assert.ok(lists.tools.every((t) => gatewayTool(`lists__${t.name.replace('totem_lists_', '')}`) === t))
})
