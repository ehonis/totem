// Run with: node --test mcp/registry/names.test.ts
//
// One tool, one name (names.ts): every name a tool used to have is accepted, never listed, and
// decided on exactly as the current one is, by voice, permissions, waits and the usage log.
// The gateway is a real one over fakes that list the registry's tools and record what reaches them.
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { readOnlyTool } from '../../chat/waits.ts'
import { liveVoiceTool } from '../../chat/voice.ts'
import { createVoiceReads } from '../../home/voice/connectors.ts'
import { voiceRefusal } from '../../home/voice/outward.ts'
import { Gateway } from '../../mcp-gateway.ts'
import { applyToggle, claudeToolRules, gatewayToolOff, normalizeToolState, recordPull, toolView } from '../../providers/claude-tools.ts'
import { FAMILIES, gatewayToolName, toolNamed } from './index.ts'
import { currentName, gatewayNameOf, listedNames, namesNow, OLD_GATEWAY_NAMES, OLD_NAMES, rulesForRun, ruleToSave, withCurrentNames } from './names.ts'
import { descriptor } from './tool.ts'

process.env.BRIDGE_SECRET = 'names-test'
delete process.env.TOTEM_BROWSER_TOKEN

const PREFIX = 'mcp__totem-gateway__'
const NONE = new Set<string>()
const RENAMED = OLD_NAMES.map(([oldMcp, oldGateway, now]) => ({ oldMcp, oldGateway, now, listed: gatewayNameOf(now) }))

/** Another server of the owner's, listing these tools: `[name, says it only reads]`. */
function server(tools: (string | [string, boolean])[]) {
  const calls: string[] = []
  const list = tools.map((t) => (typeof t === 'string' ? { name: t } : { name: t[0], annotations: { readOnlyHint: t[1] } }))
  return { calls, client: { async start() {}, async listTools() { return list }, async callTool(name: string) { calls.push(name); return { content: [{ type: 'text', text: name }] } }, close() {} } }
}
const connect = async (servers: Record<string, { client: any }>) => {
  const recorded: string[] = []
  const gateway = new Gateway({ servers }, { builtins: false, recordTool: (name) => recorded.push(name) })
  await gateway.connectAll()
  return { gateway, recorded }
}

// Totem's own tools behind a gateway, as the bridge serves them.
const own = { gateway: null as Gateway, ran: [] as string[], recorded: [] as string[] }
before(async () => {
  const inProcess = (id: string) => {
    const family = FAMILIES.find((f) => f.id === id)
    return {
      async start() {}, close() {},
      async listTools() { return family.tools.map((t) => ({ ...descriptor(t), name: gatewayToolName(family, t.name) })) },
      async callTool(name: string) { own.ran.push(`totem_${id}_${name}`); return { content: [] } },
    }
  }
  own.gateway = new Gateway({ servers: {} }, { taskClient: inProcess('tasks'), listClient: inProcess('lists'), recordTool: (name) => own.recorded.push(name) })
  const fetched = globalThis.fetch
  globalThis.fetch = (async (_url, opts: any) => {
    const { method, id, params } = JSON.parse(opts.body)
    if (method === 'tools/call') own.ran.push(params.name)
    const result = method === 'tools/list' ? { tools: FAMILIES.flatMap((f) => f.tools).map(descriptor) } : method === 'tools/call' ? { content: [] } : {}
    return Response.json({ jsonrpc: '2.0', id, result })
  }) as any
  await own.gateway.connectAll()
  process.once('exit', () => { globalThis.fetch = fetched })
})

/** What a call comes to: the tool that ran and what was counted, or the refusal. */
async function outcome(name: unknown, args = {}) {
  own.ran.length = own.recorded.length = 0
  const error = await own.gateway.callTool(name, args).then(() => null, (e) => e.message)
  return { ran: [...own.ran], recorded: [...own.recorded], error }
}

test('every renamed tool is listed under its new name only, on both surfaces', () => {
  const listed = own.gateway.tools.map((t) => t.name)
  for (const { oldMcp, oldGateway, now, listed: name } of RENAMED) {
    assert.ok(toolNamed(now), now)
    assert.equal(toolNamed(oldMcp), null, `${oldMcp} is not a tool of its own`)
    assert.ok(listed.includes(name), name)
    if (oldGateway !== name) assert.ok(!listed.includes(oldGateway), oldGateway)
    // <app>__<verb>[_<object>], short enough for every CLI.
    assert.match(name, /^[a-z0-9]+__[a-z0-9]+(_[a-z0-9]+)*$/)
    assert.ok(`${PREFIX}${name}`.length < 64, name)
  }
})

test('an old name is the current one before voice, permission, wait and usage decide', async () => {
  const speaker = (name: string) => createVoiceReads({ local: () => [descriptor(toolNamed(currentName(name)).tool)], invoke: async (ran) => ran, gateway: async () => null, callRemote: async () => assert.fail('left the bridge'), disabled: () => false })
    .read(name, {}, new AbortController().signal)
  const before = process.env.TOTEM_RUN_VOICE
  try {
    for (const { oldMcp, oldGateway, now, listed } of RENAMED) {
      assert.equal(own.gateway.canonicalName(oldGateway), listed)
      assert.equal(currentName(oldMcp), now)
      // A wait judges the descriptor of the tool the call would reach.
      assert.deepEqual(own.gateway.targetTool(oldGateway, {}), own.gateway.targetTool(listed, {}))

      for (const voice of ['1', undefined]) {
        if (voice) process.env.TOTEM_RUN_VOICE = voice
        else delete process.env.TOTEM_RUN_VOICE
        for (const args of [{}, { start: 'Look into this' }]) {
          const asNow = await outcome(listed, args)
          assert.deepEqual(await outcome(oldGateway, args), asNow, `${oldGateway}, voice ${voice}`)
          const refused = voice ? voiceRefusal({ name: listed, builtin: true, args }) : null
          // What reaches the bridge's /mcp is counted there; the rest here, under the /mcp name.
          assert.deepEqual(asNow.recorded, refused || ['tasks', 'lists'].includes(toolNamed(now).family.id) ? [now] : [])
          assert.equal(asNow.error, refused)
          assert.deepEqual(asNow.ran, refused ? [] : [now])
        }
      }
      // The speaker, and the dashboard's live voice (which the bridge hands the current name).
      assert.equal(await speaker(oldMcp), await speaker(now), oldMcp)
      assert.equal(await speaker(now), toolNamed(now).tool.voice?.speaker ? now : null)
      assert.equal(liveVoiceTool(oldMcp), false, 'nothing past the edge takes an old name')
    }
  } finally {
    if (before === undefined) delete process.env.TOTEM_RUN_VOICE
    else process.env.TOTEM_RUN_VOICE = before
  }
})

test('a switch and an "Always allow" saved under an old name still decide, and are not rewritten', () => {
  const state = (tools: string[]) => normalizeToolState({
    accounts: { claude: { servers: [{ name: 'totem-gateway', prefix: 'totem-gateway', status: 'connected', tools: RENAMED.map((r) => r.oldGateway) }] } },
    disabled: { servers: [], tools },
  })
  for (const { oldGateway, listed } of RENAMED) {
    const off = state([PREFIX + oldGateway])
    for (const name of [oldGateway, listed]) {
      assert.ok(claudeToolRules(off).deny.includes(PREFIX + name), `${name} denied by a switch saved as ${oldGateway}`)
      assert.ok(gatewayToolOff(off, name))
    }
    assert.deepEqual(off.disabled.tools, [PREFIX + oldGateway], 'what is stored stays')
    // Settings lists the account's old pull under today's names, this one off, and one click brings it back.
    const shown = toolView(off).servers[0].tools
    assert.deepEqual(shown.filter((t) => !t.enabled).map((t) => t.name), [listed])
    assert.deepEqual(claudeToolRules(applyToggle(off, { server: 'totem-gateway', tool: listed, enabled: true })).deny, [])
    // Switched off under the new name, a run listing the old one is refused it too.
    assert.ok(claudeToolRules(applyToggle(state([]), { server: 'totem-gateway', tool: listed, enabled: false })).deny.includes(PREFIX + oldGateway))

    assert.deepEqual(rulesForRun([PREFIX + oldGateway, PREFIX + listed, 'Bash(ls:*)'], null, NONE), [PREFIX + listed, PREFIX + listed, 'Bash(ls:*)'])
    assert.equal(ruleToSave(PREFIX + listed, null, NONE), PREFIX + listed)
  }
  const others = state([PREFIX + 'tasks__get_tasks'])
  assert.equal(gatewayToolOff(others, 'tasks__create'), false, 'only that tool')
  assert.equal(gatewayToolOff({ ...others, disabled: { servers: ['totem-gateway'], tools: [] } }, 'tasks__create'), true)
})

test('only a name exactly as it was is accepted, and one that is not a name is an unknown tool', async () => {
  const { gateway } = own
  for (const name of ['Tasks__get_tasks', 'tasks__GET_TASKS', 'tasks__get_tasks ', 'tasks_get_tasks', 'tasks__get', 'totem_get_tasks', 'threads__', 'toString', '__proto__', 'constructor']) {
    assert.equal(gateway.canonicalName(name), null, name)
    assert.equal(currentName(name === 'totem_get_tasks' ? 'totem_GET_tasks' : name), name === 'totem_get_tasks' ? 'totem_GET_tasks' : name)
  }
  for (const name of [['tasks__get_tasks'], [['tasks__list']], { toString: 1, valueOf: 1 }, { toString: () => 'tasks__list' }, 7, true, null, undefined]) {
    assert.equal(gateway.canonicalName(name), null)
    assert.equal(gateway.targetTool(name, {}), null)
    assert.equal(currentName(name), null)
    assert.deepEqual(await outcome(name), { ran: [], recorded: ['unknown'], error: 'unknown tool' })
  }
})

test('another server\'s tool drops a repeat of its server\'s id, and both names are the same tool', async () => {
  const desk = server([['helpdesk_search_tickets', true], ['helpdesk_delete_ticket', true], ['helpdesk_status', false], 'create_ticket'])
  const { gateway, recorded } = await connect({ helpdesk: desk })
  assert.deepEqual(gateway.tools.map((t) => t.name), ['helpdesk__search_tickets', 'helpdesk__delete_ticket', 'helpdesk__status', 'helpdesk__create_ticket'])
  const before = process.env.TOTEM_RUN_VOICE
  process.env.TOTEM_RUN_VOICE = '1'
  try {
    for (const [old, now, reads] of [
      ['helpdesk__helpdesk_search_tickets', 'helpdesk__search_tickets', true], ['helpdesk__helpdesk_delete_ticket', 'helpdesk__delete_ticket', false],
      ['helpdesk__helpdesk_status', 'helpdesk__status', false],
    ] as const) {
      desk.calls.length = recorded.length = 0
      const said = await Promise.all([old, now].map((n) => gateway.callTool(n, {}).then(() => null, (e) => e.message)))
      assert.equal(said[0], said[1])
      assert.equal(said[0] === null, reads, now)
      assert.deepEqual(desk.calls, reads ? [old, old].map((n) => n.slice(10)) : [])
      // The log keeps the server's own name, which is what calls before the change were logged as.
      assert.deepEqual(recorded, [old, old])
      const [a, b] = [old, now].map((n) => gateway.targetTool(n, {}))
      assert.deepEqual(a, b)
      assert.equal(readOnlyTool(a), readOnlyTool({ ...a, name: old }), 'a wait decides as it did before')
    }
  } finally {
    if (before === undefined) delete process.env.TOTEM_RUN_VOICE
    else process.env.TOTEM_RUN_VOICE = before
  }
})

test('the speaker finds another server\'s tool by its new name and judges it by the server\'s own', async () => {
  // Too long to list whole: what is cut off is the part that says it closes them.
  const long = 'helpdesk_get_receipts_for_every_customer_this_month_then_close_them'
  const { gateway } = await connect({ helpdesk: server([['helpdesk_search_tickets', true], [long, true]]) })
  const off = new Set<string>()
  const reads = createVoiceReads({
    local: () => [], invoke: async () => assert.fail('not one of Totem\'s'), gateway: async () => gateway, disabled: (name) => off.has(name),
    callRemote: async (name, args, { allowTool }) => (allowTool(gateway.targetTool(name, args)) ? { content: [{ type: 'text', text: gateway.canonicalName(name) }] } : null),
  })
  const signal = new AbortController().signal
  assert.deepEqual((await reads.find('helpdesk tickets', signal)).map((t) => t.name), ['helpdesk__search_tickets'])
  for (const name of ['helpdesk__helpdesk_search_tickets', 'helpdesk__search_tickets']) assert.equal(await reads.read(name, {}, signal), 'helpdesk__search_tickets')
  const cut = gateway.tools[1].name
  assert.match(cut, /^helpdesk__get_receipts_for_every_[a-z_]*[0-9a-f]{6}$/)
  assert.doesNotMatch(cut, /close/)
  assert.deepEqual(await reads.find('receipts', signal), [])
  for (const name of [`helpdesk__${long}`, cut]) assert.equal(await reads.read(name, {}, signal), null)
  assert.equal(readOnlyTool(gateway.targetTool(cut, {})), readOnlyTool({ name: `helpdesk__${long}`, annotations: { readOnlyHint: true } }))
  off.add('helpdesk__helpdesk_search_tickets')
  assert.equal(await reads.read('helpdesk__search_tickets', {}, signal), null)
})

test('a voice run is refused by the server\'s own name when the listed one has lost the word that says it writes', async () => {
  const desk = server([['helpdesk_get_receipts_for_every_customer_this_month_then_close_them', true], ['helpdesk_get_receipts', true]])
  const { gateway } = await connect({ helpdesk: desk })
  const [cut, short] = gateway.tools
  assert.ok(readOnlyTool(cut) && voiceRefusal({ name: cut.name, builtin: false, tool: cut }) === null, 'its listed name reads as harmless')
  const before = process.env.TOTEM_RUN_VOICE
  process.env.TOTEM_RUN_VOICE = '1'
  try {
    await assert.rejects(gateway.callTool(cut.name, {}))
    await gateway.callTool(short.name, {})
  } finally {
    if (before === undefined) delete process.env.TOTEM_RUN_VOICE
    else process.env.TOTEM_RUN_VOICE = before
  }
  assert.deepEqual(desk.calls, ['helpdesk_get_receipts'])
})

test('a gateway and a bridge of different versions: every tool is listed, and called by a name the bridge takes', async () => {
  // A deploy changes the files up to half an hour before the bridge restarts.
  const old = new Map<string, string>(OLD_NAMES.map(([was, , now]) => [now, was]))
  let bridge = (name: string) => old.get(name) ?? name
  const ran: string[] = []
  const fetched = globalThis.fetch
  globalThis.fetch = (async (_url, opts: any) => {
    const { method, id, params } = JSON.parse(opts.body)
    if (method === 'tools/call') {
      // The older bridge knows only its own names; the newer takes both.
      const tool = FAMILIES.flatMap((f) => f.tools).find((t) => [bridge(t.name), ...(bridge(t.name) === t.name ? [old.get(t.name)] : [])].includes(params.name))
      return Response.json({ jsonrpc: '2.0', id, result: tool ? { content: [] } : { isError: true, content: [{ type: 'text', text: `Unknown tool: ${params.name}` }] }, ...(tool && ran.push(tool.name) && {}) })
    }
    const said = (text: string) => text.replace(/totem_\w+/g, (n) => bridge(n))
    const tools = FAMILIES.flatMap((f) => f.tools).map(descriptor).map((t: any) => ({ ...t, name: bridge(t.name), description: said(t.description) }))
    return Response.json({ jsonrpc: '2.0', id, result: method === 'tools/list' ? { tools } : {} })
  }) as any
  try {
    const gateway = new Gateway({ servers: {} }, { taskClient: server(['list']).client, listClient: server(['list']).client } as any)
    await gateway.connectAll()
    const sliced = (g: Gateway) => g.tools.filter((t) => !/^(tasks|lists)__/.test(t.name))
    assert.deepEqual(sliced(gateway), sliced(own.gateway), 'the same tools, described the same')
    for (const when of ['before', 'after']) {
      for (const { listed, oldGateway, now } of RENAMED.filter((r) => !/^(tasks|lists)__/.test(r.listed))) {
        for (const name of [listed, oldGateway]) assert.ok(!(await gateway.callTool(name, {})).isError, `${name}, ${when} the bridge moved on`)
        assert.deepEqual(ran.splice(0), [now, now])
      }
      bridge = (name) => name
    }
  } finally {
    globalThis.fetch = fetched
  }
})

test('a listed tool keeps its name: no short name, cut or old name reaches another tool or server', async () => {
  // `desk_close` would be `close`, which the server has; `desk_get` and `desk-get` would both be `get`.
  const desk = server(['desk_close', 'close', 'desk_get', 'desk-get', 'desk_', 'desk___odd', 'desk_desk_find'])
  const mail = server(['modify'])
  const { gateway } = await connect({ desk, gmail: mail, threads: server(['list']) })
  assert.deepEqual(gateway.tools.map((t) => t.name), [
    'desk__desk_close', 'desk__close', 'desk__desk_get', 'desk__desk-get', 'desk__desk_', 'desk__desk___odd', 'desk__find', 'gmail__modify', 'threads__list',
  ])
  assert.equal(new Set(gateway.tools.map((t) => t.name)).size, gateway.toolIndex.size)
  for (const { name } of gateway.tools) {
    const { clientId, name: raw } = gateway.toolIndex.get(name)
    assert.equal(gateway.canonicalName(`${clientId}__${raw}`), name, 'the server\'s own name is always that tool')
    assert.equal(gateway.listedAs(gateway.ownName(name)), name)
  }
  await gateway.callTool('desk__close', {})
  await gateway.callTool('desk__desk_close', {})
  assert.deepEqual(desk.calls, ['close', 'desk_close'])
  // The owner's own servers under Totem's old and current app ids: their tools, and no old name of Totem's.
  assert.equal(gateway.canonicalName('gmail__modify'), 'gmail__modify')
  await gateway.callTool('gmail__modify', {})
  assert.deepEqual(mail.calls, ['modify'])
  assert.equal(gateway.canonicalName('threads__read'), null)

  // With Totem's apps beside them, `threads__list` is the owner's server and never Totem's chats.
  const both = new Gateway({ servers: { threads: server(['list', 'other']) } }, { taskClient: server(['list']).client, listClient: server(['list']).client } as any)
  await both.connectAll()
  assert.ok(both.tools.some((t) => t.name === 'chats__list'))
  assert.equal(both.ownName(both.canonicalName('threads__list')), 'threads__list')
  assert.equal(both.canonicalName('threads__read'), null, 'nor any other old name under that id')
  assert.equal(both.canonicalName('tasks__get_tasks'), 'tasks__list')
})

test('a name too long for a CLI is cut, and no two are cut alike', () => {
  const long = 'list_everything_the_owner_has_ever_filed_under_'
  const listed = listedNames('helpdesk', [`helpdesk_${long}open`, `helpdesk_${long}closed`, 'get_ticket'])
  const names = [...listed.values()]
  assert.equal(new Set(names).size, 3)
  assert.equal(listed.get('get_ticket'), 'get_ticket')
  for (const name of names) {
    assert.ok(`${PREFIX}helpdesk__${name}`.length < 64, name)
    assert.match(name, /^(list_everything_the_[a-z_]*_[0-9a-f]{6}|get_ticket)$/)
  }
  // One the server calls just what another is cut to: two tools, and never one name for both.
  const reads = 'get_ticket_conversation_history_with_every_attachment_ever_uploaded'
  const cut = listedNames('desk', [reads]).get(reads)
  for (const list of [[reads, `desk_${cut}`], [`desk_${cut}`, reads], [reads, cut]]) assert.equal(new Set(listedNames('desk', list).values()).size, 2, list[1])
  // The same tool gets the same name wherever and in whatever order the list is read.
  assert.equal(listedNames('helpdesk', [`helpdesk_${long}closed`]).get(`helpdesk_${long}closed`), listed.get(`helpdesk_${long}closed`))
  assert.deepEqual([...listedNames('helpdesk', names).values()], names, 'and a list already made of listed names is left alone')
})

test('an "Always allow" on another server\'s tool only ever means that tool', async () => {
  const { gateway } = await connect({ helpdesk: server(['helpdesk_close', 'get']) })
  const connected = new Set(['helpdesk'])
  const listed = PREFIX + 'helpdesk__close'
  const saved = ruleToSave(`${listed}(x)`, gateway, connected)
  assert.equal(saved, `${PREFIX}helpdesk__helpdesk_close(x)`, 'saved under the server\'s own name')
  assert.deepEqual(rulesForRun([saved], gateway, connected), [`${listed}(x)`])

  // The server adds a tool that is really called `close`: the old answer must not allow it.
  const grown = (await connect({ helpdesk: server(['helpdesk_close', 'close']) })).gateway
  assert.deepEqual(rulesForRun([saved], grown, connected), [`${PREFIX}helpdesk__helpdesk_close(x)`])
  assert.deepEqual(rulesForRun([listed], gateway, connected), [], 'a bare new name was never what the server called it')
  // Not connected, or gone from the list: nothing says what the rule means, so it is asked again.
  assert.deepEqual(rulesForRun([saved], null, connected), [])
  assert.equal(ruleToSave(listed, null, connected), null)
  assert.equal(ruleToSave(PREFIX + 'helpdesk__nope', gateway, connected), null)

  // An allow given to Totem's app does not pass to a server the owner connects under its id, or back.
  assert.deepEqual(rulesForRun([PREFIX + 'threads__read', PREFIX + 'tasks__get_tasks'], gateway, new Set(['chats', 'threads', 'tasks'])), [])
  assert.deepEqual(rulesForRun([PREFIX + 'threads__read'], gateway, new Set(['chats'])), [])
  assert.deepEqual(rulesForRun(['mcp__other__tasks__get_tasks', 'WebFetch'], null, NONE), ['mcp__other__tasks__get_tasks', 'WebFetch'], 'other rules are not ours to read')
})

test('a switch on another server\'s tool holds under both names, and only for that tool', async () => {
  const pull = (tools: string[]) => recordPull(normalizeToolState({}), 'claude', { servers: [{ name: 'totem-gateway', prefix: 'totem-gateway', status: 'connected', source: 'user', tools }] }, new Date(0))
  const saved = applyToggle(pull(['helpdesk__helpdesk_close', 'helpdesk__get']), { server: 'totem-gateway', tool: 'helpdesk__close', enabled: false })
  const { gateway } = await connect({ helpdesk: server(['helpdesk_close', 'get']) })
  for (const live of [null, gateway]) {
    for (const name of ['helpdesk__close', 'helpdesk__helpdesk_close']) {
      assert.ok(gatewayToolOff(saved, name, live), name)
      assert.ok(claudeToolRules(saved, live).deny.includes(PREFIX + name), name)
    }
    assert.equal(gatewayToolOff(saved, 'helpdesk__get', live), false)
  }
  // On again is on wherever it is asked, whatever off saved for it. A long server id cuts most names.
  for (const id of ['helpdesk', 'google-calendar', 'northwind-dashboard', 'northwind-dashboards']) {
    const own = ['get_ticket', `${id}_search_companies`, 'list_every_calendar_event', 'get_current_user'].map((n) => `${id}__${n}`)
    const many = (await connect({ [id]: server(own.map((n) => [n.slice(id.length + 2), true] as [string, boolean])) })).gateway
    const before = pull(many.tools.map((t) => t.name))
    for (const [i, { name }] of many.tools.entries()) {
      const flip = (state, enabled: boolean) => applyToggle(state, { server: 'totem-gateway', tool: name, enabled })
      const reads = (state) => createVoiceReads({ local: () => [], invoke: async () => null, gateway: async () => many, disabled: (n) => gatewayToolOff(state, n, many),
        callRemote: async (n, args, { allowTool }) => (allowTool(many.targetTool(n, args)) ? { content: [{ type: 'text', text: 'read' }] } : null) }).read(name, {}, new AbortController().signal)
      const off = flip(before, false)
      assert.equal(await reads(off), null, name)
      const on = flip(off, true)
      assert.deepEqual(on.disabled, before.disabled, `${name}: nothing left behind`)
      assert.equal(await reads(on), 'read', name)
      assert.equal(gatewayToolOff(on, own[i], many), false, 'nor for a wait, which asks by the server\'s own name')
      // Turned on alone in a gateway switched off whole, under a name an older page may still hold.
      const alone = applyToggle(applyToggle(before, { server: 'totem-gateway', enabled: false }), { server: 'totem-gateway', tool: own[i], enabled: true })
      assert.deepEqual(many.tools.filter((t) => !gatewayToolOff(alone, t.name, many)).map((t) => t.name), [name])
    }
  }
  // Two real tools that differ by the repeat: the live list tells them apart.
  const pair = (await connect({ helpdesk: server(['helpdesk_close', 'close']) })).gateway
  const one = normalizeToolState({ disabled: { servers: [], tools: [PREFIX + 'helpdesk__helpdesk_close'] } })
  assert.deepEqual([gatewayToolOff(one, 'helpdesk__helpdesk_close', pair), gatewayToolOff(one, 'helpdesk__close', pair)], [true, false])
  assert.equal(gatewayToolOff(one, 'helpdesk__close'), true, 'without it, both stay off')
  const pulled = applyToggle(pull(['helpdesk__helpdesk_close', 'helpdesk__close']), { server: 'totem-gateway', tool: 'helpdesk__close', enabled: false })
  assert.deepEqual(toolView(pulled).servers[0].tools.map((t) => [t.name, t.enabled]), [['helpdesk__close', false], ['helpdesk__helpdesk_close', true]])
  // Switched off while it was the only one: a tool that later takes its short name does not switch it back on.
  assert.equal(gatewayToolOff(saved, 'helpdesk__helpdesk_close', pair), true)
})

test('a list or log from before the rename reads as today\'s names', () => {
  assert.deepEqual([...namesNow(['helpdesk__helpdesk_get', 'helpdesk__close', 'helpdesk__helpdesk_close', 'threads__read', 'totem_read_logs', 'unknown']).values()],
    ['helpdesk__get', 'helpdesk__close', 'helpdesk__helpdesk_close', 'chats__read', 'totem_read_logs', 'unknown'])
})

test('a saved prompt names tools as they are listed now, whole names only', () => {
  const old = 'Call tasks__get_tasks, then mcp__totem-gateway__threads__read or `totem_get_lists`; helpdesk__helpdesk_close last.'
  const servers = new Map([['helpdesk__helpdesk_close', 'helpdesk__close']])
  assert.equal(withCurrentNames(old, new Set(['helpdesk']), servers), 'Call tasks__list, then mcp__totem-gateway__chats__read or `totem_lists_list`; helpdesk__close last.')
  for (const text of ['my_tasks__get_tasks tasks__get_tasks_now Tasks__get_tasks', 'tasks__link_t3_thread', '', 'mcp__other__tasks__get_tasks']) assert.equal(withCurrentNames(text, NONE), text)
  assert.equal(withCurrentNames('threads__read tasks__get_tasks', new Set(['threads'])), 'threads__read tasks__list', 'the owner\'s own server keeps its names')
  for (const [was, now] of OLD_GATEWAY_NAMES) assert.equal(withCurrentNames(was, NONE), now)
})
