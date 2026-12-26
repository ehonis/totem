import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, writeFileSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createHostStore, cleanName, normalizeCode } from './store.ts'
import { createHostHub } from './hub.ts'
import { createHostRun } from './run.ts'
import { createServerFiles } from './server-files.ts'
import { createRunner, writeConfig } from '../runner/totem-runner.ts'

const tmp = (p) => mkdtempSync(join(tmpdir(), p))
const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 25))
  }
}

// A stand-in `claude`: answers the probe, echoes each stdin line as a JSON event,
// and on "sleep" waits until it is killed.
function fakeBin() {
  const dir = tmp('runner-bin-')
  const script = `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('9.9.9 (Claude Code)'); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, email: 'owner@example.com' })); process.exit(0) }
if (args[0] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0) }
console.log(JSON.stringify({ type: 'args', args, env: { run: process.env.TOTEM_RUN_TOKEN || '', path: !!process.env.PATH }, cwd: process.cwd() }))
let buf = ''
process.stdin.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (line === 'sleep') { setInterval(() => {}, 1000); continue }
    if (line === 'orphan') {
      // A tool in a session of its own, as Grok Build starts shell commands.
      const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
      console.log(JSON.stringify({ type: 'orphan', pid: c.pid }))
      setInterval(() => {}, 1000)
      continue
    }
    console.log(JSON.stringify({ type: 'echo', line }))
    process.stderr.write('note\\n')
  }
})
process.stdin.on('end', () => { console.log(JSON.stringify({ type: 'result', result: 'bye' })); process.exit(0) })
`
  for (const name of ['claude', 'codex']) {
    writeFileSync(join(dir, name), script)
    chmodSync(join(dir, name), 0o755)
  }
  return dir
}

async function setup({ maxAccess = 'full', agentMcp = null, gateway = null } = {}) {
  const dir = tmp('hosts-')
  const store = createHostStore({ file: join(dir, 'agent-hosts.json') })
  const hub = createHostHub({ store, agentMcpUrl: agentMcp || '', spawnGateway: gateway })
  const server = createServer((req, res) => res.writeHead(404).end())
  hub.attach(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
  const { code } = await store.createPairing()
  const claimed = await store.claim({ code, name: 'Test Mac', platform: 'darwin' })
  const configPath = join(dir, 'runner', 'config.json')
  writeConfig(configPath, { server: url, hostId: claimed.hostId, token: claimed.token, name: 'Test Mac', maxAccess })
  const bin = fakeBin()
  const states = []
  const runner = createRunner({ configPath, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, log: () => {}, onState: (s) => states.push(s.status) })
  await runner.start()
  const conn = await until(() => hub.conn(claimed.hostId))
  const done = async () => { runner.stop(); hub.close(); server.close() }
  return { dir, store, hub, server, url, claimed, runner, conn, states, done, configPath }
}

const lines = (stream) => {
  const out = []
  let buf = ''
  stream.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) { out.push(buf.slice(0, i)); buf = buf.slice(i + 1) }
  })
  return out
}

test('pairing: a code works once, expires, and too many wrong codes are refused', async () => {
  let t = 1_000_000
  const store = createHostStore({ file: join(tmp('store-'), 'h.json'), now: () => t })
  const { code } = await store.createPairing()
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/)
  const r = await store.claim({ code: code.toLowerCase().replace('-', ' '), name: 'My  Laptop‮', caller: 'a' })
  assert.equal(r.name, 'My Laptop')
  assert.ok(await store.verify(r.hostId, r.token))
  assert.equal(await store.verify(r.hostId, `${r.token}x`), null)
  await assert.rejects(store.claim({ code, caller: 'a' }), /wrong or has expired/)
  const late = await store.createPairing()
  t += 11 * 60_000
  await assert.rejects(store.claim({ code: late.code, caller: 'b' }), /expired/)
  for (let i = 0; i < 8; i++) await assert.rejects(store.claim({ code: 'AAAA-AAAA', caller: 'c' }))
  const fresh = await store.createPairing()
  await assert.rejects(store.claim({ code: fresh.code, caller: 'c' }), /Too many wrong codes/)
  assert.equal(normalizeCode('ab-cd ef'), 'ABCDEF')
  assert.equal(cleanName('  '), 'Computer')
})

test('the store keeps only the token hash', async () => {
  const file = join(tmp('store2-'), 'h.json')
  const store = createHostStore({ file })
  const { code } = await store.createPairing()
  const r = await store.claim({ code, name: 'Box' })
  await store.flush()
  const raw = readFileSync(file, 'utf8')
  assert.ok(!raw.includes(r.token))
  assert.match(raw, /"tokenHash": "[a-f0-9]{64}"/)
})

test('a runner connects, says what it has, and runs a CLI with stdin, stdout and exit', async (t) => {
  const s = await setup()
  t.after(s.done)
  assert.equal(s.conn.hello.clis.claude.state, 'ready')
  assert.equal(s.conn.hello.clis.claude.version, '9.9.9 (Claude Code)')
  assert.equal(s.conn.hello.platform, process.platform)
  const child = s.conn.spawn('claude', ['-p', '--permission-mode', 'default'], { env: { TOTEM_RUN_TOKEN: 'run-token-123456789012345' }, cwd: s.dir })
  const out = lines(child.stdout)
  let err = ''
  child.stderr.on('data', (d) => { err += d })
  child.stdin.write('hello\n')
  await until(() => out.length >= 2)
  const first = JSON.parse(out[0])
  assert.deepEqual(first.args, ['-p', '--permission-mode', 'default'])
  assert.equal(first.env.run, 'run-token-123456789012345')
  assert.equal(first.cwd, s.dir)
  assert.deepEqual(JSON.parse(out[1]), { type: 'echo', line: 'hello' })
  child.stdin.end()
  const [code] = await once(child, 'close')
  assert.equal(code, 0)
  assert.deepEqual(JSON.parse(out.at(-1)), { type: 'result', result: 'bye' }, 'the last line arrives before close')
  assert.match(err, /note/)
})

test('the runner refuses what it must: another program, a foreign variable, more access than allowed', async (t) => {
  const s = await setup({ maxAccess: 'auto' })
  t.after(s.done)
  const refused = async (cli, args, env?) => {
    const child = s.conn.spawn(cli, args, { env })
    const [e] = await once(child, 'error')
    await once(child, 'close')
    return e.message
  }
  assert.match(await refused('bash', ['-c', 'id']), /not an agent/)
  assert.match(await refused('claude', ['--permission-mode', 'auto'], { LD_PRELOAD: '/x.so' }), /not allowed/)
  assert.match(await refused('claude', ['--permission-mode', 'bypassPermissions']), /at most auto/)
  assert.match(await refused('codex', ['exec', '--sandbox', 'danger-full-access']), /at most auto/)
  const ok = s.conn.spawn('claude', ['--permission-mode', 'auto'])
  ok.stdin.end()
  assert.equal((await once(ok, 'close'))[0], 0)
})

test('kill stops a CLI that would run for ever', async (t) => {
  const s = await setup()
  t.after(s.done)
  const child = s.conn.spawn('claude', ['-p'])
  const out = lines(child.stdout)
  await until(() => out.length)
  child.stdin.write('sleep\n')
  await new Promise((r) => setTimeout(r, 100))
  child.kill()
  const [code] = await once(child, 'close')
  assert.notEqual(code, 0)
})

test('files: copied there, made there and read back, never outside its folders', async (t) => {
  const s = await setup()
  t.after(s.done)
  const big = Buffer.alloc(2.5 * 1024 * 1024, 7)
  const there = await s.conn.putFile('up1/report.pdf', big)
  assert.ok(there.startsWith(s.conn.paths.uploadsRoot))
  assert.deepEqual(readFileSync(there), big)
  await assert.rejects(s.conn.putFile('../escape.txt', Buffer.from('x')), /bad path/)
  // What an agent saved for the owner, in its outputs folder there.
  const outDir = join(s.conn.paths.outputsRoot, 'thread-1')
  mkdirSync(join(outDir, 'sub'), { recursive: true })
  writeFileSync(join(outDir, 'sub', 'notes.md'), '# hi')
  const local = tmp('local-out-')
  const run = createHostRun({ conn: s.conn, host: { id: s.claimed.hostId, name: 'Test Mac', platform: process.platform }, threadId: 'thread-1', localOutputs: local })
  const copied = await run.collectOutputs(Date.now() - 60_000)
  assert.deepEqual(copied.map((c) => c.rel), ['sub/notes.md'])
  assert.equal(readFileSync(join(local, 'sub', 'notes.md'), 'utf8'), '# hi')
  assert.equal(run.rewrite(`saved [notes](${outDir}/sub/notes.md)`), `saved [notes](${local}/sub/notes.md)`)
  await assert.rejects(s.conn.readFile('/etc/passwd'), /not readable/)
  // Staged attachments keep the path here for Claude's own image read.
  const src = join(tmp('src-'), 'pic.png')
  writeFileSync(src, 'png')
  const [f] = await run.stage([{ id: 'u1', name: 'pic.png', path: src, size: 3 }], (p) => readFileSync(p))
  assert.equal(f.localPath, src)
  assert.ok(f.path.startsWith(s.conn.paths.uploadsRoot))
  const [again] = await run.stage([f], (p) => readFileSync(p))
  assert.equal(again.localPath, src, 'staging twice keeps the path here')
})

test('Totem\'s tools reach the agent there only with its run\'s token', async (t) => {
  // The run's tool endpoint here, as the bridge serves it.
  const mcp = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'sess-1' })
      res.write(': waiting\n\n')
      setTimeout(() => res.end(`data: ${JSON.stringify({ auth: req.headers.authorization, body })}\n\n`), 50)
    })
  })
  mcp.listen(0, '127.0.0.1')
  await once(mcp, 'listening')
  const gateways = []
  const gatewayClis = []
  const s = await setup({
    agentMcp: `http://127.0.0.1:${(mcp.address() as import('node:net').AddressInfo).port}/agent-mcp`,
    gateway: ({ runToken, cli }) => {
      gateways.push(runToken)
      gatewayClis.push(cli)
      return spawn(process.execPath, ['-e', 'process.stdin.on("data", (d) => process.stdout.write("gw:" + d))'], { stdio: ['pipe', 'pipe', 'pipe'] })
    },
  })
  t.after(async () => { await s.done(); mcp.close() })
  const token = 'run-token-abcdefghijklmnopqrstuv'
  const run = createHostRun({ conn: s.conn, host: { id: s.claimed.hostId, name: 'Test Mac', platform: process.platform }, threadId: 't', localOutputs: tmp('o-') })
  run.useTokens([token])
  // No live run with that token yet: nothing is relayed.
  const early = await fetch(`http://127.0.0.1:${s.conn.paths.httpPort}/agent-mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}' })
  assert.equal(early.status, 404)
  const child = run.spawn('claude', ['-p'])
  const out = lines(child.stdout)
  await until(() => out.length)
  const res = await fetch(`http://127.0.0.1:${s.conn.paths.httpPort}/agent-mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1}' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('mcp-session-id'), 'sess-1')
  const text = await res.text()
  assert.match(text, /: waiting/)
  assert.match(text, /"auth":"Bearer run-token-abcdefghijklmnopqrstuv"/)
  const wrong = await fetch(`http://127.0.0.1:${s.conn.paths.httpPort}/agent-mcp`, { method: 'POST', headers: { authorization: 'Bearer nope-nope-nope-nope-nope-nope' }, body: '{}' })
  assert.equal(wrong.status, 404)
  // The gateway pipe: the MCP config's token opens it, nothing else does.
  const pipeToken = run.mcp('claude', (d, a) => ({ args: [], env: {} }), null, {}).args
  const cfg = JSON.parse(pipeToken[1]).mcpServers['totem-gateway']
  assert.equal(cfg.command, process.execPath)
  assert.deepEqual(cfg.args.slice(1), ['mcp-pipe'])
  const codexArgs = run.mcp('codex', (d, a) => ({ args: [], env: {} }), null, {}).args
  assert.ok(codexArgs.includes('mcp_servers.totem.startup_timeout_sec=60'), `Codex waits for the gateway's list: ${codexArgs.join(' ')}`)
  const sock = connect(s.conn.paths.pipePort, '127.0.0.1')
  await once(sock, 'connect')
  sock.write(`TOTEM-PIPE ${cfg.env.TOTEM_PIPE_TOKEN}\nping\n`)
  const [echo] = await once(sock, 'data')
  assert.equal(String(echo), 'gw:ping\n')
  assert.equal(gateways.length, 1)
  assert.equal(gateways[0], token, 'the gateway names the run by its own token, not the pipe\'s')
  assert.deepEqual(gatewayClis, ['claude'], 'the gateway is told which CLI opened the pipe')
  sock.destroy()
  const bad = connect(s.conn.paths.pipePort, '127.0.0.1')
  await once(bad, 'connect')
  bad.write('TOTEM-PIPE notavalidtokennotavalidtoken\n')
  await once(bad, 'close')
  assert.equal(gateways.length, 1)
  child.stdin.end()
  await once(child, 'close')
})

test('removing a computer ends its run and its runner stops trying', async (t) => {
  const s = await setup()
  t.after(s.done)
  const child = s.conn.spawn('claude', ['-p'])
  let err = ''
  child.stderr.on('data', (d) => { err += d })
  const out = lines(child.stdout)
  await until(() => out.length)
  await s.store.remove(s.claimed.hostId)
  s.hub.drop(s.claimed.hostId)
  const [code] = await once(child, 'close')
  assert.equal(code, -1)
  assert.match(err, /removed from Totem/)
  await until(() => s.states.includes('removed'))
})

test('a runner that reconnects replaces its old socket', async (t) => {
  const s = await setup()
  t.after(s.done)
  const first = s.conn
  const second = createRunner({ configPath: s.configPath, env: process.env, log: () => {} })
  await second.start()
  t.after(() => second.stop())
  await until(() => s.hub.conn(s.claimed.hostId) && s.hub.conn(s.claimed.hostId) !== first)
  await until(() => s.states.includes('replaced'))
})

test('server files: reads and writes only where a local run could', async () => {
  const root = tmp('sf-')
  const memory = join(root, 'brain')
  mkdirSync(join(memory, '.git'), { recursive: true })
  mkdirSync(join(root, 'data'), { recursive: true })
  writeFileSync(join(memory, 'people.md'), '# People\n- Sam\n')
  writeFileSync(join(root, 'data', 'auth.json'), '{"secret":1}')
  symlinkSync(join(root, 'data'), join(memory, 'escape'))
  const fetched = []
  const sf = createServerFiles({ read: [memory, join(root, 'upload.txt')], write: [memory], fetchHere: async (p) => { fetched.push(p); return '/there/x' } })
  const txt = (r) => r.content[0].text
  assert.match(txt(await sf.call('server_read', { path: join(memory, 'people.md') })), /Sam/)
  assert.ok((await sf.call('server_read', { path: join(root, 'data', 'auth.json') })).isError)
  assert.ok((await sf.call('server_read', { path: join(memory, 'escape', 'auth.json') })).isError, 'a symlink out is refused')
  assert.ok((await sf.call('server_write', { path: join(memory, '.git', 'config'), content: 'x' })).isError)
  assert.ok((await sf.call('server_write', { path: join(root, 'upload.txt'), content: 'x' })).isError, 'read-only root')
  assert.equal((await sf.call('server_write', { path: join(memory, 'new', 'note.md'), content: 'hi' })).isError, undefined)
  assert.equal(readFileSync(join(memory, 'new', 'note.md'), 'utf8'), 'hi')
  assert.equal((await sf.call('server_edit', { path: join(memory, 'people.md'), old_string: '- Sam', new_string: '- Sam (cyclist)' })).isError, undefined)
  assert.match(readFileSync(join(memory, 'people.md'), 'utf8'), /cyclist/)
  assert.ok((await sf.call('server_edit', { path: join(memory, 'people.md'), old_string: 'nope', new_string: 'x' })).isError)
  assert.match(txt(await sf.call('server_list', { path: memory })), /people\.md/)
  assert.doesNotMatch(txt(await sf.call('server_list', { path: memory })), /\.git/)
  assert.match(txt(await sf.call('server_fetch', { path: join(memory, 'people.md') })), /\/there\/x/)
  assert.ok((await sf.call('server_fetch', { path: join(root, 'data', 'auth.json') })).isError)
  assert.ok((await sf.call('server_read', { path: 'relative.md' })).isError)
  // One that is there but cannot be read is neither written over nor called missing.
  const locked = join(memory, 'locked.md')
  writeFileSync(locked, 'keep me')
  chmodSync(locked, 0o200)
  const root0 = process.getuid?.() === 0
  if (!root0) {
    for (const r of [await sf.call('server_write', { path: locked, content: 'new' }), await sf.call('server_edit', { path: locked, old_string: 'a', new_string: 'b' })]) {
      assert.ok(r.isError)
      assert.match(txt(r), /could not be read/)
    }
    chmodSync(locked, 0o600)
    assert.equal(readFileSync(locked, 'utf8'), 'keep me')
  }
})

test('a run killed and then cut off still settles', async () => {
  const { RemoteChild } = await import('./remote-child.ts')
  const { killTree } = await import('../scripts/kill-tree.ts')
  const sent = []
  const child = new RemoteChild({ proc: 'p1', send: (f) => { sent.push(f); return true } })
  child.stdout.on('data', () => {})
  child.stderr.on('data', () => {})
  killTree(child)
  assert.equal(sent.at(-1).t, 'kill')
  // killTree's release: the streams are destroyed before the computer answers.
  child.stdout.destroy(); child.stderr.destroy()
  const closed = new Promise((resolve) => child.once('close', resolve))
  child._lost('Lost the connection to Test Mac.')
  assert.equal(await Promise.race([closed.then(() => 'closed'), new Promise((r) => setTimeout(r, 1000, 'hung'))]), 'closed')
})

test('kill takes what the agent started in a session of its own', async (t) => {
  const s = await setup()
  t.after(s.done)
  const child = s.conn.spawn('claude', ['-p'])
  const out = lines(child.stdout)
  await until(() => out.length)
  child.stdin.write('orphan\n')
  const pid = (await until(() => out.map((l) => JSON.parse(l)).find((e) => e.type === 'orphan'))).pid
  assert.doesNotThrow(() => process.kill(pid, 0), 'the tool is running')
  child.kill()
  await once(child, 'close')
  await until(() => { try { process.kill(pid, 0); return false } catch { return true } }, 3000)
})
