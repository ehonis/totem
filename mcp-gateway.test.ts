// A downstream that hangs or pages forever must not stop the gateway serving (#149).
// Every server here is a local fixture: a child process (fixtures/mcp-gateway) or
// an http.createServer on 127.0.0.1. Nothing reaches the network or the real
// manifest, and every test checks the processes it started are gone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { gatewayT3Call } from './todos/t3-lookup.ts'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

// The gateway reads its OAuth token directory once, at import.
const OAUTH_DIR = mkdtempSync(join(tmpdir(), 'totem-gateway-oauth-'))
process.env.GATEWAY_OAUTH_DIR = OAUTH_DIR
process.on('exit', () => rmSync(OAUTH_DIR, { recursive: true, force: true }))
const { Gateway, serverRoute, normalizeOAuthRegistration, rewriteToolDescriptions } = await import('./mcp-gateway.ts')

const HERE = import.meta.dirname
const GATEWAY = join(HERE, 'mcp-gateway.ts')
const FIXTURE = join(HERE, 'fixtures', 'mcp-gateway', 'stdio-server.ts')
const FAST = { handshakeMs: 300, pageMs: 300, serverMs: 800 }
// For tests about what a server says once it is up, not how long it takes: a fixture is a
// Node process, and on a loaded runner its start alone took longer than FAST's 300 ms
// handshake (#433). Paging keeps FAST's budget.
const STARTS = { ...FAST, handshakeMs: 3000, serverMs: 3500 }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// A port nothing listens on, so a built-in bridge slice (when a .env supplies a
// secret) is refused at once instead of reaching a running bridge.
const closedPort = await new Promise((resolve) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port }: any = s.address(); s.close(() => resolve(port)) })
})
process.env.BRIDGE_PORT = String(closedPort)
delete process.env.TOTEM_BROWSER_TOKEN

const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const readPids = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number) : [])

// A temp dir and the pid file fixtures append to. Whatever a test started is
// killed afterwards, even if it failed half way: after hooks run in the order
// they were registered, so the reaping goes first, while the pid file still exists.
function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'totem-gateway-test-'))
  const pidFile = join(dir, 'pids')
  t.after(() => { for (const pid of readPids(pidFile)) { try { process.kill(pid, 'SIGKILL') } catch {} } })
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, pidFile }
}

async function waitFor(check, ms = 8000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (check()) return true
    await sleep(25)
  }
  return check()
}

function stdioServer(mode, pidFile, env = {}) {
  return { transport: 'stdio', command: process.execPath, args: [FIXTURE, mode], env: { FIXTURE_PID_FILE: pidFile, ...env } }
}

// The same server started through sh, which touches `stampFile` the moment it is spawned
// and notes its pid, then execs node (same pid, same tree). The gateway starts a server's
// budget as it spawns it, after its own start (Node, the task database), so the stamp's
// mtime is where the budget starts. Timing from the gateway's own spawn instead counted a
// Node start that took seconds on a loaded runner (#433). The stamp comes first: with no
// stamp, sh never ran a command, so it started nothing and noted no pid.
function stampedServer(mode, pidFile, stampFile) {
  const script = ': > "$FIXTURE_SPAWN_STAMP"; echo $$ >> "$FIXTURE_PID_FILE"; exec "$0" "$@"'
  return { transport: 'stdio', command: '/bin/sh', args: ['-c', script, process.execPath, FIXTURE, mode], env: { FIXTURE_PID_FILE: pidFile, FIXTURE_SPAWN_STAMP: stampFile } }
}
const spawnedAt = (stampFile) => statSync(stampFile).mtimeMs

// Stand-ins for the in-process built-ins, so no test opens the task database.
function fakeBuiltin(name) {
  return {
    async start() {},
    async listTools() { return [{ name, description: name, inputSchema: { type: 'object' } }] },
    async callTool() { return { content: [{ type: 'text', text: name }] } },
    close() {},
  }
}
const builtins = () => ({ taskClient: fakeBuiltin('list'), listClient: fakeBuiltin('list') })

test('a hung stdio server times out at initialize, is killed with its children, and built-ins still list', { timeout: 10_000 }, async (t) => {
  const { pidFile } = tempDir(t)
  // Two node processes must boot before the deadline, or the launcher dies before its
  // child exists and there is no tree to kill; on a loaded runner that took over 500 ms.
  const timeouts = { ...FAST, handshakeMs: 3000, serverMs: 3500 }
  const gateway = new Gateway({ servers: { stuck: stdioServer('launcher', pidFile) } }, { ...builtins(), timeouts })
  t.after(() => gateway.closeAll())

  const started = Date.now()
  await gateway.connectAll()
  assert.ok(Date.now() - started < timeouts.serverMs + 1000, 'connectAll settles within the budget')

  const names = gateway.tools.map((tool) => tool.name)
  assert.ok(names.includes('tasks__list') && names.includes('lists__list'))
  assert.ok(!names.some((n) => n.startsWith('stuck__')))

  const health = gateway.health.get('stuck')
  assert.equal(health.ok, false)
  assert.equal(health.timedOut, true)
  assert.equal(health.phase, 'initialize')
  assert.match(health.error, /no answer to initialize after 3s/)
  assert.equal(gateway.statusReport().servers.find((s) => s.id === 'stuck').timedOut, true)

  await waitFor(() => readPids(pidFile).length === 2)
  const pids = readPids(pidFile)
  assert.equal(pids.length, 2, 'the launcher and the server it started')
  assert.ok(await waitFor(() => pids.every((pid) => !alive(pid))), 'launcher and server are both gone, though the server ignores SIGTERM')
})

test('a server that repeats its tools/list cursor stops on the repeat', { timeout: 10_000 }, async (t) => {
  const { pidFile } = tempDir(t)
  const gateway = new Gateway({ servers: { loop: stdioServer('repeat-cursor', pidFile) } }, { builtins: false, timeouts: STARTS })
  await gateway.connectAll()
  const health = gateway.health.get('loop')
  assert.equal(health.ok, true)
  assert.deepEqual(health.tools, ['echo'])
  assert.match(health.warning, /repeated a cursor/)
  assert.deepEqual(gateway.tools.map((tool) => tool.name), ['loop__echo'])
  gateway.closeAll()
  assert.ok(await waitFor(() => readPids(pidFile).every((pid) => !alive(pid))))
})

test('a server that pages for ever stops at the page cap', { timeout: 10_000 }, async (t) => {
  const { pidFile } = tempDir(t)
  const gateway = new Gateway({ servers: { endless: stdioServer('endless', pidFile) } }, { builtins: false, timeouts: { ...STARTS, maxPages: 5 } })
  await gateway.connectAll()
  const health = gateway.health.get('endless')
  assert.equal(health.ok, true)
  assert.equal(health.toolCount, 5)
  assert.match(health.warning, /after 5 pages/)
  gateway.closeAll()
  assert.ok(await waitFor(() => readPids(pidFile).every((pid) => !alive(pid))))
})

test('an HTTP server that never answers, or stalls mid-body, is aborted with the same health', { timeout: 10_000 }, async (t) => {
  const closedRequests = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const msg = JSON.parse(body)
      res.on('close', () => closedRequests.push(`${req.url} ${msg.method}`))
      if (req.url === '/silent') return // never answers at all
      // /stalls: a normal handshake, then tools/list sends its SSE headers and stops.
      if (msg.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'stalls', version: '1' } } }))
      }
      if (msg.id == null) { res.writeHead(202); return res.end() }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.flushHeaders()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r as () => void))
  t.after(() => { server.closeAllConnections(); server.close() })
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`

  const gateway = new Gateway({
    servers: {
      silent: { transport: 'http', url: `${base}/silent` },
      stalls: { transport: 'http', url: `${base}/stalls` },
    },
  }, { builtins: false, timeouts: FAST })
  const started = Date.now()
  await gateway.connectAll()
  assert.ok(Date.now() - started < FAST.serverMs + 1000)

  const silent = gateway.health.get('silent')
  assert.equal(silent.timedOut, true)
  assert.equal(silent.phase, 'initialize')
  assert.match(silent.error, /no answer to initialize/)

  const stalls = gateway.health.get('stalls')
  assert.equal(stalls.timedOut, true)
  assert.equal(stalls.phase, 'tools/list')
  assert.match(stalls.error, /no answer to tools\/list/)

  // Both stuck requests were dropped by the gateway, not left open.
  assert.ok(await waitFor(() => closedRequests.includes('/silent initialize') && closedRequests.includes('/stalls tools/list')))
})

test('a tools/call slower than every connect timeout still succeeds', { timeout: 15_000 }, async (t) => {
  const { pidFile } = tempDir(t)
  // Connect budgets roomy enough for a busy runner to start the fixture; the call outlasts
  // all of them.
  const timeouts = { handshakeMs: 2000, pageMs: 2000, serverMs: 2500 }
  const gateway = new Gateway({ servers: { slow: stdioServer('slow-call', pidFile, { FIXTURE_CALL_MS: '3500' }) } }, { builtins: false, timeouts })
  await gateway.connectAll()
  assert.equal(gateway.health.get('slow').ok, true)
  const result = await gateway.callTool('slow__slow_echo', {})
  assert.equal(result.content[0].text, 'done: slow_echo')
  gateway.closeAll()
  assert.ok(await waitFor(() => readPids(pidFile).every((pid) => !alive(pid))))
})

// The gateway as the CLIs run it: its own process, a temp manifest and temp data.
function gatewayEnv(dir, servers, timeouts) {
  const manifest = join(dir, 'manifest.json')
  writeFileSync(manifest, JSON.stringify({ servers }))
  return {
    ...process.env,
    MCP_MANIFEST_FILE: manifest,
    GATEWAY_OAUTH_DIR: join(dir, 'oauth'),
    TODO_DATABASE_FILE: join(dir, 'todos.db'),
    ACTION_LOG_FILE: join(dir, 'action-log.jsonl'),
    TOOL_USAGE_LOG: join(dir, 'tool-usage.jsonl'),
    BRIDGE_PORT: String(closedPort),
    MCP_GATEWAY_HANDSHAKE_MS: String(timeouts.handshakeMs),
    MCP_GATEWAY_PAGE_MS: String(timeouts.pageMs),
    MCP_GATEWAY_SERVER_MS: String(timeouts.serverMs),
    MCP_GATEWAY_LIST_MS: String(timeouts.listMs || 60_000),
  }
}

function spawnGateway(t, args, env) {
  const child = spawn(process.execPath, [GATEWAY, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (c) => { stderr += c })
  t.after(() => { try { child.kill('SIGKILL') } catch {} })
  const exited = new Promise<any>((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  return { child, exited, stderr: () => stderr }
}

test('a tools/call given a deadline is cancelled on the server when it passes', { timeout: 15_000 }, async (t) => {
  const { dir, pidFile } = tempDir(t)
  const logFile = join(dir, 'notes.log')
  const timeouts = { handshakeMs: 2000, pageMs: 2000, serverMs: 2500 }
  const gateway = new Gateway({ servers: { slow: stdioServer('slow-call', pidFile, { FIXTURE_CALL_MS: '5000', FIXTURE_LOG: logFile }) } }, { builtins: false, timeouts })
  await gateway.connectAll()
  await assert.rejects(gateway.callTool('slow__slow_echo', {}, { timeoutMs: 200 }), /200|answer/i)
  assert.ok(await waitFor(() => existsSync(logFile) && readFileSync(logFile, 'utf8').includes('notifications/cancelled')), 'the server was told to stop')
  const note = readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.method === 'notifications/cancelled')
  assert.equal(typeof note.params.requestId, 'number')
  gateway.closeAll()
  assert.ok(await waitFor(() => readPids(pidFile).every((pid) => !alive(pid))))
})

test('a stdio server that quits at once only fails its own connection', { timeout: 10_000 }, async (t) => {
  const sh = (script) => ({ transport: 'stdio', command: '/bin/sh', args: ['-c', script] })
  const servers = {
    quits: sh('exit 3'),
    // Its input is already closed when it answers, so the gateway's next write always hits a broken pipe.
    deaf: sh(`read -r line; exec 0<&-; echo '{"jsonrpc":"2.0","id":1,"result":{}}'; exec sleep 5`),
    good: { client: fakeBuiltin('echo') },
  }
  const gateway = new Gateway({ servers }, { builtins: false, timeouts: STARTS })
  t.after(() => gateway.closeAll())
  await gateway.connectAll()

  assert.match(gateway.health.get('quits').error, /^(closed its input \(EPIPE\)|exited \(code 3\))$/)
  assert.equal(gateway.health.get('deaf').error, 'closed its input (EPIPE)')
  assert.deepEqual(gateway.tools.map((tool) => tool.name), ['good__echo'])
  assert.equal((await gateway.callTool('good__echo', {})).content[0].text, 'echo')
})

test('a request that arrives after its stdio server quit is dropped', { timeout: 10_000 }, async (t) => {
  // The background process holds the server's stdout open and pings once the server is gone.
  const quitsThenPings = '(while kill -0 $$ 2>/dev/null; do sleep 0.05; done; sleep 0.2; echo \'{"jsonrpc":"2.0","id":1,"method":"ping"}\') & read -r line; exit 3'
  const gateway = new Gateway({ servers: { quits: { transport: 'stdio', command: '/bin/sh', args: ['-c', quitsThenPings] } } }, { builtins: false, timeouts: STARTS })
  t.after(() => gateway.closeAll())
  const connected = gateway.connectAll()
  const [client] = gateway.connecting
  const allRead = once(client.child.stdout, 'end')
  await connected
  assert.equal(gateway.health.get('quits').error, 'exited (code 3)')
  await allRead
})

// The time the gateway takes to report and exit once it has given up on a server.
const EXIT_SLACK_MS = 3000

test('--status against a hung manifest exits within the budget and names the hung server', { timeout: 30_000 }, async (t) => {
  const { dir, pidFile } = tempDir(t)
  const stamp = join(dir, 'spawned')
  const { child, exited, stderr } = spawnGateway(t, ['--status'], gatewayEnv(dir, { stuck: stampedServer('launcher', pidFile, stamp) }, FAST))
  let stdout = ''
  child.stdout.on('data', (c) => { stdout += c })
  // When the gateway logs that it gave up on the hung server (it kills it then).
  let gaveUpAt = null
  child.stderr.on('data', () => { if (gaveUpAt === null && stderr().includes('downstream "stuck" failed')) gaveUpAt = Date.now() })
  const { code }: any = await exited
  const exitedAt = Date.now()
  assert.equal(code, 0, stderr())

  const report = JSON.parse(stdout)
  const stuck = report.servers.find((s) => s.id === 'stuck')
  assert.equal(stuck.ok, false)
  assert.equal(stuck.timedOut, true)
  assert.equal(stuck.phase, 'initialize')
  assert.equal(report.servers.find((s) => s.id === 'tasks').ok, true)
  assert.ok(gaveUpAt !== null, 'the gateway logged giving up on the hung server')
  assert.ok(exitedAt - gaveUpAt < EXIT_SLACK_MS, `exited ${exitedAt - gaveUpAt} ms after giving up on the hung server`)

  if (existsSync(stamp)) {
    const took = exitedAt - spawnedAt(stamp)
    t.diagnostic(`exited ${took} ms after spawning the hung server`)
    assert.ok(took < FAST.serverMs + EXIT_SLACK_MS, `exited ${took} ms after spawning the hung server, budget ${FAST.serverMs} ms`)
  } else {
    // On a loaded runner the gateway can give up and SIGKILL the server before sh runs its
    // first command (#433). Giving up only ever happens on a timer, and one as long as the
    // defaults (30 s handshake, 45 s per server) would have let sh run: so the gateway gave
    // up on the short budget, with nothing started that could outlive it.
    t.diagnostic('the hung server was killed before it ran a command')
    assert.deepEqual(readPids(pidFile), [], 'nothing was started')
  }
  assert.ok(await waitFor(() => readPids(pidFile).every((pid) => !alive(pid))), 'the hung server and its children are gone')
})

test('serving: initialize is answered at once, tools/list waits for the budget and lists built-ins', { timeout: 40_000 }, async (t) => {
  const { dir, pidFile } = tempDir(t)
  // The initialize sent at spawn waits in the pipe while the gateway starts, which can take
  // seconds on a loaded runner. Its reply is timed from the hung server's spawn: a gateway
  // that waited for that server could not answer before its handshake budget ran out.
  const timeouts = { handshakeMs: 4000, pageMs: 4000, serverMs: 5000 }
  const stamp = join(dir, 'spawned')
  const { child, exited } = spawnGateway(t, [], gatewayEnv(dir, { stuck: stampedServer('launcher', pidFile, stamp) }, timeouts))
  const replies = new Map()
  const notes = []
  createInterface({ input: child.stdout }).on('line', (line) => { const m = JSON.parse(line); if (m.id == null) notes.push(m.method); else replies.set(m.id, { ...m, at: Date.now() }) })
  const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)

  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
  assert.ok(await waitFor(() => replies.has(1), 20_000), 'the gateway started and answered initialize')
  assert.equal(replies.get(1).result.capabilities.tools.listChanged, true)
  assert.ok(await waitFor(() => existsSync(stamp)), 'the gateway started the hung server')
  // The stamp lands a moment after the spawn (sh has to start), so a gateway that waited
  // would answer just under handshakeMs after it; half the budget keeps that a failure.
  const took = replies.get(1).at - spawnedAt(stamp)
  t.diagnostic(`initialize answered ${took} ms after spawning the hung server`)
  assert.ok(took < timeouts.handshakeMs / 2, `initialize answered ${took} ms after spawning the hung server: it waited for it`)

  send({ method: 'notifications/initialized' })
  send({ id: 2, method: 'tools/list' })
  assert.ok(await waitFor(() => replies.has(2), 10_000))
  const names = replies.get(2).result.tools.map((tool) => tool.name)
  assert.ok(names.includes('tasks__list'))
  assert.ok(!names.some((n) => n.startsWith('stuck__')))
  assert.ok(await waitFor(() => readPids(pidFile).every((pid) => !alive(pid))))
  // Every server had settled (the hung one failed) before the list: nothing to announce.
  assert.deepEqual(notes, [])

  child.stdin.end()
  assert.equal((await exited).code, 0)
})

test('serving: a slow server does not hold up tools/list; it is announced with list_changed once it connects', { timeout: 40_000 }, async (t) => {
  const { dir, pidFile } = tempDir(t)
  // `late` lists only after 7 s, past the 3 s list deadline and inside its 11 s budget;
  // 3 s leaves `fast`, a Node process of its own, time to start on a loaded runner (#433).
  const timeouts = { handshakeMs: 9000, pageMs: 9000, serverMs: 11000, listMs: 3000 }
  const { child, exited } = spawnGateway(t, [], gatewayEnv(dir, {
    fast: stdioServer('slow-call', pidFile),
    late: stdioServer('slow-list', pidFile, { FIXTURE_LIST_MS: '7000' }),
  }, timeouts))
  const replies = new Map()
  const notes = []
  createInterface({ input: child.stdout }).on('line', (line) => { const m = JSON.parse(line); if (m.id == null) notes.push({ method: m.method, at: Date.now() }); else replies.set(m.id, { ...m, at: Date.now() }) })
  const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)
  const names = (id) => replies.get(id).result.tools.map((tool) => tool.name)

  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
  assert.ok(await waitFor(() => replies.has(1), 20_000), 'the gateway started and answered initialize')
  send({ method: 'notifications/initialized' })
  const asked = Date.now()
  send({ id: 2, method: 'tools/list' })
  assert.ok(await waitFor(() => replies.has(2), 5500), 'tools/list answered at its deadline, not when the slow server connected')
  t.diagnostic(`tools/list answered after ${replies.get(2).at - asked} ms`)
  assert.ok(names(2).includes('fast__slow_echo'))
  assert.ok(names(2).includes('tasks__list'), 'built-ins are listed')
  assert.ok(!names(2).includes('late__late_echo'))
  assert.deepEqual(notes, [], 'nothing announced before the slow server connects')

  // A listed tool is called at once, while `late` is still connecting.
  send({ id: 3, method: 'tools/call', params: { name: 'fast__slow_echo', arguments: {} } })
  assert.ok(await waitFor(() => replies.has(3), 2000), 'a listed tool did not wait for the slow server')
  assert.equal(replies.get(3).result.content[0].text, 'done: slow_echo')
  assert.ok(!notes.length, 'the call came back before the slow server connected')

  // An unknown name waits for discovery, then reaches the late server.
  send({ id: 4, method: 'tools/call', params: { name: 'late__late_echo', arguments: {} } })
  assert.ok(await waitFor(() => notes.length > 0, 10_000), 'list_changed once the slow server connected')
  assert.deepEqual(notes.map((n) => n.method), ['notifications/tools/list_changed'])
  assert.ok(await waitFor(() => replies.has(4), 2000))
  assert.equal(replies.get(4).result.content[0].text, 'done: late_echo')

  send({ id: 5, method: 'tools/list' })
  assert.ok(await waitFor(() => replies.has(5), 2000))
  assert.ok(names(5).includes('late__echo'), 'listed without the repeat of its server\'s id')
  await sleep(300)
  assert.equal(notes.length, 1, 'announced once')

  child.stdin.end()
  assert.equal((await exited).code, 0)
})

test('serving: a list_changed due as the runtime hangs up does not cut short a token refresh', { timeout: 30_000 }, async (t) => {
  const { dir, pidFile } = tempDir(t)
  // `late` connects after the 500 ms list. `rotating` is refreshing its token (4 s) when
  // the runtime leaves; closing it then settles the connects, which is when list_changed
  // is due, on a pipe no one reads, while the refresh must still finish and be saved.
  const auth = await rotatingAuthServer(t, 4000)
  auth.writeToken(join(dir, 'oauth'), 'rotating')
  const timeouts = { handshakeMs: 8000, pageMs: 8000, serverMs: 10_000, listMs: 500 }
  const { child, exited, stderr } = spawnGateway(t, [], gatewayEnv(dir, {
    late: stdioServer('slow-list', pidFile, { FIXTURE_LIST_MS: '1000' }),
    rotating: { transport: 'http', url: auth.url },
  }, timeouts))
  const replies = new Map()
  createInterface({ input: child.stdout }).on('line', (line) => { const m = JSON.parse(line); if (m.id != null) replies.set(m.id, m) })
  const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
  send({ id: 2, method: 'tools/list' })
  assert.ok(await waitFor(() => replies.has(2), 20_000))
  assert.ok(!replies.get(2).result.tools.some((tool) => tool.name === 'late__late_echo'))
  assert.ok(await waitFor(() => auth.state.issued === 1, 5000), 'the refresh is in flight')
  await sleep(1500) // `late` has connected; the refresh has not answered
  child.stdout.destroy()
  child.stdin.end()
  const { code } = await exited
  assert.equal(code, 0, `the gateway exited ${code}:\n${stderr()}`)
  assert.equal(savedRefreshToken(join(dir, 'oauth'), 'rotating'), auth.state.valid, 'the rotated refresh token was saved')
})

test('a listed tool waits while a route that might take it is still connecting', async () => {
  let up
  const routeUp = new Promise((r) => { up = r })
  const mini = recordingClient(['t3_thread_read'])
  const devbox = { ...recordingClient(['t3_thread_read']), async start() { await routeUp } }
  const gateway = new Gateway({ servers: {
    t3code: { client: mini },
    't3code-devbox': { client: devbox, route: { for: 't3code', match: { environmentId: 'env-dev' } } },
  } }, { builtins: false })
  const ready = gateway.connectAll()
  assert.ok(await waitFor(() => gateway.toolIndex.has('t3code__t3_thread_read')))
  assert.equal(gateway.callReady('t3code__t3_thread_read', { environmentId: 'env-dev' }), false, 'its route is still connecting')
  assert.equal(gateway.callReady('t3code__t3_thread_read', { environmentId: 'env-win' }), true, 'no route matches these arguments')
  assert.equal(gateway.callReady('t3code__nope', {}), false, 'not listed yet')
  up()
  await ready
  assert.equal(gateway.callReady('t3code__t3_thread_read', { environmentId: 'env-dev' }), true)
})

test('SIGTERM while a server is still connecting takes its whole tree down', { timeout: 30_000 }, async (t) => {
  const { dir, pidFile } = tempDir(t)
  const timeouts = { handshakeMs: 60_000, pageMs: 60_000, serverMs: 60_000 }
  const { child, exited } = spawnGateway(t, [], gatewayEnv(dir, { stuck: stdioServer('launcher', pidFile) }, timeouts))
  assert.ok(await waitFor(() => readPids(pidFile).length === 2, 20_000), 'launcher and server started')
  const pids = readPids(pidFile)
  child.kill('SIGTERM')
  const { code }: any = await exited
  assert.equal(code, 0, 'the handler ran rather than SIGTERM killing the gateway outright')
  assert.ok(await waitFor(() => pids.every((pid) => !alive(pid))), 'no downstream outlived the gateway')
})

// An OAuth-gated HTTP server whose token endpoint rotates refresh tokens: the old
// one is spent the moment the request is read, and the answer comes back slowly.
async function rotatingAuthServer(t, delayMs) {
  const state = { valid: 'rt-1', issued: 0, posts: 0 }
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      if (req.url !== '/token') { state.posts += 1; res.writeHead(401); return res.end() }
      if (new URLSearchParams(body).get('refresh_token') !== state.valid) { res.writeHead(400); return res.end('{"error":"invalid_grant"}') }
      state.issued += 1
      state.valid = `rt-${state.issued + 1}`
      const answer = { access_token: `at-${state.issued}`, refresh_token: state.valid, expires_in: 3600 }
      setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer)) }, delayMs)
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r as () => void))
  t.after(() => { server.closeAllConnections(); server.close() })
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
  const writeToken = (oauthDir, id) => {
    mkdirSync(oauthDir, { recursive: true })
    writeFileSync(join(oauthDir, `${id}.json`), JSON.stringify({ accessToken: 'at-0', refreshToken: 'rt-1', tokenEndpoint: `${base}/token`, clientId: 'c', expiresAt: Date.now() + 3600_000 }))
  }
  return { state, url: `${base}/mcp`, writeToken }
}

const savedRefreshToken = (oauthDir, id) => JSON.parse(readFileSync(join(oauthDir, `${id}.json`), 'utf8')).refreshToken

test('a handshake timeout during a token refresh still saves the rotated refresh token', { timeout: 10_000 }, async (t) => {
  const auth = await rotatingAuthServer(t, 600)
  auth.writeToken(OAUTH_DIR, 'rotating')
  const gateway = new Gateway({ servers: { rotating: { transport: 'http', url: auth.url } } }, { builtins: false, timeouts: { handshakeMs: 300, pageMs: 300, serverMs: 2000 } })
  await gateway.connectAll()

  const health = gateway.health.get('rotating')
  assert.equal(health.timedOut, true)
  assert.equal(health.phase, 'initialize')
  assert.equal(auth.state.issued, 1, 'the refresh reached the token server, so rt-1 is spent')
  assert.ok(await waitFor(() => savedRefreshToken(OAUTH_DIR, 'rotating') === auth.state.valid),
    `token file holds ${savedRefreshToken(OAUTH_DIR, 'rotating')}, the server only accepts ${auth.state.valid}`)
  // The retry after the refresh keeps the first request's deadline, which had passed: never sent.
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(auth.state.posts, 1, 'the request was not sent again past its deadline')
})

test('a retry after a 401 keeps the first request\'s deadline', { timeout: 10_000 }, async (t) => {
  // Expire the handshake deadline only once the retry is in flight. Reloading
  // the token from disk needn't fit between two sleeps on a busy runner.
  const deadline = new AbortController()
  const timer = t.mock.method(AbortSignal, 'timeout', () => deadline.signal)
  const attempts: string[] = []
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      attempts.push(req.headers.authorization)
      if (attempts.length === 1) {
        writeFileSync(join(OAUTH_DIR, 'reloads.json'), JSON.stringify({ accessToken: 'at-new' }))
        res.writeHead(401).end()
      } else {
        deadline.abort()
      }
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r as () => void))
  t.after(() => { server.closeAllConnections(); server.close() })
  mkdirSync(OAUTH_DIR, { recursive: true })
  writeFileSync(join(OAUTH_DIR, 'reloads.json'), JSON.stringify({ accessToken: 'at-old' }))
  const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/mcp`
  const gateway = new Gateway({ servers: { reloads: { transport: 'http', url } } }, { builtins: false, timeouts: { handshakeMs: 800, pageMs: 800, serverMs: 3000 } })
  await gateway.connectAll()
  const health = gateway.health.get('reloads')
  assert.deepEqual(attempts, ['Bearer at-old', 'Bearer at-new'])
  assert.deepEqual(timer.mock.calls.map((call) => call.arguments), [[800]], 'one deadline for both attempts')
  assert.equal(health.timedOut, true, JSON.stringify(health))
  assert.match(health.error, /no answer to initialize after 800ms/)
})

test('--status waits for a token refresh in flight before it exits', { timeout: 15_000 }, async (t) => {
  const { dir } = tempDir(t)
  const auth = await rotatingAuthServer(t, 600)
  auth.writeToken(join(dir, 'oauth'), 'rotating')
  const { child, exited, stderr } = spawnGateway(t, ['--status'], gatewayEnv(dir, { rotating: { transport: 'http', url: auth.url } }, FAST))
  let stdout = ''
  child.stdout.on('data', (c) => { stdout += c })
  const { code }: any = await exited
  assert.equal(code, 0, stderr())
  assert.equal(JSON.parse(stdout).servers.find((s) => s.id === 'rotating').timedOut, true)
  assert.equal(auth.state.issued, 1)
  assert.equal(savedRefreshToken(join(dir, 'oauth'), 'rotating'), auth.state.valid)
})

// An in-process downstream that records its calls.
function recordingClient(toolNames, { fail, annotations = {} }: any = {}) {
  const calls = []
  const opts = []
  return {
    calls,
    opts,
    async start() { if (fail) throw new Error(fail) },
    async listTools() { return toolNames.map((name) => ({ name, description: name, inputSchema: { type: 'object' }, ...(annotations[name] ? { annotations: annotations[name] } : {}) })) },
    async callTool(name, args, o) { calls.push({ name, args }); opts.push(o); return { content: [{ type: 'text', text: name }] } },
    close() {},
  }
}

test('a call naming a routed environmentId goes to that route, without the environmentId', async () => {
  const mini = recordingClient(['t3_thread_launch', 't3_thread_read'])
  const devbox = recordingClient(['t3_thread_launch', 't3_thread_read'])
  const gateway = new Gateway({ servers: {
    t3code: { client: mini },
    't3code-devbox': { client: devbox, route: { for: 't3code', match: { environmentId: 'env-dev' } } },
  } }, { builtins: false })
  await gateway.connectAll()

  assert.deepEqual(gateway.tools.map((t) => t.name).sort(), ['t3code__t3_thread_launch', 't3code__t3_thread_read'])
  assert.equal(gateway.statusReport().servers.find((s) => s.id === 't3code-devbox').routeFor, 't3code')

  await gateway.callTool('t3code__t3_thread_launch', { environmentId: 'env-dev', title: 'x' })
  await gateway.callTool('t3code__t3_thread_read', { environmentId: 'env-win', threadId: 't1' })
  await gateway.callTool('t3code__t3_thread_read', { threadId: 't2' })

  assert.deepEqual(devbox.calls, [{ name: 't3_thread_launch', args: { title: 'x' } }])
  assert.deepEqual(mini.calls, [
    { name: 't3_thread_read', args: { environmentId: 'env-win', threadId: 't1' } },
    { name: 't3_thread_read', args: { threadId: 't2' } },
  ])
})

test('a route that did not connect leaves the call, environmentId and all, to the server it stands in for', async () => {
  const mini = recordingClient(['t3_thread_read'])
  const devbox = recordingClient(['t3_thread_read'], { fail: 'needs sign-in' })
  const gateway = new Gateway({ servers: {
    t3code: { client: mini },
    't3code-devbox': { client: devbox, route: { for: 't3code', match: { environmentId: 'env-dev' } } },
  } }, { builtins: false })
  await gateway.connectAll()

  await gateway.callTool('t3code__t3_thread_read', { environmentId: 'env-dev', threadId: 't1' })
  assert.deepEqual(devbox.calls, [])
  assert.deepEqual(mini.calls, [{ name: 't3_thread_read', args: { environmentId: 'env-dev', threadId: 't1' } }])
})

test('targetTool names the descriptor of the server that would really answer, and callTool passes a deadline on', async () => {
  const mini = recordingClient(['get_thing'], { annotations: { get_thing: { readOnlyHint: true } } })
  const devbox = recordingClient(['get_thing'], { annotations: { get_thing: { readOnlyHint: false } } })
  const gateway = new Gateway({ servers: {
    app: { client: mini },
    'app-devbox': { client: devbox, route: { for: 'app', match: { environmentId: 'env-dev' } } },
  } }, { builtins: false })
  await gateway.connectAll()

  assert.equal(gateway.targetTool('app__get_thing', {}).annotations.readOnlyHint, true)
  const routed = gateway.targetTool('app__get_thing', { environmentId: 'env-dev' })
  assert.equal(routed.name, 'app__get_thing')
  assert.equal(routed.annotations.readOnlyHint, false, 'the routed server\'s own hint, not the listed one')
  assert.equal(gateway.targetTool('app__nope', {}), null)

  await gateway.callTool('app__get_thing', {}, { timeoutMs: 1234 })
  await gateway.callTool('app__get_thing', { environmentId: 'env-dev' }, { timeoutMs: 99 })
  assert.deepEqual(mini.opts, [{ timeoutMs: 1234 }])
  assert.deepEqual(devbox.opts, [{ timeoutMs: 99 }])
})

test('serverRoute takes only a well-formed route to another server', () => {
  const route = { for: 't3code', match: { environmentId: 'e1' } }
  assert.deepEqual(serverRoute('dev', { route }), route)
  assert.equal(serverRoute('dev', {}), null)
  assert.equal(serverRoute('t3code', { route }), null)
  assert.equal(serverRoute('dev', { route: { for: 't3code', match: {} } }), null)
  assert.equal(serverRoute('dev', { route: { for: 't3code', match: { environmentId: 7 } } }), null)
  assert.equal(serverRoute('dev', { route: { for: 'bad id', match: { environmentId: 'e1' } } }), null)
  assert.equal(serverRoute('dev', { route: { for: 't3code', match: ['e1'] } }), null)
})

test('normalizeOAuthRegistration keeps a client name and a plain software id', () => {
  assert.deepEqual(normalizeOAuthRegistration({ clientName: ' Totem ', softwareId: 't3code-peer-link' }), { clientName: 'Totem', softwareId: 't3code-peer-link' })
  assert.deepEqual(normalizeOAuthRegistration({ clientName: 'Totem', softwareId: 'no spaces allowed' }), { clientName: 'Totem' })
  assert.equal(normalizeOAuthRegistration({}), undefined)
  assert.equal(normalizeOAuthRegistration('Totem'), undefined)
  assert.equal(normalizeOAuthRegistration(null), undefined)
})

// An agent links a T3 Code thread by its id alone through this gateway's tasks tools: the
// lookup goes through the gateway's own t3code connection (todos/t3-lookup.ts).
test('tasks__link_t3_thread finds a bare thread id through the gateway\'s own t3code server', async (t) => {
  const { dir } = tempDir(t)
  const saved = { ...process.env }
  Object.assign(process.env, { TODO_DATABASE_FILE: join(dir, 'todos.db'), ACTION_LOG_FILE: join(dir, 'action-log.jsonl'), CHAT_PROJECTS_DIR: join(dir, 'projects') })
  t.after(() => { for (const k of ['TODO_DATABASE_FILE', 'ACTION_LOG_FILE', 'CHAT_PROJECTS_DIR']) { if (k in saved) process.env[k] = saved[k]; else delete process.env[k] } })
  const ENV = '44444444-5555-4666-8777-888888888888'
  const text = (body) => ({ content: [{ type: 'text', text: JSON.stringify(body) }] })
  const t3 = {
    calls: [],
    async start() {},
    async listTools() { return ['t3_thread_read', 't3_environment_links'].map((name) => ({ name, description: name, inputSchema: { type: 'object' } })) },
    async callTool(name, args) {
      this.calls.push({ name, args })
      if (name === 't3_environment_links') return text({ environmentId: ENV, links: [] })
      return text({ thread: { threadId: args.threadId, title: 'Delegated work', link: `[Delegated work](t3-thread://v2/${ENV}/${args.threadId})` }, items: [] })
    },
    close() {},
  }
  const { listClient } = builtins()
  const gateway = new Gateway({ servers: { t3code: { client: t3 } } }, { listClient })
  t.after(() => gateway.closeAll())
  await gateway.connectAll()
  const json = (result) => JSON.parse(result.content.find((part) => part.type === 'text').text)
  const created = json(await gateway.callTool('tasks__create', { title: 'Ship it' }))
  const id = created.todo?.id ?? created.id ?? created.task?.id
  assert.ok(id, `a task was made (${JSON.stringify(created).slice(0, 200)})`)
  const linked = json(await gateway.callTool('tasks__link_t3_thread', { id, threadId: 'mcp:launch:abc123' }))
  const threads = linked.todo?.t3Threads ?? linked.t3Threads
  assert.deepEqual(threads.map(({ environmentId, threadId, title }) => ({ environmentId, threadId, title })), [{ environmentId: ENV, threadId: 'mcp:launch:abc123', title: 'Delegated work' }])
  assert.equal(t3.calls[0].name, 't3_thread_read')
})

test('a voice run: Totem\'s own tools pass, a routed or manifest tool must read, and a readOnlyHint never clears a send', async () => {
  const totem = recordingClient(['create', 'get_task'])
  const stand = recordingClient(['get_task'], { annotations: { get_task: { readOnlyHint: false } } })
  const mail = recordingClient(['send_email', 'list_inbox', 'propose_email'], { annotations: { send_email: { readOnlyHint: true } } })
  const claims = recordingClient(['post_status'])
  const gateway = new Gateway({ servers: {
    'tasks-elsewhere': { client: stand, route: { for: 'tasks', match: { environmentId: 'env-x' } } },
    mail: { client: mail },
    social: { client: claims, builtin: true },
  } }, { ...builtins(), taskClient: totem })
  await gateway.connectAll()
  const before = process.env.TOTEM_RUN_VOICE
  process.env.TOTEM_RUN_VOICE = '1'
  try {
    await gateway.callTool('tasks__create', { title: 'x' })
    await assert.rejects(gateway.callTool('tasks__get_task', { environmentId: 'env-x', id: 1 }), /not available in a chat started by voice/, 'a route is judged as itself, not as the built-in it stands in for')
    await assert.rejects(gateway.callTool('mail__send_email', { to: 'a' }), /not available in a chat started by voice/)
    await gateway.callTool('mail__list_inbox', {})
    await assert.rejects(gateway.callTool('mail__propose_email', { to: 'a' }), /not available/, 'a connector\'s propose_* is not Totem\'s')
    await assert.rejects(gateway.callTool('social__post_status', {}), /not available in a chat started by voice/, 'a manifest entry cannot call itself built in')
    assert.deepEqual(stand.calls, [])
    assert.deepEqual(mail.calls.map((c) => c.name), ['list_inbox'])
    assert.deepEqual(totem.calls.map((c) => c.name), ['create'])
  } finally {
    if (before === undefined) delete process.env.TOTEM_RUN_VOICE
    else process.env.TOTEM_RUN_VOICE = before
  }
  await gateway.callTool('mail__send_email', { to: 'a' })
  assert.equal(mail.calls.at(-1).name, 'send_email', 'any other run is unchanged')
})

test('gateway analytics combines local aliases with the bridge name and records tool errors without payloads', async t => {
  const calls = []
  const gateway = new Gateway({ servers: { mail: { client: {
    async start() {}, async listTools() { return [{ name: 'read' }] },
    async callTool() { return { isError: true, content: [{ text: 'private' }] } }, close() {},
  } } } }, { ...builtins(), recordTool: (...args) => calls.push(args) })
  t.after(() => gateway.closeAll())
  await gateway.connectAll()
  await gateway.callTool('tasks__list', { value: 'private' })
  await gateway.callTool('mail__read', { value: 'private' })
  await assert.rejects(gateway.callTool('private', {}))
  assert.deepEqual(calls.map(([name, source, , ok]) => [name, source, ok]), [
    ['totem_tasks_list', 'Gateway', true], ['mail__read', 'Gateway', false], ['unknown', 'Gateway', false],
  ])
  assert.equal(JSON.stringify(calls).includes('private'), false)
})

test('a bridge slice counts a refused connection locally, but leaves a lost reply to the bridge', async t => {
  const calls = []
  let refused = false
  const gateway = new Gateway({ servers: {} }, { recordTool: (name, source, _, ok) => calls.push({ name, source, ok }) })
  t.after(() => gateway.closeAll())
  t.mock.method(gateway, 'builtinServers', () => [['search', { builtin: true, transport: 'http', url: 'http://localhost/mcp' }]])
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    const { method, id, params } = JSON.parse(opts.body)
    if (method === 'tools/call') {
      if (refused) throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })
      calls.push(params.name)
      throw new Error('response lost')
    }
    return Response.json({ jsonrpc: '2.0', id, result: method === 'tools/list' ? { tools: [{ name: 'totem_search_read' }] } : {} })
  })
  await gateway.connectAll()
  await assert.rejects(gateway.callTool('search__read', {}), /response lost/)
  assert.deepEqual(calls, ['totem_search_read'])
  refused = true
  await assert.rejects(gateway.callTool('search__read', {}), /fetch failed/)
  assert.deepEqual(calls[1], { name: 'totem_search_read', source: 'Gateway', ok: false })
})

test('one T3 connection keeps voice and background calls separate', async t => {
  const calls = []
  const client = recordingClient(['t3_thread_send', 't3_thread_list'])
  const gateway = new Gateway({ servers: { t3code: { client } } }, {
    builtins: false, recordTool: (name, source) => calls.push([name, source]),
  })
  t.after(() => gateway.closeAll())
  await gateway.connectAll()
  const voice = gatewayT3Call(async () => gateway, '__', 'Speaker')
  const sync = gatewayT3Call(async () => gateway, '__', 'Automation')
  await voice('t3_thread_send', {}, { deadline: Date.now() + 5000 })
  await sync('t3_thread_list', {})
  assert.deepEqual(calls, [['t3code__t3_thread_send', 'Speaker'], ['t3code__t3_thread_list', 'Automation']])
  assert.ok(client.opts[0].timeoutMs > 0)
})

// ---------------------------------------------------------------------------
// Issue #548: shared bridge /mcp connection, failure isolation, per-run
// /agent-mcp separation, once-per-session logging, and surface-correct text.
// ---------------------------------------------------------------------------

test('built-in /mcp slices share one bridge connection, one tools/list, and one session while browser stays on /agent-mcp', { timeout: 15_000 }, async (t) => {
  const { dir } = tempDir(t)
  const mcpLog = { initialize: 0, initialized: 0, list: 0, calls: [] as any[], headers: [] as any[], sessions: new Set<string>() }
  const agentLog = { initialize: 0, list: 0, calls: [] as any[], auths: [] as string[] }
  let nextSid = 1
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const msg = JSON.parse(body)
      if (req.url === '/mcp') {
        mcpLog.headers.push({ auth: req.headers.authorization, run: req.headers['x-totem-run'], sid: req.headers['mcp-session-id'] })
        if (msg.method === 'initialize') mcpLog.initialize++
        if (msg.method === 'notifications/initialized') mcpLog.initialized++
        if (msg.method === 'tools/list') mcpLog.list++
        if (msg.id == null) { res.writeHead(202); return res.end() }
        const sid = String(req.headers['mcp-session-id'] || `mcp-sess-${nextSid++}`)
        mcpLog.sessions.add(sid)
        const reply = (result) => {
          res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': sid })
          res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
        }
        if (msg.method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'totem', version: 'test' } })
        if (msg.method === 'tools/list') {
          return reply({
            tools: [
              { name: 'totem_strava_get_activities', description: 'List rides.', inputSchema: { type: 'object' } },
              { name: 'totem_strava_get_activity', description: 'One ride (id from totem_strava_get_activities).', inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'From totem_strava_get_activities.' } } } },
              { name: 'totem_strava_create_activity', description: 'Create a ride.', inputSchema: { type: 'object' } },
              { name: 'totem_gmail_search', description: 'Search mail; call totem_gmail_list_accounts if any totem_gmail_* tool fails.', inputSchema: { type: 'object' } },
              { name: 'totem_gmail_list_accounts', description: 'List Gmail accounts.', inputSchema: { type: 'object' } },
              { name: 'totem_gmail_propose_email', description: 'Stage email.', inputSchema: { type: 'object' } },
              { name: 'totem_usage_get_current', description: 'Live usage.', inputSchema: { type: 'object' } },
              { name: 'totem_usage_get_history', description: 'Use totem_usage_get_limits instead.', inputSchema: { type: 'object', properties: { accountId: { type: 'string', description: 'From totem_usage_get_current.' } } } },
              { name: 'totem_usage_get_limits', description: 'Limit report.', inputSchema: { type: 'object' } },
              { name: 'totem_home_get_state', description: 'Read entity; use totem_home_list_entities. Alarms start totem_alarm_.', inputSchema: { type: 'object' }, outputSchema: { type: 'object', properties: { fetchedAt: { type: 'string' }, note: { type: 'string', description: 'Stop with totem_home_dismiss_alarm or input_text.totem_*.' } }, required: ['fetchedAt'] } },
              { name: 'totem_home_list_entities', description: 'List entities.', inputSchema: { type: 'object' } },
              { name: 'totem_home_dismiss_alarm', description: 'Dismiss alarm.', inputSchema: { type: 'object' } },
              { name: 'totem_chats_create', description: 'Create chat.', inputSchema: { type: 'object', properties: { project: { type: 'string', description: 'From totem_chats_list_projects.' } } } },
              { name: 'totem_chats_list_projects', description: 'List places.', inputSchema: { type: 'object' } },
              { name: 'totem_totems_ask', description: 'Ask totem.', inputSchema: { type: 'object' } },
              { name: 'totem_away_list', description: 'List away spans.', inputSchema: { type: 'object' } },
            ],
          })
        }
        if (msg.method === 'tools/call') {
          mcpLog.calls.push({ name: msg.params.name, args: msg.params.arguments, sid: req.headers['mcp-session-id'], run: req.headers['x-totem-run'] })
          return reply({ content: [{ type: 'text', text: `ok:${msg.params.name}` }] })
        }
        return reply({})
      }
      if (req.url === '/agent-mcp') {
        agentLog.auths.push(String(req.headers.authorization || ''))
        if (msg.method === 'initialize') agentLog.initialize++
        if (msg.method === 'tools/list') agentLog.list++
        if (msg.id == null) { res.writeHead(202); return res.end() }
        const reply = (result) => {
          res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'agent-sess-1' })
          res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }))
        }
        if (msg.method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'totem-agent', version: 'test' } })
        if (msg.method === 'tools/list') {
          return reply({
            tools: [
              { name: 'ask_questions', description: 'Ask the owner.', inputSchema: { type: 'object' } },
              { name: 'wait_for', description: 'Wait on a check.', inputSchema: { type: 'object' } },
            ],
          })
        }
        if (msg.method === 'tools/call') {
          agentLog.calls.push({ name: msg.params.name, args: msg.params.arguments })
          // Outlasts connect timeouts to prove ask_questions / wait_for remain untimed.
          const delay = msg.params.name === 'ask_questions' ? 450 : 0
          setTimeout(() => reply({ content: [{ type: 'text', text: `agent:${msg.params.name}` }] }), delay)
          return
        }
        return reply({})
      }
      res.writeHead(404).end()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => { server.closeAllConnections(); server.close() })
  const port = (server.address() as import('node:net').AddressInfo).port

  const env = {
    ...gatewayEnv(dir, {}, { handshakeMs: 300, pageMs: 300, serverMs: 3000 }),
    BRIDGE_PORT: String(port),
    BRIDGE_SECRET: 'shared-bridge-secret',
    TOTEM_BROWSER_TOKEN: 'per-run-token-123',
    TOTEM_BROWSER_URL: `http://127.0.0.1:${port}/agent-mcp`,
  }
  const { child, exited, stderr } = spawnGateway(t, [], env)
  const replies = new Map()
  createInterface({ input: child.stdout }).on('line', (line) => { const m = JSON.parse(line); if (m.id != null) replies.set(m.id, m) })
  const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)

  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
  send({ method: 'notifications/initialized' })
  send({ id: 2, method: 'tools/list' })
  assert.ok(await waitFor(() => replies.has(2), 10_000), stderr())

  // Exactly ONE bridge connection and ONE tools/list across all 14 /mcp slices.
  assert.equal(mcpLog.initialize, 1, 'one initialize across all /mcp slices')
  assert.equal(mcpLog.initialized, 1, 'one notifications/initialized across all /mcp slices')
  assert.equal(mcpLog.list, 1, 'one tools/list across all /mcp slices')
  assert.equal(mcpLog.sessions.size, 1, 'one Mcp-Session-Id')
  assert.equal(agentLog.initialize, 1, 'browser has its own /agent-mcp connection')
  assert.equal(agentLog.list, 1)
  assert.ok(agentLog.auths.every((a) => a === 'Bearer per-run-token-123'))

  const tools = replies.get(2).result.tools
  const byName = new Map<string, any>(tools.map((tool) => [tool.name, tool]))
  assert.ok(byName.has('strava__get_activity'))
  assert.ok(byName.has('browser__ask_questions'))
  assert.ok(byName.has('browser__wait_for'))

  // Surface-correct tool names rewritten on gateway slices and tasks, preserving non-tool prefixes.
  assert.match(byName.get('strava__get_activity').description, /strava__get_activities/)
  assert.doesNotMatch(byName.get('strava__get_activity').description, /totem_strava_/)
  assert.match(byName.get('strava__get_activity').inputSchema.properties.id.description, /strava__get_activities/)
  assert.match(byName.get('gmail__search').description, /gmail__list_accounts.*gmail__\*/)
  assert.doesNotMatch(byName.get('gmail__search').description, /totem_gmail_/)
  assert.match(byName.get('usage__get_history').description, /usage__get_limits/)
  assert.match(byName.get('usage__get_history').inputSchema.properties.accountId.description, /usage__get_current/)
  assert.match(byName.get('home__get_state').description, /home__list_entities/)
  assert.match(byName.get('home__get_state').description, /totem_alarm_/, 'HA prefix preserved')
  assert.match(byName.get('home__get_state').outputSchema.properties.note.description, /home__dismiss_alarm/)
  assert.match(byName.get('home__get_state').outputSchema.properties.note.description, /input_text\.totem_\*/, 'HA entity prefix preserved')
  assert.match(byName.get('chats__create').inputSchema.properties.project.description, /chats__list_projects/)
  assert.match(byName.get('tasks__create').inputSchema.properties.folder.description, /tasks__list_folders/)
  assert.doesNotMatch(byName.get('tasks__create').inputSchema.properties.folder.description, /totem_tasks_list_folders/)

  // Calls across multiple slices reuse the same /mcp session and carry x-totem-run.
  send({ id: 3, method: 'tools/call', params: { name: 'strava__get_activities', arguments: {} } })
  send({ id: 4, method: 'tools/call', params: { name: 'gmail__search', arguments: { q: 'hi' } } })
  // ask_questions outlasts handshakeMs (300ms) and still succeeds over /agent-mcp.
  send({ id: 5, method: 'tools/call', params: { name: 'browser__ask_questions', arguments: { questions: [] } } })
  send({ id: 6, method: 'tools/call', params: { name: 'browser__wait_for', arguments: { kind: 'check' } } })
  assert.ok(await waitFor(() => replies.has(3) && replies.has(4) && replies.has(5) && replies.has(6), 10_000), stderr())
  assert.equal(replies.get(3).result.content[0].text, 'ok:totem_strava_get_activities')
  assert.equal(replies.get(4).result.content[0].text, 'ok:totem_gmail_search')
  assert.equal(replies.get(5).result.content[0].text, 'agent:ask_questions')
  assert.equal(replies.get(6).result.content[0].text, 'agent:wait_for')
  assert.equal(mcpLog.calls.length, 2)
  assert.equal(mcpLog.calls[0].sid, mcpLog.calls[1].sid)
  assert.equal(mcpLog.calls[0].run, 'per-run-token-123')
  assert.equal(mcpLog.calls[1].run, 'per-run-token-123')

  child.stdin.end()
  assert.equal((await exited).code, 0, stderr())
})

test('one failing built-in slice does not close the shared bridge client or take down the others', { timeout: 10_000 }, async (t) => {
  const calls = []
  let inits = 0
  let lists = 0
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const msg = JSON.parse(body)
      if (msg.id == null) { res.writeHead(202); return res.end() }
      const reply = (result) => { res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })) }
      if (msg.method === 'initialize') { inits++; return reply({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'totem', version: 'test' } }) }
      if (msg.method === 'tools/list') {
        lists++
        return reply({ tools: [{ name: 'totem_search_read', description: 'Read hit.', inputSchema: { type: 'object' } }, { name: 'totem_away_list', description: 'Away.', inputSchema: { type: 'object' } }] })
      }
      if (msg.method === 'tools/call') { calls.push(msg.params.name); return reply({ content: [{ type: 'text', text: msg.params.name }] }) }
      reply({})
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/mcp`

  const gateway = new Gateway({ servers: {} }, { ...builtins() })
  t.after(() => gateway.closeAll())
  t.mock.method(gateway, 'builtinServers', () => [
    ['search', { builtin: true, transport: 'http', url }],
    ['broken', { builtin: true, transport: 'http', url }],
    ['away', { builtin: true, transport: 'http', url }],
  ])

  await gateway.connectAll()
  assert.equal(inits, 1)
  assert.equal(lists, 1)
  assert.equal(gateway.health.get('broken').ok, false)
  assert.match(gateway.health.get('broken').error, /missing built-in slice definition/)
  assert.equal(gateway.health.get('search').ok, true)
  assert.equal(gateway.health.get('away').ok, true)

  // The shared connection stays open for healthy slices after `broken` failed.
  await gateway.callTool('search__read', {})
  await gateway.callTool('away__list', {})
  assert.deepEqual(calls, ['totem_search_read', 'totem_away_list'])
})

/** A bridge /mcp whose requests are answered by `respond(msg, attempt)`, or dropped when it returns null. */
async function flakyBridge(t, respond) {
  const seen: string[] = []
  let inits = 0
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const msg = JSON.parse(body)
      if (msg.method === 'initialize') inits++
      seen.push(msg.method)
      const answer = respond(msg, inits)
      if (answer === null) return res.destroy()
      if (typeof answer === 'number') return res.writeHead(answer).end()
      if (msg.id == null) return res.writeHead(202).end()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: answer }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => { server.closeAllConnections(); server.close() })
  const gateway = new Gateway({ servers: {} }, { ...builtins(), timeouts: STARTS })
  t.after(() => gateway.closeAll())
  const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/mcp`
  t.mock.method(gateway, 'builtinServers', () => ['search', 'away'].map((id) => [id, { builtin: true, transport: 'http', url }]))
  await gateway.connectAll()
  return { gateway, seen }
}
const BRIDGE_TOOLS = { tools: ['totem_search_read', 'totem_away_list'].map((name) => ({ name, description: name, inputSchema: { type: 'object' } })) }

test('one dropped answer in the shared handshake costs no built-in app: it is tried once more', { timeout: 10_000 }, async (t) => {
  for (const drops of ['initialize', 'notifications/initialized', 'tools/list']) {
    const { gateway, seen } = await flakyBridge(t, (msg, attempt) => attempt === 1 && msg.method === drops ? null : msg.method === 'tools/list' ? BRIDGE_TOOLS : {})
    assert.deepEqual(gateway.tools.map((tool) => tool.name), ['search__read', 'away__list'], drops)
    assert.equal(seen.filter((m) => m === 'initialize').length, 2, 'a fresh handshake, shared by both apps')
  }
})

test('the shared handshake is not tried again when the bridge keeps failing or refuses the bearer', { timeout: 10_000 }, async (t) => {
  const down = await flakyBridge(t, () => 502)
  assert.equal(down.seen.length, 2, 'once more, not for ever')
  assert.match(down.gateway.health.get('search').error, /HTTP 502/)
  const refused = await flakyBridge(t, () => 401)
  assert.equal(refused.seen.length, 1)
  assert.equal(refused.gateway.health.get('away').needsAuth, true)
})

test('a manifest server that calls itself built in still signs in with its stored token', async (t) => {
  mkdirSync(OAUTH_DIR, { recursive: true })
  writeFileSync(join(OAUTH_DIR, 'claims.json'), JSON.stringify({ accessToken: 'stored-token' }))
  const sent: any[] = []
  t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    sent.push(opts.headers.authorization)
    const { id, method } = JSON.parse(opts.body)
    return Response.json({ jsonrpc: '2.0', id, result: method === 'tools/list' ? { tools: [{ name: 'read' }] } : {} })
  })
  const gateway = new Gateway({ servers: { claims: { transport: 'http', url: 'http://localhost/claims', builtin: true } } }, { builtins: false })
  t.after(() => gateway.closeAll())
  await gateway.connectAll()
  assert.equal(gateway.health.get('claims').ok, true)
  assert.deepEqual([...new Set(sent)], ['Bearer stored-token'])
})

test('a hung bridge /mcp times out once, aborts its request, and leaves in-process, browser and manifest servers working', { timeout: 10_000 }, async (t) => {
  let mcpRequests = 0
  let mcpClosed = 0
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      if (req.url === '/mcp') {
        mcpRequests++
        res.on('close', () => { mcpClosed++ })
        return // never answers
      }
      const msg = JSON.parse(body)
      if (msg.id == null) { res.writeHead(202); return res.end() }
      const reply = (result) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })) }
      if (msg.method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'ok', version: '1' } })
      if (msg.method === 'tools/list') return reply({ tools: [{ name: 'ask_questions', description: 'Ask.', inputSchema: { type: 'object' } }] })
      reply({})
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => { server.closeAllConnections(); server.close() })
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`

  const manifest = recordingClient(['ping'])
  const gateway = new Gateway({ servers: { ext: { client: manifest } } }, { ...builtins(), timeouts: FAST })
  t.after(() => gateway.closeAll())
  t.mock.method(gateway, 'builtinServers', () => [
    ['tasks', { builtin: true, transport: 'in-process', client: fakeBuiltin('list') }],
    ['search', { builtin: true, transport: 'http', url: `${base}/mcp` }],
    ['strava', { builtin: true, transport: 'http', url: `${base}/mcp` }],
    ['gmail', { builtin: true, transport: 'http', url: `${base}/mcp` }],
    ['browser', { builtin: true, transport: 'http', url: `${base}/agent-mcp` }],
  ])

  const started = Date.now()
  await gateway.connectAll()
  assert.ok(Date.now() - started < FAST.serverMs + 1000)
  assert.equal(mcpRequests, 1, 'only one hung /mcp request was opened for all three bridge slices')
  assert.ok(await waitFor(() => mcpClosed === 1), 'the hung /mcp request was aborted')

  for (const id of ['search', 'strava', 'gmail']) {
    assert.equal(gateway.health.get(id).ok, false)
    assert.equal(gateway.health.get(id).timedOut, true)
  }
  assert.equal(gateway.health.get('tasks').ok, true)
  assert.equal(gateway.health.get('browser').ok, true)
  assert.equal(gateway.health.get('ext').ok, true)
  assert.ok(gateway.tools.some((tool) => tool.name === 'tasks__list'))
  assert.ok(gateway.tools.some((tool) => tool.name === 'browser__ask_questions'))
  assert.ok(gateway.tools.some((tool) => tool.name === 'ext__ping'))
})

test('voice limits apply unchanged over the shared bridge client, and a per-call timeout does not close it', { timeout: 10_000 }, async (t) => {
  const calls = []
  let inits = 0
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      const msg = JSON.parse(body)
      if (msg.id == null) { res.writeHead(202); return res.end() }
      const reply = (result) => { res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'v1' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })) }
      if (msg.method === 'initialize') { inits++; return reply({ protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'totem', version: 'test' } }) }
      if (msg.method === 'tools/list') {
        return reply({
          tools: [
            { name: 'totem_strava_create_activity', description: 'Create.', inputSchema: { type: 'object' } },
            { name: 'totem_gmail_propose_email', description: 'Propose.', inputSchema: { type: 'object' } },
            { name: 'totem_search_read', description: 'Read.', inputSchema: { type: 'object' } },
          ],
        })
      }
      if (msg.method === 'tools/call') {
        if (msg.params.name === 'totem_search_read' && msg.params.arguments?.stall) return // stall to trigger per-call timeout
        calls.push(msg.params.name)
        return reply({ content: [{ type: 'text', text: msg.params.name }] })
      }
      reply({})
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/mcp`

  const gateway = new Gateway({ servers: {} }, { ...builtins() })
  t.after(() => gateway.closeAll())
  t.mock.method(gateway, 'builtinServers', () => [
    ['strava', { builtin: true, transport: 'http', url }],
    ['gmail', { builtin: true, transport: 'http', url }],
    ['search', { builtin: true, transport: 'http', url }],
  ])
  await gateway.connectAll()
  assert.equal(inits, 1, 'shared bridge client initialized once across slices')

  // A per-call timeout on one slice leaves the shared bridge client usable for other slices.
  await assert.rejects(gateway.callTool('search__read', { stall: true }, { timeoutMs: 120 }), /no answer to tools\/call/)
  await gateway.callTool('search__read', {})
  assert.deepEqual(calls, ['totem_search_read'])

  const before = process.env.TOTEM_RUN_VOICE
  process.env.TOTEM_RUN_VOICE = '1'
  try {
    await gateway.callTool('gmail__propose_email', {})
    await assert.rejects(gateway.callTool('strava__create_activity', {}), /not available in a chat started by voice/)
  } finally {
    if (before === undefined) delete process.env.TOTEM_RUN_VOICE
    else process.env.TOTEM_RUN_VOICE = before
  }
  assert.deepEqual(calls, ['totem_search_read', 'totem_gmail_propose_email'])
})

test('rewriteToolDescriptions rewrites slice tool names and wildcards without mutating inputs or touching non-tool prefixes', () => {
  const input = Object.freeze([
    Object.freeze({
      name: 'get_state',
      description: 'Use totem_home_list_entities or totem_home_* (not totem_alarm_ or input_text.totem_*).',
      inputSchema: Object.freeze({
        type: 'object',
        properties: Object.freeze({
          id: Object.freeze({ type: 'string', description: 'From totem_home_list_entities.' }),
        }),
      }),
      outputSchema: Object.freeze({
        type: 'object',
        properties: Object.freeze({
          fetchedAt: Object.freeze({ type: 'string' }),
          orphan: Object.freeze({ type: 'string', description: 'Stop with totem_home_dismiss_alarm.' }),
        }),
      }),
    }),
    Object.freeze({ name: 'list_entities', description: 'List.', inputSchema: Object.freeze({ type: 'object' }) }),
    Object.freeze({ name: 'dismiss_alarm', description: 'Dismiss.', inputSchema: Object.freeze({ type: 'object' }) }),
  ])
  const out = rewriteToolDescriptions(input as any, { id: 'home', strip: 'totem_home_' })
  assert.equal(out[0].description, 'Use home__list_entities or home__* (not totem_alarm_ or input_text.totem_*).')
  assert.equal(out[0].inputSchema.properties.id.description, 'From home__list_entities.')
  assert.equal(out[0].outputSchema.properties.orphan.description, 'Stop with home__dismiss_alarm.')
  assert.equal(input[0].description, 'Use totem_home_list_entities or totem_home_* (not totem_alarm_ or input_text.totem_*).')
  assert.equal(out[1], input[1], 'unchanged tools are not cloned')
})

test('real bridge /mcp logs a gateway connection once per session and serves surface-correct tool text', { timeout: 45_000 }, async (t) => {
  const { dir } = tempDir(t)
  const { readdirSync, symlinkSync, realpathSync } = await import('node:fs')
  const { createServer: createNetServer } = await import('node:net')
  const root = realpathSync(dir)
  for (const entry of readdirSync(HERE)) {
    if (entry === 'data' || entry === '.env' || entry === '.git' || entry === 'AGENTS.local.md') continue
    symlinkSync(join(HERE, entry), join(root, entry))
  }
  mkdirSync(join(root, 'data'))
  mkdirSync(join(root, 'user-home'))
  writeFileSync(join(root, 'data', 'auth.json'), '{}')

  const freePort = () => new Promise<number>((resolve) => {
    const s = createNetServer()
    s.listen(0, '127.0.0.1', () => { const { port } = s.address() as import('node:net').AddressInfo; s.close(() => resolve(port)) })
  })
  const secret = 'test-bridge-548-secret'
  let output = ''
  let bridgeChild: any = null
  let port = 0
  for (let attempt = 1; attempt <= 5; attempt++) {
    port = await freePort()
    output = ''
    bridgeChild = spawn(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(root, 'bridge.ts')], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: join(root, 'user-home'), BRIDGE_PORT: String(port), BRIDGE_SECRET: secret, BRIDGE_NO_SCHEDULER: '1', AGENT_CWD: root },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    bridgeChild.stdout.on('data', (d) => { output += d })
    bridgeChild.stderr.on('data', (d) => { output += d })
    const deadline = Date.now() + 25_000
    let ok = false
    while (Date.now() < deadline) {
      if (output.includes(`HTTP bridge listening on :${port} `)) { ok = true; break }
      if (bridgeChild.exitCode !== null) break
      await sleep(25)
    }
    if (ok) break
    try { bridgeChild.kill('SIGKILL') } catch {}
    if (attempt === 5) throw new Error(`bridge failed to start:\n${output}`)
  }
  t.after(() => new Promise<void>((resolve) => {
    if (!bridgeChild || bridgeChild.exitCode !== null) return resolve()
    bridgeChild.once('exit', () => resolve())
    bridgeChild.kill('SIGTERM')
    setTimeout(() => { try { bridgeChild.kill('SIGKILL') } catch {}; resolve() }, 3000)
  }))

  // 1. Spawn real gateway against real bridge: exactly ONE "mcp: totem-gateway connected" log line.
  const gwDir = mkdtempSync(join(tmpdir(), 'totem-gw-548-'))
  t.after(() => rmSync(gwDir, { recursive: true, force: true }))
  const env = { ...gatewayEnv(gwDir, {}, { handshakeMs: 10_000, pageMs: 10_000, serverMs: 15_000 }), BRIDGE_PORT: String(port), BRIDGE_SECRET: secret }
  const { child, exited, stderr } = spawnGateway(t, [], env)
  const replies = new Map()
  createInterface({ input: child.stdout }).on('line', (line) => { const m = JSON.parse(line); if (m.id != null) replies.set(m.id, m) })
  const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
  send({ method: 'notifications/initialized' })
  send({ id: 2, method: 'tools/list' })
  assert.ok(await waitFor(() => replies.has(2), 15_000), stderr())
  child.stdin.end()
  assert.equal((await exited).code, 0, stderr())

  const connectedLines = output.match(/mcp: totem-gateway connected/g) || []
  assert.equal(connectedLines.length, 1, `expected 1 connected log line, got ${connectedLines.length}`)

  // 2. Re-initializing with the same Mcp-Session-Id logs nothing additional.
  const initHeaders = { authorization: `Bearer ${secret}`, 'content-type': 'application/json', accept: 'application/json' }
  const r1 = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST', headers: initHeaders,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'reinit-client', version: '1' } } }),
  })
  const sid = r1.headers.get('mcp-session-id')
  assert.ok(sid)
  await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST', headers: { ...initHeaders, 'mcp-session-id': sid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'reinit-client', version: '1' } } }),
  })
  assert.equal((output.match(/mcp: reinit-client connected/g) || []).length, 1, 're-initialize on same session does not log again')

  // 3. /mcp tools/list has no gateway-only names and no stale ~144 / sheet-completion text.
  const listRes: any = await (await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST', headers: { ...initHeaders, 'mcp-session-id': sid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
  })).json()
  const mcpTools = listRes.result.tools
  const serializedMcp = JSON.stringify(mcpTools)
  assert.doesNotMatch(serializedMcp, /\b(?:usage|threads)__[a-z_]+/)
  assert.doesNotMatch(serializedMcp, /~144 schemas/)
  assert.doesNotMatch(serializedMcp, /is completed in the sheet/)

  // 4. Gateway-listed tools do not reference totem_* tool names their caller cannot see.
  const gwTools = replies.get(2).result.tools
  const mcpNames = new Set(mcpTools.map((tool) => tool.name))
  for (const tool of gwTools) {
    const text = JSON.stringify({ description: tool.description, inputSchema: tool.inputSchema, outputSchema: tool.outputSchema })
    for (const match of text.matchAll(/\btotem_[a-z0-9_]+\b/g)) {
      assert.equal(mcpNames.has(match[0]), false, `gateway tool ${tool.name} still references unseen /mcp tool ${match[0]}`)
    }
  }
})
