// What is left of Goals, Journal and Recs after #555 (delete with http/retired.ts).
import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'

import { createRetiredHttpHandler, retiredToolMessage } from './retired.ts'

const GOAL_TOOLS = ['get_goals', 'create_goals', 'find_goals', 'goal_review', 'get_goal', 'update_goal', 'complete_goal', 'postpone_goal', 'delete_goal', 'link_goal', 'unlink_goal', 'add_goal_step', 'add_goal_metric', 'log_goal_metric', 'delete_goal_metric']
const REC_TOOLS = ['record', 'list', 'set_outcome']
const RETIRED_TOOLS = [
  ...GOAL_TOOLS.flatMap((n) => [`totem_${n}`, `goals__${n}`]),
  ...REC_TOOLS.flatMap((n) => [`totem_recs_${n}`, `recs__${n}`]),
]

async function call(method: string, path: string, { body, wrapped }: { body?: string; wrapped?: any } = {}) {
  const handler = createRetiredHttpHandler({ wrapped, authMethod: () => 'session' })
  const out: any = {}
  const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), { method, url: path })
  const res = { writeHead(status, headers) { out.status = status; out.headers = headers }, end(text) { out.json = JSON.parse(text) } }
  out.handled = await handler(req, res, new URL(path, 'http://x'))
  return out
}

test('every removed tool says it is gone; no other tool name does', () => {
  for (const name of RETIRED_TOOLS) assert.match(retiredToolMessage(name) || '', /is gone: Totem no longer has/, name)
  // The owner's own servers may have goals of their own.
  for (const name of ['tasks__create', 'totem_search_find', 'work-app__list_goals', 'work-app__complete_goal', 'totem_tasks_link_t3_thread', '', undefined, null, ['totem_get_goals'], { toString: 1, valueOf: 1 }]) assert.equal(retiredToolMessage(name), null, JSON.stringify(name))
})

test('an older app\'s reads get the empty answer its screens draw', async () => {
  const goals = await call('GET', '/api/goals?period=this_week')
  assert.deepEqual([goals.status, goals.json], [200, { goals: [], period: null }])
  assert.deepEqual((await call('GET', '/api/recs')).json.recs, [])
  const ledger = (await call('GET', '/api/recs/ledger')).json
  assert.deepEqual([ledger.open, ledger.history, ledger.stats.total], [[], [], 0])
  const journal = (await call('GET', '/api/journal')).json
  assert.deepEqual([journal.entries, journal.engine.ready, journal.counts.total], [[], false, 0])
  assert.match(goals.headers['cache-control'], /no-store/)
})

test('one record, any write and an upload of audio are a 410 that says why, whatever the body', async () => {
  for (const [method, path, body] of [
    ['GET', '/api/goals/g1'], ['POST', '/api/goals', '{"title":"x"}'], ['PATCH', '/api/goals/g1', 'not json'], ['DELETE', '/api/goals/g1'],
    ['POST', '/api/journal/entries?date=2026-12-01', '\x00\x01\x02'], ['PUT', '/api/journal/settings', '{}'], ['GET', '/api/journal/entries/e1'],
    ['POST', '/api/recs', '{"title":"x"}'], ['POST', '/api/recs/r1/outcome', '{"outcome":"worked"}'], ['POST', '/api/recs/r1/decision', '{"decision":"accepted"}'],
  ] as [string, string, string?][]) {
    const r = await call(method, path, { body })
    assert.deepEqual([r.handled, r.status, r.json.error.code], [true, 410, 'GONE'], `${method} ${path}`)
    assert.match(r.json.error.message, /removed from Totem/, path)
  }
})

test('other paths are left to their own handlers', async () => {
  for (const path of ['/api/goalsx', '/api/todos', '/api/recsomething', '/goals', '/api/feed/wrapped']) assert.equal((await call('GET', path)).handled, false, path)
})

test('only a Wrapped suggestion can still be decided, and a failure keeps its own words', async () => {
  const seen: any[] = []
  const wrapped = {
    suggestionByRecId: (id) => (id === 'rec/1' ? 's1' : null),
    apply: async (id, ctx) => { seen.push(['apply', id, ctx]); throw Object.assign(new Error('Try again.'), { code: 'APPLY_FAILED', status: 502 }) },
    decline: (id, ctx) => { seen.push(['decline', id, ctx]) },
  }
  const path = `/api/recs/${encodeURIComponent('rec/1')}/decision`
  const failed = await call('POST', path, { wrapped, body: '{"decision":"accepted"}' })
  assert.deepEqual([failed.status, failed.json], [502, { error: { code: 'APPLY_FAILED', message: 'Try again.' } }])
  assert.equal((await call('POST', path, { wrapped, body: '{"decision":"declined"}' })).status, 200)
  assert.deepEqual(seen, [['apply', 's1', { actor: 'owner', auth: 'session' }], ['decline', 's1', { actor: 'owner', auth: 'session' }]])
  for (const body of ['{"decision":"deferred"}', 'nope', '{}', `{"decision":"accepted","x":"${'y'.repeat(30_000)}"}`]) assert.equal((await call('POST', path, { wrapped, body })).status, 400, body.slice(0, 40))
  assert.equal((await call('POST', '/api/recs/other/decision', { wrapped, body: '{"decision":"accepted"}' })).status, 410)
  assert.equal((await call('POST', '/api/recs/%E0%A4%A/decision', { wrapped, body: '{"decision":"accepted"}' })).status, 410)
  assert.equal(seen.length, 2)
  // Anything else is a bug, not an answer.
  await assert.rejects(call('POST', path, { wrapped: { ...wrapped, apply: async () => { throw new Error('boom') } }, body: '{"decision":"accepted"}' }), /boom/)
})
