import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { toolRecorder, toolUsage } from './tool-usage.ts'

function files(t) {
  const dir = mkdtempSync(join(tmpdir(), 'analytics-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return [join(dir, 'assistant'), join(dir, 'tools')]
}

test('the report merges tools across transports, counts the destination once and returns aggregates only', async t => {
  const [assistant, tools] = files(t)
  const now = new Date(2026, 10, 3, 15)
  const ts = +new Date(2026, 10, 3, 13)
  const rows = [
    { tool: 'totem_tasks_list', client: 'private', preview: 'private', ms: 40 },
    { tool: 'totem_call_connection' }, { tool: 'calendar__list', ok: false },
    { tool: 'resources/read' }, { tool: 'private', channel: 'web' },
    { tool: 'totem_tasks_list', ts: +new Date(2026, 9, 28, 0), ok: false },
    { tool: 'private', ts: +new Date(2026, 9, 27, 23, 59) }, { tool: 'private', ts: +now + 1 },
  ]
  writeFileSync(assistant, rows.map(row => JSON.stringify({ ts, channel: 'mcp', ...row })).join('\n') + '\n{bad')
  writeFileSync(tools, JSON.stringify({ ts, source: 'Gateway', tool: 'totem_tasks_list', ok: true, ms: 20 }))
  const report = await toolUsage(assistant, tools, 7, now)
  assert.equal(report.expandedSince, '2026-11-03')
  assert.equal(report.all.calls, 4)
  assert.equal(report.all.errors, 2)
  assert.equal(report.all.hours[13], 3)
  assert.deepEqual(report.all.daily, [1, 0, 0, 0, 0, 0, 3])
  assert.deepEqual(report.tools.map(t => t.name), ['totem_tasks_list', 'calendar__list'])
  assert.deepEqual(report.tools[0].sources, { 'MCP endpoint': 2, Gateway: 1 })
  assert.equal(report.tools[0].elapsed, 60)
  assert.equal(report.tools[0].timed, 2)
  assert.equal(JSON.stringify(report).includes('private'), false)
})

test('a tool\'s calls from before and after a rename are one tool\'s, under today\'s name', async t => {
  const [assistant, tools] = files(t)
  const now = new Date()
  const row = (tool: string, more = {}) => JSON.stringify({ ts: +now, channel: 'mcp', source: 'Gateway', tool, ok: true, ms: 10, ...more })
  const logs = [
    [row('totem_threads_list'), row('totem_chats_list'), row('totem_get_lists', { ok: false })],
    // The gateway logs another server's tool as that server spells it, before and after.
    [row('totem_lists_list'), row('helpdesk__helpdesk_get_ticket'), row('helpdesk__helpdesk_get_ticket'), row('desk__desk_close'), row('desk__close')],
  ].map((rows) => rows.join('\n') + '\n')
  writeFileSync(assistant, logs[0])
  writeFileSync(tools, logs[1])
  const report = await toolUsage(assistant, tools, 7, now)
  assert.deepEqual(Object.fromEntries(report.tools.map((x) => [x.name, x.calls])), {
    totem_chats_list: 2, totem_lists_list: 2, helpdesk__get_ticket: 2, desk__close: 1, desk__desk_close: 1,
  })
  assert.equal(report.tools.find((x) => x.name === 'totem_lists_list').errors, 1)
  assert.deepEqual([assistant, tools].map((f) => readFileSync(f, 'utf8')), logs, 'the logs are only read')
})

test('missing logs start empty and invalid ranges fall back to 30 days', async t => {
  const [assistant, tools] = files(t)
  const report = await toolUsage(assistant, tools, Infinity)
  assert.equal(report.dates.length, 30)
  assert.equal(report.all.calls, 0)
  assert.equal(report.expandedSince, null)
})

test('concurrent writes persist only tool metadata, and a write failure does not break a call', async t => {
  const [file] = files(t)
  const errors = []
  const recorder = toolRecorder(file, e => errors.push(e))
  for (let i = 0; i < 25; i++) recorder.record('preview_open', 'Chat', Date.now(), true)
  recorder.record('not a tool name', 'Chat', Date.now(), false)
  await recorder.flush()
  const rows = readFileSync(file, 'utf8').trim().split('\n').map(s => JSON.parse(s))
  assert.equal(rows.length, 26)
  assert.deepEqual(Object.keys(rows[0]).sort(), ['ms', 'ok', 'source', 'tool', 'ts'])
  assert.equal(rows.find(r => !r.ok).tool, 'unknown')
  const broken = toolRecorder(join(file, 'child'), e => errors.push(e))
  broken.record('preview_open', 'Chat', Date.now(), true)
  await broken.flush()
  assert.equal(errors.length, 1)
})

test('background reads remain available without displacing user calls, and a failed wrapper with no destination counts', async t => {
  const [assistant, tools] = files(t)
  const now = new Date()
  const ts = +now
  writeFileSync(assistant, JSON.stringify({ channel: 'mcp', ts, tool: 'totem_call_connection', ok: false }))
  writeFileSync(tools, ['Automation', 'Automation', 'Speaker'].map(source =>
    JSON.stringify({ source, ts, tool: 'calendar__list', ok: true })).join('\n'))
  const interactive = await toolUsage(assistant, tools, 30, now, 'interactive')
  assert.equal(interactive.all.calls, 2)
  assert.equal(interactive.all.errors, 1)
  assert.equal(interactive.automationCalls, 2)
  const background = await toolUsage(assistant, tools, 30, now, 'automation')
  assert.deepEqual(background.all.sources, { Automation: 2 })
  assert.equal((await toolUsage(assistant, tools, 30, now)).all.calls, 4)
})

test('waiting for a person counts as a call without distorting tool duration', async t => {
  const [assistant, tools] = files(t)
  const now = new Date()
  writeFileSync(tools, ['ask_questions', 'preview_handoff', 'preview_open'].map(tool =>
    JSON.stringify({ source: 'Chat', ts: +now, tool, ok: true, ms: tool === 'preview_open' ? 200 : 7200000 })).join('\n'))
  const report = await toolUsage(assistant, tools, 7, now)
  assert.equal(report.all.calls, 3)
  assert.equal(report.all.timed, 1)
  assert.equal(report.all.elapsed, 200)
  assert.equal(report.tools.find(t => t.name === 'ask_questions').timed, 0)
})
