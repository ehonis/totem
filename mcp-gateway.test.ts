// A downstream that hangs or pages forever must not stop the gateway serving (#149).
// Every server here is a local fixture: a child process (fixtures/mcp-gateway) or
// an http.createServer on 127.0.0.1. Nothing reaches the network or the real
// manifest, and every test checks the processes it started are gone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

// The gateway reads its OAuth token directory once, at import.
const OAUTH_DIR = mkdtempSync(join(tmpdir(), 'totem-gateway-oauth-'))
process.env.GATEWAY_OAUTH_DIR = OAUTH_DIR
process.on('exit', () => rmSync(OAUTH_DIR, { recursive: true, force: true }))
const { Gateway, serverRoute, normalizeOAuthRegistration } = await import('./mcp-gateway.ts')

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

async function waitFor(check, ms = 3000) {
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
const builtins = () => ({ taskClient: fakeBuiltin('get_tasks'), goalClient: fakeBuiltin('get_goals'), listClient: fakeBuiltin('get_lists'), recClient: fakeBuiltin('list') })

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
  assert.ok(names.includes('tasks__get_tasks') && names.includes('goals__get_goals') && names.includes('lists__get_lists'))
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
    BRIDGE_PORT: String(closedPort),
    MCP_GATEWAY_HANDSHAKE_MS: String(timeouts.handshakeMs),
    MCP_GATEWAY_PAGE_MS: String(timeouts.pageMs),
    MCP_GATEWAY_SERVER_MS: String(timeouts.serverMs),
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
  createInterface({ input: child.stdout }).on('line', (line) => { const m = JSON.parse(line); replies.set(m.id, { ...m, at: Date.now() }) })
  const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`)

  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
  assert.ok(await waitFor(() => replies.has(1), 20_000), 'the gateway started and answered initialize')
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
  assert.ok(names.includes('tasks__get_tasks'))
  assert.ok(!names.some((n) => n.startsWith('stuck__')))
  assert.ok(await waitFor(() => readPids(pidFile).every((pid) => !alive(pid))))

  child.stdin.end()
  assert.equal((await exited).code, 0)
})

test('SIGTERM while a server is still connecting takes its whole tree down', { timeout: 15_000 }, async (t) => {
  const { dir, pidFile } = tempDir(t)
  const timeouts = { handshakeMs: 60_000, pageMs: 60_000, serverMs: 60_000 }
  const { child, exited } = spawnGateway(t, [], gatewayEnv(dir, { stuck: stdioServer('launcher', pidFile) }, timeouts))
  assert.ok(await waitFor(() => readPids(pidFile).length === 2, 8000), 'launcher and server started')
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
  // No refresh token: the gateway reloads the token from disk, which the bridge rewrote
  // meanwhile. Each answer takes 600 ms: with its own fresh deadline the retry ran to ~1,200 ms, against a deadline of 800.
  let posts = 0
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      posts += 1
      if (posts === 1) writeFileSync(join(OAUTH_DIR, 'reloads.json'), JSON.stringify({ accessToken: 'at-new' }))
      setTimeout(() => { res.writeHead(401); res.end() }, 600)
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r as () => void))
  t.after(() => { server.closeAllConnections(); server.close() })
  mkdirSync(OAUTH_DIR, { recursive: true })
  writeFileSync(join(OAUTH_DIR, 'reloads.json'), JSON.stringify({ accessToken: 'at-old' }))
  const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}/mcp`
  const gateway = new Gateway({ servers: { reloads: { transport: 'http', url } } }, { builtins: false, timeouts: { handshakeMs: 800, pageMs: 800, serverMs: 3000 } })
  const started = Date.now()
  await gateway.connectAll()
  const took = Date.now() - started
  const health = gateway.health.get('reloads')
  assert.equal(posts, 2, 'retried once with the reloaded token')
  assert.equal(health.timedOut, true, JSON.stringify(health))
  assert.ok(took < 1050, `the retry ended at the first deadline, not a new one (took ${took} ms)`)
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
  const { goalClient, listClient, recClient } = builtins()
  const gateway = new Gateway({ servers: { t3code: { client: t3 } } }, { goalClient, listClient, recClient })
  t.after(() => gateway.closeAll())
  await gateway.connectAll()
  const json = (result) => JSON.parse(result.content.find((part) => part.type === 'text').text)
  const created = json(await gateway.callTool('tasks__create_task', { title: 'Ship it' }))
  const id = created.todo?.id ?? created.id ?? created.task?.id
  assert.ok(id, `a task was made (${JSON.stringify(created).slice(0, 200)})`)
  const linked = json(await gateway.callTool('tasks__link_t3_thread', { id, threadId: 'mcp:launch:abc123' }))
  const threads = linked.todo?.t3Threads ?? linked.t3Threads
  assert.deepEqual(threads.map(({ environmentId, threadId, title }) => ({ environmentId, threadId, title })), [{ environmentId: ENV, threadId: 'mcp:launch:abc123', title: 'Delegated work' }])
  assert.equal(t3.calls[0].name, 't3_thread_read')
})

test('a voice run: Totem\'s own tools pass, a routed or manifest tool must read, and a readOnlyHint never clears a send', async () => {
  const totem = recordingClient(['create_task', 'get_task'])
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
    await gateway.callTool('tasks__create_task', { title: 'x' })
    await assert.rejects(gateway.callTool('tasks__get_task', { environmentId: 'env-x', id: 1 }), /not available in a chat started by voice/, 'a route is judged as itself, not as the built-in it stands in for')
    await assert.rejects(gateway.callTool('mail__send_email', { to: 'a' }), /not available in a chat started by voice/)
    await gateway.callTool('mail__list_inbox', {})
    await assert.rejects(gateway.callTool('mail__propose_email', { to: 'a' }), /not available/, 'a connector\'s propose_* is not Totem\'s')
    await assert.rejects(gateway.callTool('social__post_status', {}), /not available in a chat started by voice/, 'a manifest entry cannot call itself built in')
    assert.deepEqual(stand.calls, [])
    assert.deepEqual(mail.calls.map((c) => c.name), ['list_inbox'])
    assert.deepEqual(totem.calls.map((c) => c.name), ['create_task'])
  } finally {
    if (before === undefined) delete process.env.TOTEM_RUN_VOICE
    else process.env.TOTEM_RUN_VOICE = before
  }
  await gateway.callTool('mail__send_email', { to: 'a' })
  assert.equal(mail.calls.at(-1).name, 'send_email', 'any other run is unchanged')
})
