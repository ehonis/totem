import test from 'node:test'
import assert from 'node:assert/strict'
import { createVoiceReads } from './connectors.ts'

test('discovery stays local for builtins and checks routed tool permissions again at call time', async () => {
  const read = { readOnlyHint: true }
  const tools = [
    { name: 'work__list_issues', annotations: read },
    { name: 'work__send_email', annotations: read },
    { name: 'work__get_passwords', annotations: read },
    { name: 'work__get_people', annotations: { readOnlyHint: false } },
    { name: 'work__search_records', annotations: read },
  ]
  let connects = 0
  const calls = []
  const reads = createVoiceReads({
    local: () => [{ name: 'totem_lists_list', annotations: read }, { name: 'totem_call_connection', annotations: read },
      { name: 'totem_screen_get_status', annotations: read }, { name: 'totem_x_get_status', annotations: read },
      { name: 'totem_gmail_search', annotations: read }],
    invoke: (name) => name,
    gateway: async () => { connects++; return { tools, targetTool: (name) => tools.find((t) => t.name === name) } },
    callRemote: async (name, args, { allowTool, timeoutMs }) => {
      const target = args.route ? { name, annotations: { readOnlyHint: false } } : tools.find((t) => t.name === name)
      if (!allowTool(target)) return null
      calls.push({ name, args, opts: { timeoutMs } })
      return { structuredContent: { count: 3 } }
    },
    disabled: (name) => ['screen__get_status', 'x__get_status', 'work__search_records'].includes(name),
  })
  const signal = new AbortController().signal
  assert.equal((await reads.find('lists', signal))[0].name, 'totem_lists_list')
  assert.equal(await reads.read('totem_lists_list', {}, signal), 'totem_lists_list')
  assert.equal(connects, 0)
  assert.deepEqual((await reads.find('work', signal)).map((t) => t.name), ['work__list_issues'])
  assert.equal((await reads.find('search work issues', signal))[0].name, 'work__list_issues')
  for (const name of ['totem_screen_get_status', 'totem_x_get_status', 'totem_call_connection', ...tools.slice(1).map((t) => t.name)]) assert.equal(await reads.read(name, {}, signal), null)
  assert.equal(await reads.read('work__list_issues', { route: true }, signal), null)
  assert.equal(await reads.read('work__list_issues', {}, AbortSignal.abort()), null)
  assert.deepEqual(await reads.read('work__list_issues', {}, signal), { count: 3 })
  assert.deepEqual(calls, [{ name: 'work__list_issues', args: {}, opts: { timeoutMs: 2000 } }])
})

test('local answers survive a failed connection pool', async () => {
  const reads = createVoiceReads({
    local: () => [{ name: 'totem_gmail_search', annotations: { readOnlyHint: true } }],
    gateway: async () => { throw new Error('off') }, disabled: () => false,
    invoke: () => null, callRemote: () => null,
  })
  assert.equal((await reads.find('email search', new AbortController().signal))[0].name, 'totem_gmail_search')
})

test('a generic list verb cannot crowd the requested topic out of the search results', async () => {
  const tools = ['list_queues', 'list_priorities', 'list_statuses', 'list_users', 'list_teams', 'search_tickets']
    .map((name) => ({ name: 'work__' + name, annotations: { readOnlyHint: true } }))
  const reads = createVoiceReads({
    local: () => [{ name: 'totem_lists_list', annotations: { readOnlyHint: true } }],
    gateway: async () => ({ tools, targetTool: (name) => tools.find((t) => t.name === name) }), disabled: () => false, invoke: () => null, callRemote: () => null,
  })
  const signal = new AbortController().signal
  for (const query of ['work tickets list', 'work list tickets', 'list work tickets']) {
    assert.equal((await reads.find(query, signal))[0].name, 'work__search_tickets')
  }
  assert.equal((await reads.find('shopping list', signal))[0].name, 'totem_lists_list')
})
