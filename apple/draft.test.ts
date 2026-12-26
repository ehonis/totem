import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { draftInstructions, pickDraftProvider, TOOLLESS_CLAUDE_ARGS } from './draft.ts'

const drivers = { claude: 'claude', claude_work: 'claude', codex: 'codex', cursor: 'cursor' }
const driverOf = (id) => drivers[id]

test('a draft runs on the default account only when it is Claude', () => {
  const instances = [{ id: 'codex', driver: 'codex' }, { id: 'claude_work', driver: 'claude' }]
  assert.equal(pickDraftProvider({ preferred: 'claude', instances, driverOf }), 'claude')
  assert.equal(pickDraftProvider({ preferred: 'codex', instances, driverOf }), 'claude_work')
})

test('with no Claude account there is no draft provider (the route answers 409)', () => {
  const instances = [{ id: 'codex', driver: 'codex' }, { id: 'cursor', driver: 'cursor' }]
  assert.equal(pickDraftProvider({ preferred: 'codex', instances, driverOf }), null)
  assert.equal(pickDraftProvider({ preferred: null, instances: [], driverOf }), null)
})

test('a toolless Claude run turns off every tool and every MCP server', () => {
  assert.deepEqual([...TOOLLESS_CLAUDE_ARGS], ['--tools', '', '--strict-mcp-config'])
})

// The wiring lives in bridge.ts; losing one of these lines in a refactor would hand
// other people's words to a model with tools.
test('the draft route and the Claude spawn keep the toolless wiring', () => {
  const src = readFileSync(new URL('../bridge.ts', import.meta.url), 'utf8')
  const route = src.slice(src.indexOf("sub.match(/^chats\\/(\\d+)\\/draft$/)"))
  assert.ok(route.length < src.length, 'draft route found')
  const head = route.slice(0, 2500)
  assert.match(head, /pickDraftProvider\(/)
  assert.match(head, /if \(!provider\) return send\(res, 409,/)
  assert.match(head, /runAgent\([^\n]*\{ provider, readOnly: true, toolless: true, noFallback: true,/)
  assert.match(src, /if \(toolless\) args\.push\(\.\.\.TOOLLESS_CLAUDE_ARGS\)/)
  assert.match(src, /spawnClaudeStream\(text, \{[^\n]*toolless: !!options\.toolless/)
  // A read-only run names Claude's default permission mode, never the account's own.
  assert.match(src, /const permissionMode = readOnly \? 'default'/)
})

test('a request can start a new topic, with optional unsent words and background', () => {
  const context = 'Write a short good night text. We went for a walk after dinner.'
  const request = draftInstructions('', context)
  assert.ok(request.includes(context))
  assert.match(request, /new topic/)
  assert.doesNotMatch(request, /Reply to the newest|Unsent text/)
  const rewrite = draftInstructions('sleep well', context)
  assert.ok(rewrite.includes(context))
  assert.match(rewrite, /Unsent text.*\nsleep well/)
  assert.match(draftInstructions('say yes', ''), /say yes/)
  assert.match(draftInstructions('', ''), /Reply to the newest/)
})
