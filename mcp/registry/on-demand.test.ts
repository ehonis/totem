// Run with: node --test mcp/registry/on-demand.test.ts
//
// An app listed on demand (on-demand.ts), against the gateway itself: what is listed, when it is
// not, and that a call through `<app>__call_tool` meets what a direct call of the real tool does.
import assert from 'node:assert/strict'
import test from 'node:test'
import { approvalPart, permissionResult } from '../../chat/approvals.ts'
import { chatToolFromClaude, describeMcpCall } from '../../chat/tools.ts'
import { normalizeWaitSpec } from '../../chat/waits.ts'
import { Gateway } from '../../mcp-gateway.ts'
import { findTools, realCall } from './on-demand.ts'
// By URL, so the root typecheck does not follow it into web/'s own config.
const { approvalAction, approvalRequest } = await import(new URL('../../web/src/chat/approvals.ts', import.meta.url).href)

const TOOLS = [
  { name: 'list-domains', description: 'List every sending domain.', annotations: { readOnlyHint: true } },
  { name: 'send-email', description: 'Send one email.', inputSchema: { type: 'object', properties: { to: { type: 'string' } } } },
  { name: 'remove-domain', description: 'Remove a sending domain.' },
  { name: 'resend_get_usage', description: 'How much was sent.', annotations: { readOnlyHint: true } },
]
const RUN = { apps: ['resend'], off: ['resend__remove-domain'] }

/** A gateway with Resend and a helpdesk, started as the bridge says a run is. */
async function gatewayFor(run: unknown, { client = 'claude-code', tools = TOOLS, servers = {} }: { client?: unknown; tools?: any[]; servers?: any } = {}) {
  const calls: { name: string; args: any }[] = []
  const counted: string[] = []
  const app = (list: any[]) => ({ client: { async start() {}, async listTools() { return list }, async callTool(name: string, args: any) { calls.push({ name, args }); return { content: [{ type: 'text', text: `ran ${name}` }] } }, close() {} } })
  const gateway = new Gateway({ servers: { resend: app(tools), helpdesk: app([{ name: 'get_ticket' }]), ...servers } }, { builtins: false, recordTool: (name) => { counted.push(name) } })
  gateway.startRun(client, typeof run === 'string' ? run : JSON.stringify(run))
  await gateway.connectAll()
  const listed = () => gateway.listedTools().map((t) => t.name)
  const call = (tool: unknown, args?: unknown) => gateway.callTool('resend__call_tool', { tool, ...(args === undefined ? {} : { arguments: args }) })
  const find = async (query?: string) => JSON.parse((await gateway.callTool('resend__find_tools', query === undefined ? {} : { query })).content[0].text)
  return { gateway, calls, counted, listed, call, find }
}
const FULL = ['resend__list-domains', 'resend__send-email', 'resend__remove-domain', 'resend__get_usage', 'helpdesk__get_ticket']

test('an app on demand is two tools, and every other app is listed as before', async () => {
  assert.deepEqual((await gatewayFor(RUN)).listed(), ['resend__find_tools', 'resend__call_tool', 'helpdesk__get_ticket'])
})

test('whatever is missing or odd, and any client but Claude Code, gets the full list', async () => {
  for (const run of ['', 'null', '{', '[]', '{"apps":["resend"]}', '{"apps":"resend","off":[]}', { ...RUN, off: [1] }, { ...RUN, apps: [] }, { ...RUN, apps: ['stripe'] }]) {
    assert.deepEqual((await gatewayFor(run)).listed(), FULL, JSON.stringify(run))
  }
  for (const client of [null, '', 'codex-mcp-client', 'opencode', 'antigravity-client', { name: 'claude-code' }]) assert.deepEqual((await gatewayFor(RUN, { client })).listed(), FULL, String(client))
  const own = await gatewayFor(RUN, { tools: [...TOOLS, { name: 'call_tool' }] })
  assert.deepEqual(own.listed(), [...FULL.slice(0, 4), 'resend__call_tool', 'helpdesk__get_ticket'], 'an app with a tool so named')
  await own.call('send-email')
  assert.deepEqual(own.calls, [{ name: 'call_tool', args: { tool: 'send-email' } }], 'and that tool is its own')
})

test('call_tool runs and counts the real tool, by any name it has had', async () => {
  const { call, calls, counted } = await gatewayFor(RUN)
  await call('resend__send-email', { to: 'a' })
  await call('send-email', '{"to":"b"}')
  await call('mcp__totem-gateway__resend__list-domains')
  await call('resend__resend_get_usage')
  await call('get_usage')
  assert.deepEqual(calls, [{ name: 'send-email', args: { to: 'a' } }, { name: 'send-email', args: { to: 'b' } }, { name: 'list-domains', args: {} }, { name: 'resend_get_usage', args: {} }, { name: 'resend_get_usage', args: {} }])
  assert.deepEqual(counted, ['resend__send-email', 'resend__send-email', 'resend__list-domains', 'resend__resend_get_usage', 'resend__resend_get_usage'])
})

test('a switched-off tool is not found and does not run, under any of its names', async () => {
  const { gateway, call, calls, find } = await gatewayFor({ ...RUN, off: ['resend__remove-domain', 'resend__resend_get_usage'] })
  for (const name of ['resend__remove-domain', 'remove-domain', 'get_usage', 'resend_get_usage', 'resend__resend_get_usage']) await assert.rejects(call(name), /switched off/, name)
  await assert.rejects(gateway.callTool('resend__remove-domain', {}), /switched off/, 'nor by its own name')
  assert.deepEqual(calls, [])
  const all = await find()
  assert.equal(all.total, 2)
  assert.doesNotMatch(JSON.stringify([all, await find('remove a domain'), await find('resend__remove-domain')]), /remove-domain:|"name":"resend__remove-domain"/)
})

test('call_tool reaches no other app, no other wrapper and no made-up tool', async () => {
  const { call, calls } = await gatewayFor(RUN)
  for (const name of ['helpdesk__get_ticket', 'resend__helpdesk__get_ticket', 'resend__call_tool', 'call_tool', 'resend__find_tools', 'Send-Email', '', undefined, 7, ['send-email']]) await assert.rejects(call(name), /unknown tool.*resend__find_tools/, String(name))
  for (const args of ['x', '[]', [], 3, 'null']) await assert.rejects(call('send-email', args), /arguments must be an object/, JSON.stringify(args))
  assert.deepEqual(calls, [])
})

test('arguments left beside "tool" are refused in words the model can act on, never dropped', async () => {
  const { gateway, calls } = await gatewayFor(RUN)
  await assert.rejects(gateway.callTool('resend__call_tool', { tool: 'send-email', to: 'a', arguments: { subject: 'b' }, cc: 'c' }), /nothing was run.*move to, cc inside "arguments"/)
  assert.deepEqual(calls, [])
})

test('a voice run is refused a write and allowed a read, as by a direct call', async (t) => {
  process.env.TOTEM_RUN_VOICE = '1'
  t.after(() => { delete process.env.TOTEM_RUN_VOICE })
  const { gateway, call, calls, counted } = await gatewayFor(RUN)
  const said = async (run: Promise<unknown>) => run.then(() => 'ran', (e) => e.message)
  for (const name of ['send-email', 'list-domains']) assert.equal(await said(call(name)), await said(gateway.callTool(`resend__${name}`, {})), name)
  assert.match(await said(call('send-email')), /not available in a chat started by voice/)
  assert.deepEqual(calls.map((c) => c.name), ['list-domains', 'list-domains'])
  assert.deepEqual([...new Set(counted)], ['resend__send-email', 'resend__list-domains'])
})

test('a call waits for its app to connect, and a routed one for its route', async () => {
  const { gateway } = await gatewayFor(RUN)
  gateway.settled = false
  assert.equal(gateway.callReady('resend__call_tool', { tool: 'send-email' }), true)
  assert.equal(gateway.callReady('resend__call_tool', { tool: 'not-yet' }), false)
  gateway.manifest.servers.elsewhere = { url: 'https://example.com/mcp', enabled: true, route: { for: 'resend', match: { team: 'x' } } }
  assert.equal(gateway.callReady('resend__call_tool', { tool: 'send-email', arguments: { team: 'x' } }), false)
  assert.equal(gateway.callReady('resend__call_tool', { tool: 'send-email', arguments: { team: 'y' } }), true)
})

test('find_tools answers with names, ranked matches with their arguments, or everything', async () => {
  const { find, counted } = await gatewayFor(RUN)
  assert.deepEqual((await find()).tools, ['resend__list-domains: List every sending domain.', 'resend__send-email: Send one email.', 'resend__get_usage: How much was sent.'])
  const send = await find('send an email')
  assert.deepEqual([send.matches[0].name, send.matches[0].arguments], ['resend__send-email', TOOLS[1].inputSchema])
  assert.equal((await find('list domain')).matches[0].name, 'resend__list-domains')
  assert.deepEqual((await find('list-domains')).matches.map((m) => [m.name, m.readOnly]), [['resend__list-domains', true]])
  assert.equal((await find('zebra')).tools.length, 3)
  assert.deepEqual(counted, [], 'looking is not a call of the app')
  const many: any = findTools('big', Array.from({ length: 40 }, (_, i) => ({ name: `big__get_thing_${i}` })), 'get thing')
  assert.deepEqual([many.matches.length, many.more.length], [8, 24])
})

test('find_tools goes by the words that say something, in the singular or the plural', () => {
  const tools = Object.entries({
    stripe_api_details: 'Get the details of a method of the API.', stripe_api_read: 'Read customers, invoices, charges and refunds.',
    stripe_api_write: 'Create or update charges, refunds and payment links.', convert_currency: 'Convert an amount to a currency, or look up a rate.',
  }).map(([name, description]) => ({ name: `stripe__${name}`, description: `[stripe] ${description}` }))
  const found = (query: string) => (findTools('stripe', tools, query) as any).matches.map((m) => m.name.slice(8))
  assert.deepEqual(found('issue a refund'), ['stripe_api_read', 'stripe_api_write'])
  assert.equal(found('look up a customer or invoice')[0], 'stripe_api_read')
  assert.deepEqual(found('up'), ['convert_currency'], 'a short word alone is all there is to go by')
  // The longer word asked for, the shorter one in the tool: by its name, then by what it says.
  const mail = [['send-email', 'Send one.'], ['verify-domain', 'Check the records.'], ['list-records', 'What to set for a domain.']].map(([name, description]) => ({ name: `resend__${name}`, description: `[resend] ${description}` }))
  assert.deepEqual((findTools('resend', mail, 'which domains') as any).matches?.map((m) => m.name), ['resend__verify-domain', 'resend__list-records'])
})

test('no standing yes for the wrapper, whoever offers one', () => {
  const ask = (name: string) => ({ tool_name: name, input: { tool: 'send-email', arguments: { to: 'a' } }, permission_suggestions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: name }] }] })
  for (const name of ['mcp__totem-gateway__resend__call_tool', 'mcp__totem-gateway__resend__find_tools']) {
    assert.equal(approvalPart(ask(name), { id: 'a', describe: null }).once, true)
    assert.equal(permissionResult(ask(name), { decision: 'acceptForSession' }).updatedPermissions, undefined)
  }
  assert.ok(permissionResult(ask('mcp__totem-gateway__resend__send-email'), { decision: 'acceptForSession' }).updatedPermissions)
})

test('an approval card names the tool that would run and shows its arguments; the answer is to the ask as it came', () => {
  const card = (tool: string, input: any) => {
    const request = { tool_name: `mcp__totem-gateway__${tool}`, tool_use_id: 'u', input }
    const part = approvalPart(request, { id: 'a', describe: chatToolFromClaude })
    return { says: approvalAction(part as any), asked: approvalRequest(part as any), once: part.once, sent: permissionResult(request, { decision: 'accept' }).updatedInput }
  }
  for (const [tool, says] of [['remove-domain', 'Remove domain · Resend'], ['get-domain', 'Get domain · Resend']]) {
    const input = { tool, arguments: { id: 'example.com', force: true } }
    const wrapped = card('resend__call_tool', input)
    assert.equal(wrapped.says, says)
    assert.deepEqual(wrapped.asked, card(`resend__${tool}`, input.arguments).asked)
    assert.match(wrapped.asked.text + wrapped.asked.more, /"force": true/)
    assert.deepEqual([wrapped.once, wrapped.sent], [true, input])
  }
  // One that would be refused is shown as it came, with nothing left out.
  for (const input of [{ tool: 'get-domain', id: 'example.com' }, { arguments: { id: 'example.com' } }]) {
    const odd = card('resend__call_tool', input)
    assert.equal(odd.says, 'Call tool · Resend')
    assert.match(odd.asked.text + odd.asked.more, /example\.com/)
  }
})

test('a wait keeps the real tool, so every check judges that', () => {
  const spec = (tool: string, args: any) => normalizeWaitSpec({ kind: 'tool', label: 'x', tool, arguments: args })
  assert.deepEqual([spec('resend__call_tool', { tool: 'list-domains', arguments: { page: 2 } }), spec('resend__list-domains', { page: 2 })].map((s) => [s.tool, s.arguments]), [['resend__list-domains', { page: 2 }], ['resend__list-domains', { page: 2 }]])
  assert.throws(() => spec('resend__call_tool', {}), /tool must be/)
})

test('a chat\'s card is the real tool\'s', () => {
  const direct = describeMcpCall({ name: 'mcp__totem-gateway__resend__send-email', input: { to: 'a' } })
  const input = { tool: 'resend__send-email', arguments: { to: 'a' } }
  assert.deepEqual(describeMcpCall({ name: 'mcp__totem-gateway__resend__call_tool', input }), direct)
  assert.equal(describeMcpCall({ name: 'mcp__totem-gateway__resend__find_tools', input: { query: 'domains' } }).title, 'Looked for a tool')
  assert.equal(describeMcpCall({ name: 'mcp__totem-gateway__resend__call_tool', input: { arguments: 'odd' } }).tool, 'call_tool')
})

test('realCall is only ever about call_tool, and stays in its app', () => {
  assert.equal(realCall('resend__send-email', { tool: 'x' }), null)
  assert.equal(realCall('__call_tool', { tool: 'x' }), null)
  assert.equal(realCall('resend__call_tool', { tool: 'stripe__charge' }).name, 'resend__stripe__charge')
})
