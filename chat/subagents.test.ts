import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, appendFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detectAgentCli, codexRolloutSteps, claudeRecordSteps, antigravityRecordSteps, antigravitySubagentNotices, extractAgyPrompt, createAntigravitySubagentWatch, markNativeSessionLog, foldAgent, normalizeAgent, watchSessionLog, createCliAgentWatch, MAX_STEPS } from './subagents.ts'
import { applyEvent, finalizeMessage } from './turn.ts'
import { normalizePart } from './store.ts'

test('detectAgentCli finds another agent CLI and its prompt', () => {
  assert.deepEqual(detectAgentCli('codex exec "Design an app icon for Totem; black and white"'), { provider: 'codex', prompt: 'Design an app icon for Totem; black and white' })
  assert.equal(detectAgentCli("cd /tmp/x && timeout 600 codex exec --skip-git-repo-check -m gpt-5 'make three logos please'").provider, 'codex')
  assert.equal(detectAgentCli("claude -p --model haiku 'summarise this repository'").provider, 'claude')
  assert.equal(detectAgentCli("agy --model gemini-4-neon-high --print-timeout 20m -p 'review this pull request'").provider, 'antigravity')
  assert.equal(detectAgentCli("agy --model gemini-4-neon-high --print-timeout 20m -p 'review this pull request'").model, 'gemini-4-neon-high')
  assert.equal(detectAgentCli("agy --model gemini-4-neon-high --print-timeout 20m -p 'review this pull request'").prompt, 'review this pull request')
  assert.deepEqual(detectAgentCli('agy --print="Review the change carefully"'), { provider: 'antigravity', prompt: 'Review the change carefully' })
  assert.deepEqual(detectAgentCli('agy --print="Line one\nLine two review"'), { provider: 'antigravity', prompt: 'Line one\nLine two review' })
  assert.deepEqual(detectAgentCli('agy -p --sandbox "Review inside sandbox please"'), { provider: 'antigravity', prompt: 'Review inside sandbox please' })
  assert.deepEqual(detectAgentCli('agy -r 11111111-2222-3333-4444-555555555555 -p "Continue this review"'), { provider: 'antigravity', prompt: 'Continue this review', threadId: '11111111-2222-3333-4444-555555555555' })
  assert.equal(detectAgentCli("cursor-agent -p 'fix the failing test now'").provider, 'cursor')
  assert.equal(detectAgentCli("opencode run 'write the docs for this'").provider, 'opencode')
  // Wrapped by the parent's own shell (Codex runs every command as `zsh -lc '…'`).
  assert.equal(detectAgentCli(`/usr/bin/zsh -lc "claude -p 'review the diff in this folder'"`).provider, 'claude')
  // A heredoc prompt.
  assert.equal(detectAgentCli("codex exec - <<'EOF'\nGenerate a mountain totem icon\nEOF\n").prompt, 'Generate a mountain totem icon')
})

test('detectAgentCli keeps a Codex-quoted prompt whole and never takes a flag for it', () => {
  // Codex quotes every argument, and a prompt holding `$` is spliced from a
  // double-quoted and a single-quoted piece.
  const cmd = `/bin/zsh -lc "'/Users/x/.local/bin/claude' '--safe-mode' '--no-session-persistence' '--model' 'sonnet' '-p' 'You are a market research analyst. Historical "'$199/$99 pricing uncommitted. Research the competition.'"'"`
  const hit = detectAgentCli(cmd)
  assert.equal(hit.provider, 'claude')
  assert.equal(hit.prompt, 'You are a market research analyst. Historical $199/$99 pricing uncommitted. Research the competition.')
  assert.equal(hit.noLog, true)
  assert.equal(detectAgentCli("claude -p '--no-session-persistence' 'short'").prompt, 'short')
  assert.equal(detectAgentCli(`claude -p 'it'"'"'s a prompt with a quote'`).prompt, "it's a prompt with a quote")
})

test('detectAgentCli ignores commands that do not run a prompt', () => {
  for (const cmd of ['codex --version', 'codex login status', 'claude mcp list', 'claude --help', 'agy models', 'agy usage', 'agy conversations list', 'agy --version', 'grep -r "codex exec" docs', 'ls ~/.codex/sessions', 'echo claude -p', 'npm test']) {
    assert.equal(detectAgentCli(cmd), null, cmd)
  }
})

test('codexRolloutSteps turns rollout lines into steps, once each', () => {
  const ev = (payload) => ({ type: 'event_msg', payload })
  const msg = codexRolloutSteps(ev({ type: 'item_completed', item: { type: 'AgentMessage', id: 'm1', content: [{ type: 'Text', text: 'Using the imagegen skill.' }] } }))
  assert.deepEqual(msg.steps.map((s) => [s.kind, s.text]), [['text', 'Using the imagegen skill.']])
  const cmd = codexRolloutSteps(ev({ type: 'item_completed', item: { type: 'CommandExecution', id: 'exec-1', command: ['/usr/bin/zsh', '-lc', 'ls'], aggregated_output: 'a\nb', exit_code: 0, status: 'completed' } }))
  assert.equal(cmd.steps[0].kind, 'tool')
  assert.equal(cmd.steps[0].detail, 'ls')
  assert.equal(cmd.steps[0].output, 'a\nb')
  assert.equal(cmd.steps[0].status, 'done')
  const img = codexRolloutSteps(ev({ type: 'item_completed', item: { type: 'Extension', kind: 'image_gen.generation', id: 'exec-2', status: 'completed', revisedPrompt: 'a totem' } }))
  assert.equal(img.steps[0].title, 'Made an image')
  // Encrypted reasoning has no text to show.
  assert.equal(codexRolloutSteps(ev({ type: 'item_completed', item: { type: 'Reasoning', id: 'r', summary_text: [], raw_content: [] } })).steps.length, 0)
  assert.equal(codexRolloutSteps(ev({ type: 'item_completed', item: { type: 'Reasoning', id: 'r', summary_text: ['Planning the icons'] } })).steps[0].kind, 'thinking')
  assert.equal(codexRolloutSteps(ev({ type: 'token_count', info: { total_token_usage: { total_tokens: 1234 } } })).patch.tokens, 1234)
  assert.equal(codexRolloutSteps({ type: 'turn_context', payload: { model: 'gpt-5.6' } }).patch.model, 'gpt-5.6')
  assert.equal(codexRolloutSteps(ev({ type: 'task_complete', last_agent_message: 'Saved 3 icons.' })).patch.summary, 'Saved 3 icons.')
  // Old and new forms of one step share an id, so they fold into one.
  const a = codexRolloutSteps(ev({ type: 'patch_apply_end', call_id: 'exec-9', success: true, changes: { '/x/a.md': {} } })).steps[0]
  const b = codexRolloutSteps(ev({ type: 'item_completed', item: { type: 'FileChange', id: 'exec-9', changes: { '/x/a.md': {} } } })).steps[0]
  assert.equal(a.id, b.id)
})

test('claudeRecordSteps reads thinking, text, tool calls and their results', () => {
  const asst = claudeRecordSteps({ type: 'assistant', uuid: 'u1', message: { model: 'claude-haiku-4-5', content: [
    { type: 'thinking', thinking: 'Need to list /etc' },
    { type: 'thinking', thinking: '' },
    { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls /etc', description: 'List /etc' } },
    { type: 'text', text: 'Done.' },
  ] } })
  assert.equal(asst.patch.model, 'claude-haiku-4-5')
  assert.deepEqual(asst.steps.map((s) => s.kind), ['thinking', 'tool', 'text'])
  assert.equal(asst.steps[1].title, 'List /etc')
  assert.equal(asst.steps[1].status, 'running')
  const res = claudeRecordSteps({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'hosts' }] } })
  assert.deepEqual(res.steps.map((s) => [s.id, s.status, s.output]), [['toolu_1', 'done', 'hosts']])
})

test('foldAgent merges facts, updates a step by id and caps the list', () => {
  let a = foldAgent(null, { agent: { provider: 'codex', via: 'cli', title: 'Icons', status: 'running' } })
  a = foldAgent(a, { step: { id: 't1', kind: 'tool', title: 'Ran a command', status: 'running' } })
  a = foldAgent(a, { step: { id: 't1', kind: 'tool', status: 'done', output: 'ok' } })
  assert.equal(a.steps.length, 1)
  assert.equal(a.steps[0].title, 'Ran a command')
  assert.equal(a.steps[0].status, 'done')
  a = foldAgent(a, { agent: { status: 'done', summary: '' } })
  assert.equal(a.status, 'done')
  assert.equal(a.title, 'Icons')
  for (let i = 0; i < MAX_STEPS + 5; i++) a = foldAgent(a, { step: { id: `x${i}`, kind: 'text', text: String(i) } })
  assert.equal(a.steps.length, MAX_STEPS)
  assert.ok(a.dropped >= 5)
})

test('an agent survives the reply fold, finalize and a save', () => {
  const msg = { role: 'assistant', content: '', parts: [] }
  applyEvent(msg, { type: 'tool', tool: { id: 'c1', phase: 'start', kind: 'command', title: 'Ran codex' } })
  applyEvent(msg, { type: 'agent', toolId: 'c1', agent: { provider: 'codex', via: 'cli', title: 'Icons', status: 'running', startedAt: 1 } })
  applyEvent(msg, { type: 'agent', toolId: 'c1', step: { id: 's1', kind: 'tool', title: 'Ran a command', status: 'running' } })
  applyEvent(msg, { type: 'agent', toolId: 'missing', step: { id: 's2', kind: 'text', text: 'lost' } })
  finalizeMessage(msg, { status: 'done', now: 5 })
  const part = msg.parts[0]
  assert.equal(part.agent.status, 'done')
  assert.equal(part.agent.steps[0].status, 'done')
  const saved = normalizePart(structuredClone(part))
  assert.equal(saved.agent.provider, 'codex')
  assert.equal(saved.agent.steps.length, 1)
  assert.equal(normalizeAgent({ provider: 'x', steps: [{ kind: 'bogus' }] }).steps.length, 0)
  // A background Bash command's task events once made an agent with no provider.
  const bash: Record<string, any> = { parts: [{ type: 'tool', id: 'b1', kind: 'command', title: 'Edit skill, open PR', status: 'done' }] }
  applyEvent(bash, { type: 'agent', toolId: 'b1', agent: { status: 'done', summary: 'Edit skill, open PR' } })
  assert.equal(bash.parts[0].agent, undefined)
  assert.equal(normalizeAgent({ status: 'done', summary: 'Edit skill, open PR', steps: [] }), null)
})

async function tempHome() {
  const dir = await mkdtemp(join(tmpdir(), 'subagents-'))
  return { dir, done: () => rm(dir, { recursive: true, force: true }) }
}

const line = (o) => `${JSON.stringify(o)}\n`

test('watchSessionLog finds the Codex rollout started with this prompt and tails it', async () => {
  const home = await tempHome()
  try {
    const startedAt = Date.now()
    const d = new Date(startedAt)
    const dayDir = join(home.dir, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
    await mkdir(dayDir, { recursive: true })
    const meta = (id) => ({ type: 'session_meta', payload: { id, timestamp: new Date(startedAt).toISOString(), originator: 'codex_exec' } })
    // Someone else's codex session, started at the same moment.
    await writeFile(join(dayDir, 'rollout-other.jsonl'), line(meta('other')) + line({ type: 'event_msg', payload: { type: 'user_message', message: 'unrelated work' } }))
    const mine = join(dayDir, 'rollout-mine.jsonl')
    const steps = []
    const patches = []
    const w = watchSessionLog({ provider: 'codex', prompt: 'Design an app icon for Totem', startedAt, env: { CODEX_HOME: home.dir }, onStep: (s) => steps.push(s), onPatch: (p) => patches.push(p) })
    await writeFile(mine, line(meta('mine')) + line({ type: 'event_msg', payload: { type: 'user_message', message: 'Design an app icon for Totem, please' } }))
    await new Promise((r) => setTimeout(r, 1200))
    await appendFile(mine, line({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'm1', content: [{ type: 'Text', text: 'On it.' }] } } }))
    const found = await w.stop()
    assert.equal(found, true)
    assert.equal(w.file, mine)
    assert.deepEqual(steps.map((s) => s.text), ['On it.'])
    assert.ok(patches.some((p) => p.log === 'live'))
  } finally { await home.done() }
})

test('watchSessionLog finds a new Claude Code session by its first prompt', async () => {
  const home = await tempHome()
  try {
    const startedAt = Date.now()
    const proj = join(home.dir, 'projects', '-tmp-work')
    await mkdir(proj, { recursive: true })
    const steps = []
    const w = watchSessionLog({ provider: 'claude', prompt: 'review the diff in this folder', startedAt, env: { CLAUDE_CONFIG_DIR: home.dir }, onStep: (s) => steps.push(s) })
    await writeFile(join(proj, 'abc.jsonl'),
      line({ type: 'user', timestamp: new Date(startedAt).toISOString(), message: { role: 'user', content: 'review the diff in this folder' } })
      + line({ type: 'assistant', uuid: 'u1', message: { model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Looks fine.' }] } }))
    const found = await w.stop()
    assert.equal(found, true)
    assert.deepEqual(steps.map((s) => s.text), ['Looks fine.'])
  } finally { await home.done() }
})

test('createCliAgentWatch opens an agent on a delegating command and settles it on the result', async () => {
  const home = await tempHome()
  try {
    const events = []
    const watch = createCliAgentWatch({ emit: (e) => events.push(e), env: { CODEX_HOME: home.dir } })
    watch.tool({ id: 'c1', phase: 'start', kind: 'command', input: 'ls -la' })
    watch.tool({ id: 'c2', phase: 'start', kind: 'command', input: 'codex exec "make three icons for the app"' })
    watch.tool({ id: 'c2', phase: 'end', status: 'done', output: 'Saved three icons.' })
    await new Promise((r) => setTimeout(r, 50))
    assert.ok(!events.some((e) => e.toolId === 'c1'))
    assert.equal(events[0].agent.provider, 'codex')
    assert.equal(events[0].agent.title, 'make three icons for the app')
    const last = events.filter((e) => e.agent?.status).pop()
    assert.equal(last.agent.status, 'done')
    assert.equal(last.agent.summary, 'Saved three icons.')
    assert.ok(events.some((e) => e.agent?.log === 'none'))
  } finally { await home.done() }
})

test('watchSessionLog fromEnd skips a resumed rollout\'s earlier turns, not a line half-written', async () => {
  const home = await tempHome()
  try {
    // A resumed thread's rollout from weeks ago: found anywhere under sessions/.
    const dayDir = join(home.dir, 'sessions', '2026', '01', '02')
    await mkdir(dayDir, { recursive: true })
    const file = join(dayDir, 'rollout-2026-01-02T10-00-00-thread-9.jsonl')
    const old = { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 1 } } } }
    const now = { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 2 } } } }
    const next = { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 3 } } } }
    const half = line(now)
    // An earlier turn, then this turn's record caught half-written when the file is found.
    await writeFile(file, line({ type: 'session_meta', payload: { id: 'thread-9' } }) + line(old) + half.slice(0, 20))
    const seen = []
    const w = watchSessionLog({ provider: 'codex', threadId: 'thread-9', env: { CODEX_HOME: home.dir }, fromEnd: true, onRecord: (r) => seen.push(r) })
    await new Promise((r) => setTimeout(r, 300))
    await appendFile(file, half.slice(20) + line(next))
    await w.stop()
    assert.deepEqual(seen.map((r) => r.payload.info.last_token_usage.total_tokens), [2, 3])
  } finally { await home.done() }
})

test('brief agents: a row without its steps, the count and the latest step kept', async () => {
  const { briefAgent, briefMessage, briefEvent, agentBrief, findAgent, supersededSteps } = await import('./subagents.ts')
  const steps = Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, kind: 'tool', title: 'Fetched a page', detail: `shop${i}.test`, at: 100 + i, endedAt: 200 + i }))
  const agent = { provider: 'claude', status: 'running', title: 'Find deals', prompt: 'x'.repeat(5000), dropped: 10, steps }
  const brief = briefAgent(agent)
  assert.equal(brief.steps, undefined)
  assert.equal(brief.brief, true)
  assert.equal(brief.stepCount, 15)
  assert.equal(brief.now, 'Fetched a page · shop4.test')
  assert.equal(brief.lastAt, 204)
  assert.ok(brief.prompt.length <= 300)
  assert.equal(briefAgent(brief), brief, 'already brief: left alone')
  assert.deepEqual(agentBrief({ steps: [{ id: 't', kind: 'thinking', text: 'hmm' }] }), { stepCount: 1, now: 'Thinking' })

  const plain = { id: 'm1', role: 'assistant', parts: [{ type: 'text', text: 'hi' }] }
  assert.equal(briefMessage(plain), plain, 'a message with no agents is the same object')
  const msg = { id: 'm2', role: 'assistant', parts: [{ type: 'text', text: 'hi' }, { type: 'tool', id: 'toolu_1', agent }] }
  const out = briefMessage(msg)
  assert.equal(out.parts[1].agent.steps, undefined)
  assert.equal(msg.parts[1].agent.steps.length, 5, 'the stored message is not touched')

  const stepEvent = { type: 'agent', toolId: 'toolu_1', step: steps[0], seq: 7 }
  const agentOf = (id) => (id === 'toolu_1' ? agent : null)
  assert.deepEqual(briefEvent(stepEvent, agentOf), { type: 'agent', toolId: 'toolu_1', seq: 7, agent: { stepCount: 15, now: 'Fetched a page · shop4.test', lastAt: 204 } })
  const patchEvent = { type: 'agent', toolId: 'toolu_1', agent: { status: 'done', summary: 'ok' } }
  assert.deepEqual(briefEvent(patchEvent, () => null).agent, { status: 'done', summary: 'ok' })
  assert.equal(briefEvent({ type: 'done', message: msg }).message.parts[1].agent.brief, true)
  const delta = { type: 'delta', text: 'a' }
  assert.equal(briefEvent(delta), delta)

  // A re-attach skips every step an agent's later event makes old, never a fact.
  const ev = (seq, toolId, extra) => ({ seq, type: 'agent', toolId, ...extra })
  const replay = [
    ev(1, 'a', { agent: { provider: 'claude', status: 'running' } }),
    ev(2, 'a', { step: { id: 's1' } }), ev(3, 'b', { step: { id: 't1' } }), ev(4, 'a', { step: { id: 's2' } }),
    ev(5, 'a', { agent: { progress: 'x' } }), ev(6, 'a', { step: { id: 's3' } }), { seq: 7, type: 'delta', text: 'hi' },
    ev(8, 'a', { step: { id: 's4' } }), ev(9, 'b', { agent: { status: 'done' } }),
  ]
  assert.deepEqual([...supersededSteps(replay)].sort((x, y) => x - y), [2, 3, 4, 6])
  assert.deepEqual([...supersededSteps(replay, 5)], [6], 'only what is replayed')
  assert.deepEqual(findAgent([plain, msg], 'toolu_1').messageId, 'm2')
  assert.equal(findAgent([plain, msg], 'nope'), null)
})

test('detectAgentCli reads the model flag and never searches for a prompt the shell fills in', () => {
  assert.deepEqual(detectAgentCli('codex exec --skip-git-repo-check "$(cat brief.txt)"'), { provider: 'codex', prompt: '', source: 'brief.txt' })
  assert.deepEqual(detectAgentCli('codex exec -m gpt-6.1-terra "Review this diff carefully: $(git diff)"'), { provider: 'codex', prompt: 'Review this diff carefully:', model: 'gpt-6.1-terra' })
  assert.deepEqual(detectAgentCli('codex exec -c model="gpt-6.2" "$PROMPT"'), { provider: 'codex', prompt: '', model: 'gpt-6.2' })
  assert.equal(detectAgentCli('claude -p --model=haiku "summarise the repo please"').model, 'haiku')
  assert.equal(detectAgentCli('cat brief.txt | codex exec -m o3 -').model, 'o3')
  assert.equal(detectAgentCli('codex exec -p work "make three logos please"').prompt, 'make three logos please')
  // Escaped or single-quoted, a `$` is the prompt's own text.
  assert.equal(detectAgentCli('codex exec "price is \\$199 for the plan today"').prompt, 'price is $199 for the plan today')
  assert.equal(detectAgentCli("codex exec '$(cat x) is literal here'").prompt, '$(cat x) is literal here')
})

test('a delegation whose prompt came from a file finds its log by start time and shows the model and prompt', async () => {
  const home = await tempHome()
  try {
    const d = new Date()
    const dayDir = join(home.dir, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
    await mkdir(dayDir, { recursive: true })
    const events = []
    const watch = createCliAgentWatch({ emit: (e) => events.push(e), env: { CODEX_HOME: home.dir } })
    watch.tool({ id: 'a', phase: 'start', kind: 'command', input: 'codex exec --skip-git-repo-check "$(cat brief.txt)"' })
    watch.tool({ id: 'b', phase: 'start', kind: 'command', input: 'codex exec --skip-git-repo-check "$(cat other.txt)"' })
    assert.equal(events[0].agent.title, 'Prompt from brief.txt')
    const at = new Date().toISOString()
    const rollout = (id, prompt, model) => line({ type: 'session_meta', payload: { id, timestamp: at, originator: 'codex_exec' } })
      + line({ type: 'turn_context', payload: { model } })
      + line({ type: 'event_msg', payload: { type: 'user_message', message: prompt } })
    await writeFile(join(dayDir, 'rollout-a.jsonl'), rollout('a', 'Verify the billing API claim.\nCite sources.', 'gpt-6.1-terra'))
    await new Promise((r) => setTimeout(r, 30))
    await writeFile(join(dayDir, 'rollout-b.jsonl'), rollout('b', 'Check the other claim.', 'gpt-6.2'))
    await new Promise((r) => setTimeout(r, 1200))
    watch.tool({ id: 'a', phase: 'end', status: 'done', output: 'F1. Default access is broad.' })
    watch.tool({ id: 'b', phase: 'end', status: 'done', output: 'Fine.' })
    await new Promise((r) => setTimeout(r, 100))
    const fold = (id) => events.filter((e) => e.toolId === id).reduce((a, e) => foldAgent(a, e), null)
    const folded = [fold('a'), fold('b')]
    const first = folded.find((x) => x?.model === 'gpt-6.1-terra')
    const second = folded.find((x) => x?.model === 'gpt-6.2')
    assert.ok(first && second && first !== second, `expected two distinct logs, got ${JSON.stringify(folded.map((x) => x?.model))}`)
    assert.equal(first.title, 'Verify the billing API claim.')
    assert.equal(first.log, 'live')
    // Started together, the second never takes the first's log.
    assert.equal(second.prompt, 'Check the other claim.')
    assert.equal(second.log, 'live')
  } finally { await home.done() }
})

test('a delegation shows the model it was given even when its log is never found', async () => {
  const home = await tempHome()
  try {
    const events = []
    const watch = createCliAgentWatch({ emit: (e) => events.push(e), env: { CODEX_HOME: home.dir } })
    watch.tool({ id: 'c', phase: 'start', kind: 'command', input: 'codex exec -m gpt-6.1-terra "make three icons for the app"' })
    watch.tool({ id: 'c', phase: 'end', status: 'done', output: 'Done.' })
    await new Promise((r) => setTimeout(r, 50))
    const agent = events.filter((e) => e.toolId === 'c').reduce((a, e) => foldAgent(a, e), null)
    assert.equal(agent.model, 'gpt-6.1-terra')
    assert.equal(agent.log, 'none')
  } finally { await home.done() }
})

test('antigravityRecordSteps parses thinking, text, decoded tool calls, and matching GENERIC results', () => {
  const plan = antigravityRecordSteps({
    step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-04T14:00:00Z',
    model: 'gemini-4-neon-high', input_tokens: 1200, cache_read_tokens: 3800, output_tokens: 200,
    thinking: 'Check the diff first.',
    content: 'Reading files.',
    tool_calls: [
      { name: 'read_file', args: { Path: '"/repo/a.mjs"' } },
      { name: 'run_command', args: { CommandLine: '"git status"', toolSummary: '"Check git status"' } },
    ],
  })
  assert.equal(plan.patch.model, 'gemini-4-neon-high')
  assert.equal(plan.patch.tokens, 5200)
  assert.deepEqual(plan.steps.map((s) => [s.id, s.kind]), [
    ['agy:1:thinking', 'thinking'],
    ['agy:1:text', 'text'],
    ['agy:2', 'tool'],
    ['agy:3', 'tool'],
  ])
  assert.equal(plan.steps[2].title, 'Read a file')
  assert.equal(plan.steps[2].detail, '/repo/a.mjs')
  assert.equal(plan.steps[3].title, 'Check git status')
  assert.equal(plan.steps[3].detail, 'git status')

  const resOk = antigravityRecordSteps({
    step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-12-04T14:00:01Z',
    content: 'Created At: 2026-12-04T09:00:00-05:00\nCompleted At: 2026-12-04T09:00:01-05:00\nShowing lines 1-2\n1: ok',
  })
  assert.equal(resOk.steps[0].id, 'agy:2')
  assert.equal(resOk.steps[0].status, 'done')
  assert.equal(resOk.steps[0].output, 'Showing lines 1-2\n1: ok')

  const resErr = antigravityRecordSteps({
    step_index: 3, type: 'GENERIC', status: 'ERROR', error: 'permission denied',
  })
  assert.equal(resErr.steps[0].id, 'agy:3')
  assert.equal(resErr.steps[0].status, 'error')
  assert.equal(resErr.steps[0].output, 'permission denied')

  // CANCELED tool steps map to error; failed PLANNER_RESPONSE content is skipped.
  const resCanceled = antigravityRecordSteps({
    step_index: 4, type: 'GENERIC', status: 'CANCELED', content: 'Created At: x\nAborted by user',
  })
  assert.equal(resCanceled.steps[0].status, 'error')
  assert.equal(resCanceled.steps[0].output, 'Aborted by user')
  const errPlan = antigravityRecordSteps({
    step_index: 5, type: 'PLANNER_RESPONSE', status: 'ERROR', model: 'gemini-4-neon-high',
    thinking: 'Retrying.', content: 'unexpected EOF',
  })
  assert.deepEqual(errPlan.steps.map((s) => s.kind), ['thinking'])

  // Folding PLANNER_RESPONSE then GENERIC updates tool steps in place by id.
  let a = foldAgent(null, { agent: { provider: 'antigravity', status: 'running' } })
  for (const step of [...plan.steps, ...resOk.steps, ...resErr.steps]) a = foldAgent(a, { step })
  assert.equal(a.steps.length, 4)
  assert.equal(a.steps[2].status, 'done')
  assert.equal(a.steps[3].status, 'error')
})

test('antigravitySubagentNotices parses idle, failure, and direct-message subagent completions', () => {
  const idA = '15bff481-39a5-4a6d-9cda-f012317882d7'
  const idB = 'f0924b09-97a3-4c97-b626-667d72642746'
  assert.deepEqual(antigravitySubagentNotices({
    type: 'SYSTEM_MESSAGE',
    content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-04T14:02:08Z sender=system priority=MESSAGE_PRIORITY_HIGH content=Subagent ${idB} has gone idle. This was the subagent's most recent response: All checks pass.\n</SYSTEM_MESSAGE>`,
  }), [{ childId: idB, terminal: true, error: false, summary: 'All checks pass.' }])

  // Direct messages are non-terminal progress/summary updates, never early settlement.
  assert.deepEqual(antigravitySubagentNotices({
    type: 'SYSTEM_MESSAGE',
    content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-04T14:02:14Z sender=${idA} priority=MESSAGE_PRIORITY_HIGH content=Found 2 issues.\n</SYSTEM_MESSAGE>`,
  }), [{ childId: idA, terminal: false, error: false, summary: 'Found 2 issues.' }])

  assert.deepEqual(antigravitySubagentNotices({
    type: 'SYSTEM_MESSAGE',
    content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-04T14:02:14Z sender=system priority=MESSAGE_PRIORITY_HIGH content=Subagent ${idA} failed: rate limited\n</SYSTEM_MESSAGE>`,
  }), [{ childId: idA, terminal: true, error: true, summary: 'rate limited' }])

  // First line containing `content=`, replies quoting `</SYSTEM_MESSAGE>`, and partial `[Message]` headers survive intact.
  assert.deepEqual(antigravitySubagentNotices({
    type: 'SYSTEM_MESSAGE',
    content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-04T14:02:08Z sender=system priority=MESSAGE_PRIORITY_HIGH content=Subagent ${idB} has gone idle. This was the subagent's most recent response: check meta content=width, </SYSTEM_MESSAGE>,\n[Message] timestamp=2026-12-04T14:02:08Z sender=example without content stays intact.\n</SYSTEM_MESSAGE>`,
  }), [{ childId: idB, terminal: true, error: false, summary: 'check meta content=width, </SYSTEM_MESSAGE>,\n[Message] timestamp=2026-12-04T14:02:08Z sender=example without content stays intact.' }])

  // Unrelated system messages produce no notices.
  assert.deepEqual(antigravitySubagentNotices({
    type: 'SYSTEM_MESSAGE',
    content: '<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-04T14:02:08Z sender=system priority=MESSAGE_PRIORITY_HIGH content=[Notice] All your background tasks have been stopped.\n</SYSTEM_MESSAGE>',
  }), [])

  assert.equal(extractAgyPrompt('<USER_REQUEST>\nReview PR #42\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>'), 'Review PR #42')
  assert.equal(extractAgyPrompt('<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=p priority=H content=Check meta content=width now\n</SYSTEM_MESSAGE>'), 'Check meta content=width now')
})

test('watchSessionLog and createCliAgentWatch tail an Antigravity CLI transcript and explicit logPath', async () => {
  const home = await tempHome()
  try {
    const brain = join(home.dir, '.gemini', 'antigravity-cli', 'brain')
    const subDir = join(brain, 'sub-1111-2222-3333', '.system_generated', 'logs')
    const cliDir = join(brain, 'cli-1111-2222-3333', '.system_generated', 'logs')
    await mkdir(subDir, { recursive: true })
    await mkdir(cliDir, { recursive: true })
    // A subagent transcript (starts with SYSTEM_MESSAGE) must not be claimed by a CLI run.
    await writeFile(join(subDir, 'transcript.jsonl'),
      line({ step_index: 0, type: 'SYSTEM_MESSAGE', created_at: new Date().toISOString(), content: '<SYSTEM_MESSAGE>\n[Message] sender=parent content=child work\n</SYSTEM_MESSAGE>' }))

    const events = []
    const watch = createCliAgentWatch({ emit: (e) => events.push(e), env: { HOME: home.dir } })
    watch.tool({ id: 'a1', phase: 'start', kind: 'command', input: 'agy --model gemini-4-neon-high --settings /tmp/s.json --print-timeout 20m -p "$(cat brief.txt)"' })
    assert.equal(events[0].agent.provider, 'antigravity')
    assert.equal(events[0].agent.model, 'gemini-4-neon-high')
    assert.equal(events[0].agent.title, 'Prompt from brief.txt')

    await writeFile(join(cliDir, 'transcript.jsonl'),
      line({ step_index: 0, type: 'USER_INPUT', created_at: new Date().toISOString(), content: '<USER_REQUEST>\nAudit the auth flow carefully.\n</USER_REQUEST>' })
      + line({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: new Date().toISOString(), model: 'gemini-4-neon-high', input_tokens: 400, output_tokens: 50, thinking: 'Checking auth.', tool_calls: [{ name: 'read_file', args: { Path: '"/repo/auth.mjs"' } }] })
      + line({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: new Date().toISOString(), content: 'Created At: x\nCompleted At: y\n1: ok' }))
    await new Promise((r) => setTimeout(r, 1100))
    watch.tool({ id: 'a1', phase: 'end', status: 'done', output: 'Clean.' })
    await new Promise((r) => setTimeout(r, 100))
    const folded = events.filter((e) => e.toolId === 'a1').reduce((a, e) => foldAgent(a, e), null)
    assert.equal(folded.log, 'live')
    assert.equal(folded.title, 'Audit the auth flow carefully.')
    assert.equal(folded.prompt, 'Audit the auth flow carefully.')
    assert.equal(folded.steps.length, 2)
    assert.equal(folded.steps[1].title, 'Read a file')
    assert.equal(folded.steps[1].status, 'done')

    // Explicit logPath created AFTER the watcher starts is still found and tailed.
    const latePath = join(brain, 'late-child', '.system_generated', 'logs', 'transcript.jsonl')
    const lateSteps = []
    const lateWatch = watchSessionLog({ provider: 'antigravity', logPath: latePath, env: { HOME: home.dir }, onStep: (s) => lateSteps.push(s) })
    await new Promise((r) => setTimeout(r, 100))
    await mkdir(join(brain, 'late-child', '.system_generated', 'logs'), { recursive: true })
    await writeFile(latePath, line({ step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-low', content: 'PONG' }))
    await lateWatch.flush()
    const ok = await lateWatch.stop()
    assert.equal(ok, true)
    assert.deepEqual(lateSteps.map((s) => s.text), ['PONG'])
  } finally { await home.done() }
})

test('createAntigravitySubagentWatch keeps watching across direct messages, handles immediate error once, and awaits cli finish in close()', async () => {
  const home = await tempHome()
  try {
    const brain = join(home.dir, '.gemini', 'antigravity-cli', 'brain')
    const parentId = '11111111-1111-1111-1111-111111111111'
    const childId = '22222222-2222-2222-2222-222222222222'
    const parentLog = join(brain, parentId, '.system_generated', 'logs', 'transcript.jsonl')
    const childLog = join(brain, childId, '.system_generated', 'logs', 'transcript.jsonl')
    await mkdir(join(brain, parentId, '.system_generated', 'logs'), { recursive: true })
    await mkdir(join(brain, childId, '.system_generated', 'logs'), { recursive: true })

    // Pre-populate parent log as if resumed from an earlier turn, plus a fast child notice.
    await writeFile(parentLog, line({ step_index: 0, type: 'USER_INPUT', created_at: '2020-01-01T00:00:00Z', content: 'old turn' }))

    const agentEvents = []
    const toolEvents = []
    const watch = createAntigravitySubagentWatch({
      idPrefix: 'agy-run1', env: { HOME: home.dir }, watchSessionLog,
      onAgent: (e) => agentEvents.push(e),
      onTool: (t) => toolEvents.push(t),
    })
    watch.session(parentId)
    // Immediate failed launch emits running once, then one terminal error.
    watch.step({ step_index: 1, state: 'ERROR', tool_name: 'invoke_subagent', tool_info: { error: 'boom' }, subagent_info: { subagents: [{ type_name: 'research', role: 'Bad' }] } })
    const badErrs = agentEvents.filter((e) => e.toolId === 'agy-run1-1' && e.agent?.status === 'error')
    assert.equal(badErrs.length, 1)

    // Launch a real child, send a non-terminal direct message, then append another step + failure.
    // Also pre-write a failure notice for a second child before its launch registers (buffered until launch).
    const childB = '33333333-3333-3333-3333-333333333333'
    const childBLog = join(brain, childB, '.system_generated', 'logs', 'transcript.jsonl')
    await mkdir(join(brain, childB, '.system_generated', 'logs'), { recursive: true })
    watch.step({ step_index: 2, state: 'DONE', tool_name: 'invoke_subagent', subagent_info: { subagents: [{ type_name: 'research', role: 'Worker', initial_prompt: 'Do work', conversation_id: childId, log_uri: `file://${childLog}` }] } })
    await appendFile(parentLog,
      line({ step_index: 3, type: 'SYSTEM_MESSAGE', created_at: new Date().toISOString(), content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-04T14:00:01Z sender=${childId} priority=H content=Halfway there\n</SYSTEM_MESSAGE>` })
      + line({ step_index: 4, type: 'SYSTEM_MESSAGE', created_at: new Date().toISOString(), content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-04T14:00:02Z sender=system priority=H content=Subagent ${childB} failed: early boom\n</SYSTEM_MESSAGE>` }))
    watch.flush()
    await new Promise((r) => setTimeout(r, 100))
    // Still running after direct message; progress updated.
    const mid = agentEvents.filter((e) => e.toolId === 'agy-run1-2').reduce((a, e) => foldAgent(a, e), null)
    assert.equal(mid.status, 'running')
    assert.equal(mid.progress, 'Halfway there')
    // Register childB after its failure notice was already read; buffered notice settles it as error.
    watch.step({ step_index: 5, state: 'DONE', tool_name: 'invoke_subagent', subagent_info: { subagents: [{ type_name: 'research', role: 'Fast Fail', initial_prompt: 'Fail fast', conversation_id: childB, log_uri: `file://${childBLog}` }] } })

    // Subsequent child step and terminal failure still arrive.
    await writeFile(childLog, line({ step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-low', content: 'Working on part 2' }))
    await appendFile(parentLog, line({ step_index: 6, type: 'SYSTEM_MESSAGE', created_at: new Date().toISOString(), content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-04T14:00:03Z sender=system priority=H content=Subagent ${childId} failed: disk full\n</SYSTEM_MESSAGE>` }))
    watch.flush()
    const agentsOut = await watch.close({ sawResult: true })
    assert.equal(agentsOut, 0)
    const fin = agentEvents.filter((e) => e.toolId === 'agy-run1-2').reduce((a, e) => foldAgent(a, e), null)
    assert.equal(fin.status, 'error')
    assert.equal(fin.summary, 'disk full')
    assert.ok(fin.steps.some((s) => s.text === 'Working on part 2'))
    const finB = agentEvents.filter((e) => e.toolId === 'agy-run1-5').reduce((a, e) => foldAgent(a, e), null)
    assert.equal(finB.status, 'error')
    assert.equal(finB.summary, 'early boom')

    // A native Antigravity transcript stays excluded from promptless CLI matching even
    // after the native turn finishes, and createCliAgentWatch.close() awaits finish().
    const nativeLog = join(brain, 'native-chat-1', '.system_generated', 'logs', 'transcript.jsonl')
    const cliLog = join(brain, 'cli-chat-2', '.system_generated', 'logs', 'transcript.jsonl')
    await mkdir(join(brain, 'native-chat-1', '.system_generated', 'logs'), { recursive: true })
    await mkdir(join(brain, 'cli-chat-2', '.system_generated', 'logs'), { recursive: true })
    await writeFile(nativeLog, line({ step_index: 0, type: 'USER_INPUT', created_at: new Date().toISOString(), content: '<USER_REQUEST>\nUnrelated native chat\n</USER_REQUEST>' }))
    markNativeSessionLog(nativeLog)
    const cliEvents = []
    const cliWatch = createCliAgentWatch({ emit: (e) => cliEvents.push(e), env: { HOME: home.dir } })
    cliWatch.tool({ id: 'c1', phase: 'start', kind: 'command', input: 'agy -p "$(cat brief.txt)"' })
    await writeFile(cliLog, line({ step_index: 0, type: 'USER_INPUT', created_at: new Date().toISOString(), content: '<USER_REQUEST>\nReal CLI brief\n</USER_REQUEST>' })
      + line({ step_index: 1, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-high', content: 'Done CLI' }))
    cliWatch.tool({ id: 'c1', phase: 'end', status: 'done', output: 'Done CLI' })
    await cliWatch.close()
    const folded = cliEvents.filter((e) => e.toolId === 'c1').reduce((a, e) => foldAgent(a, e), null)
    assert.equal(folded.status, 'done')
    assert.equal(folded.prompt, 'Real CLI brief')
    assert.ok(folded.steps.some((s) => s.text === 'Done CLI'))

    // Explicit resumed CLI run (`agy -r <id> -p ...`) skips even a same-second prior turn
    // and reads fast current-turn records already on disk.
    const resumedId = 'resumed-cli-9'
    const resumedLog = join(brain, resumedId, '.system_generated', 'logs', 'transcript.jsonl')
    await mkdir(join(brain, resumedId, '.system_generated', 'logs'), { recursive: true })
    const nowIso = new Date().toISOString()
    await writeFile(resumedLog,
      line({ step_index: 0, type: 'USER_INPUT', created_at: nowIso, content: '<USER_REQUEST>\nOld prompt\n</USER_REQUEST>' })
      + line({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: nowIso, model: 'gemini-4-neon-low', content: 'Old answer' })
      + line({ step_index: 2, type: 'USER_INPUT', created_at: nowIso, content: '<USER_REQUEST>\nFollow up on resumed session\n</USER_REQUEST>' })
      + line({ step_index: 3, type: 'PLANNER_RESPONSE', created_at: nowIso, model: 'gemini-4-neon-high', content: 'Resumed answer' }))
    const resEvents = []
    const resWatch = createCliAgentWatch({ emit: (e) => resEvents.push(e), env: { HOME: home.dir } })
    resWatch.tool({ id: 'r1', phase: 'start', kind: 'command', input: `agy -r ${resumedId} -p "Follow up on resumed session"` })
    resWatch.tool({ id: 'r1', phase: 'end', status: 'done', output: 'Resumed answer' })
    await resWatch.close()
    const resFolded = resEvents.filter((e) => e.toolId === 'r1').reduce((a, e) => foldAgent(a, e), null)
    assert.equal(resFolded.log, 'live')
    assert.ok(resFolded.steps.some((s) => s.text === 'Resumed answer'))
    assert.ok(!resFolded.steps.some((s) => s.text === 'Old answer'))
  } finally { await home.done() }
})
