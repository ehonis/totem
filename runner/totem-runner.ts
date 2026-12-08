#!/usr/bin/env node
// Totem runner: lets the owner's Totem run Claude Code or Codex on this computer.
//
// Totem's chat, prompts, approvals and history stay on the server. This program
// connects out to it (no port is opened to the network), and when a chat is set
// to run here it starts the agent CLI on this computer and pipes the CLI's input
// and output back, so the agent's shell and file tools act on this computer.
// docs/agent-hosts.md has the whole design.
//
// One file, Node's built-in modules only (Node 22 or later), so it can be copied
// to a computer on its own or bundled into the desktop app. The repository keeps
// it as TypeScript; a computer gets it as plain JavaScript named totem-runner.mjs
// (runner/build.ts strips the types for the desktop build and for the download).
//
//   node totem-runner.mjs pair <server url> <code> [--name "MacBook"]
//   node totem-runner.mjs                 run (connect and wait for work)
//   node totem-runner.mjs status          show this computer's setup
//   node totem-runner.mjs set max-access supervised|edits|auto|full
//   node totem-runner.mjs install         run at login (launchd or systemd)
//   node totem-runner.mjs uninstall
//   node totem-runner.mjs unpair          forget the server here
//
// What it will do for the server, and nothing else:
//   - start `claude` or `codex` (found on this computer's PATH), never another
//     program, with only a short list of environment variables of Totem's own,
//     and never above the access this computer allows (`max-access`);
//   - write the chat's attachments into its own folder, and read back only files
//     from that folder (what an agent made for the owner) and Codex's generated
//     images;
//   - relay Totem's tools to the agent it started, on 127.0.0.1 only, and only
//     for a caller holding that run's token.

import { spawn, execFile } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer, connect as netConnect } from 'node:net'
import { randomBytes, randomUUID, timingSafeEqual, createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync, renameSync, openSync, readSync, closeSync, chmodSync, realpathSync } from 'node:fs'
import { homedir, hostname, platform, arch } from 'node:os'
import { join, dirname, resolve, sep, isAbsolute, delimiter, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

export const RUNNER_VERSION = '1.0.0'
export const PROTOCOL = 1

const SCRIPT = fileURLToPath(import.meta.url)
const IS_WIN = process.platform === 'win32'

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export const LIMITS = Object.freeze({
  procs: 8, // agent CLIs running at once
  argBytes: 120_000, // one argument (Linux refuses one over 128 KiB)
  argsBytes: 1_000_000, // all of them
  args: 400,
  chunk: 1024 * 1024, // file transfer chunk
  fileBytes: 50 * 1024 * 1024, // a file written or read for the server
  listed: 500, // files listed in one folder walk
  frameBytes: 8 * 1024 * 1024, // a frame from the server
  outBuffered: 4 * 1024 * 1024, // unsent output before an agent's pipes are paused
  httpBody: 10 * 1024 * 1024, // a request an agent sends to Totem's tools
  pipes: 32,
})

// Environment variables the server may set on an agent it starts. Anything else
// (LD_PRELOAD, NODE_OPTIONS, PATH…) stays this computer's own.
export const ENV_ALLOWED = Object.freeze(new Set([
  'TOTEM_RUN_TOKEN', 'TOTEM_BROWSER_TOKEN', 'TOTEM_BROWSER_URL', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
]))

export const CLIS = Object.freeze(['claude', 'codex'])
export const ACCESS_ORDER = Object.freeze(['supervised', 'edits', 'auto', 'full'])

// ---------------------------------------------------------------------------
// Paths and config
// ---------------------------------------------------------------------------

export function defaultConfigPath(env = process.env, os = process.platform, home = homedir()) {
  if (env.TOTEM_RUNNER_CONFIG) return resolve(env.TOTEM_RUNNER_CONFIG)
  if (os === 'darwin') return join(home, 'Library', 'Application Support', 'Totem Runner', 'config.json')
  if (os === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Totem Runner', 'config.json')
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'totem-runner', 'config.json')
}

export function normalizeConfig(raw: any = {}) {
  const str = (v, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
  const headers = {}
  for (const [k, v] of Object.entries(raw.headers && typeof raw.headers === 'object' ? raw.headers : {})) {
    // Only an access proxy's service-token headers: nothing that could replace the runner's own auth.
    if (/^cf-access-client-(id|secret)$/i.test(k) && typeof v === 'string') headers[k] = v.slice(0, 500)
  }
  return {
    server: str(raw.server, 500).replace(/\/+$/, ''),
    hostId: /^[a-z0-9-]{1,64}$/.test(raw.hostId || '') ? raw.hostId : '',
    token: /^[A-Za-z0-9_-]{20,200}$/.test(raw.token || '') ? raw.token : '',
    name: str(raw.name, 60),
    maxAccess: ACCESS_ORDER.includes(raw.maxAccess) ? raw.maxAccess : 'full',
    workdir: str(raw.workdir, 1000),
    enabled: raw.enabled !== false,
    headers,
  }
}

export function readConfig(path) {
  try { return normalizeConfig(JSON.parse(readFileSync(path, 'utf8'))) } catch { return normalizeConfig({}) }
}

export function writeConfig(path, config) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(normalizeConfig(config), null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
  try { chmodSync(path, 0o600) } catch { /* Windows */ }
}

// The runner's own folder, beside its config: attachments it was sent and the
// files agents make for the owner, per chat.
export function dataDirFor(configPath) { return join(dirname(configPath), 'work') }

// ---------------------------------------------------------------------------
// Finding the CLIs
// ---------------------------------------------------------------------------

function isFile(p) { try { return statSync(p).isFile() } catch { return false } }

export function findOnPath(name, env = process.env) {
  const dirs = String(env.PATH || env.Path || '').split(delimiter).filter(Boolean)
  const exts = IS_WIN ? String(env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean).map((e) => e.toLowerCase()) : ['']
  for (const dir of dirs) {
    for (const ext of IS_WIN ? ['', ...exts] : exts) {
      const p = join(dir, name + ext)
      if (isFile(p) && (!IS_WIN || ext)) return p
    }
  }
  // Where installers put them when a login shell's PATH did not reach this process.
  if (!IS_WIN) {
    const home = homedir()
    for (const p of [join(home, '.local', 'bin', name), join(home, '.claude', 'local', name), `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, join(home, '.npm-global', 'bin', name), join(home, '.bun', 'bin', name), join(home, '.volta', 'bin', name)]) {
      if (isFile(p)) return p
    }
  }
  return ''
}

/**
 * How to start a CLI found at `path`. On Windows an npm shim (`codex.cmd`) only
 * runs through cmd.exe, whose quoting would mangle a JSON argument, so the shim's
 * own script is run with node instead; anything else that is not an .exe is refused.
 */
export function launchSpec(path) {
  if (!IS_WIN || /\.exe$/i.test(path)) return { command: path, prefix: [] }
  if (/\.(cmd|bat)$/i.test(path)) {
    let text = ''
    try { text = readFileSync(path, 'utf8') } catch { return null }
    const m = text.match(/"%(?:~)?dp0%?\\?([^"]+?\.(?:m?js|cjs))"/i)
    if (!m) return null
    const script = join(dirname(path), m[1].replace(/^\\/, ''))
    return isFile(script) ? { command: process.execPath, prefix: [script] } : null
  }
  return null
}

function run(command, args, { timeout = 15_000, env = process.env }: { timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<any> {
  return new Promise((done) => {
    execFile(command, args, { timeout, env, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      done({ ok: !error, code: error?.code ?? 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: error ? String(error.message || error) : '' })
    })
  })
}

const stripAnsi = (s) => String(s || '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')

/** Claude: `claude auth status --json` says {loggedIn, …}. */
export function parseClaudeAuth(stdout) {
  try {
    const j = JSON.parse(String(stdout || '').trim())
    if (j && typeof j === 'object' && 'loggedIn' in j) {
      if (!j.loggedIn) return { state: 'logged-out', detail: 'not signed in' }
      const who = [j.email || j.account?.email, j.subscriptionType || j.authMethod].filter(Boolean).join(' · ')
      return { state: 'ready', detail: String(who || 'signed in').slice(0, 120) }
    }
  } catch { /* older CLI */ }
  return null
}

/** Codex: `codex login status` prints "Logged in using …" or "Not logged in". */
export function parseCodexAuth(text, ok) {
  const t = stripAnsi(text).trim()
  if (/not logged in|logged out|no credentials/i.test(t)) return { state: 'logged-out', detail: 'not signed in' }
  if (/logged in/i.test(t)) return { state: 'ready', detail: t.split('\n')[0].slice(0, 120) }
  return ok ? { state: 'ready', detail: t.split('\n')[0].slice(0, 120) || 'signed in' } : { state: 'error', detail: t.split('\n').pop()?.slice(0, 160) || 'status check failed' }
}

export async function probeClis(env = process.env) {
  const out = {}
  for (const name of CLIS) {
    const path = findOnPath(name, env)
    if (!path) { out[name] = { state: 'missing', detail: `${name} is not installed on this computer` }; continue }
    const spec = launchSpec(path)
    if (!spec) { out[name] = { state: 'error', path, detail: `${basename(path)} cannot be started without cmd.exe` }; continue }
    const exec = (args) => run(spec.command, [...spec.prefix, ...args], { env })
    const version = stripAnsi((await exec(['--version'])).stdout).trim().split('\n')[0].slice(0, 60)
    let auth
    if (name === 'claude') {
      const r = await exec(['auth', 'status', '--json'])
      auth = parseClaudeAuth(r.stdout) || (r.ok ? { state: 'unknown', detail: 'could not read the sign-in' } : { state: 'error', detail: stripAnsi(r.stderr || r.error).trim().split('\n').pop()?.slice(0, 160) || 'status check failed' })
    } else {
      const r = await exec(['login', 'status'])
      auth = parseCodexAuth(`${r.stdout}\n${r.stderr}`, r.ok)
    }
    out[name] = { path, version, ...auth }
  }
  return out
}

// ---------------------------------------------------------------------------
// What a spawn may ask for
// ---------------------------------------------------------------------------

const rank = (a) => ACCESS_ORDER.indexOf(a)

/**
 * The access a CLI's arguments give it, as Totem names it, or null when the
 * arguments leave it to the CLI's own settings (which could be anything).
 */
export function accessOf(cli, raw) {
  // `--flag=value` is the same flag to the CLIs' own parsers; `--config` is Codex's `-c`.
  const args = raw.flatMap((a) => (/^--[a-z-]+=/.test(a) ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a])).map((a) => (a === '--config' ? '-c' : a))
  const value = (flag) => { const i = args.lastIndexOf(flag); return i >= 0 ? args[i + 1] : undefined }
  if (cli === 'claude') {
    if (args.includes('--dangerously-skip-permissions') || args.includes('--allow-dangerously-skip-permissions')) return 'full'
    // Settings files can set the permission mode themselves.
    if (args.includes('--settings')) return null
    const mode = value('--permission-mode')
    return { bypassPermissions: 'full', auto: 'auto', acceptEdits: 'edits', default: 'supervised', plan: 'supervised' }[mode] ?? null
  }
  if (cli === 'codex') {
    if (args.includes('--dangerously-bypass-approvals-and-sandbox') || args.includes('--yolo')) return 'full'
    // A profile or an approval policy override can widen what the sandbox flag says.
    if (args.includes('--profile') || args.includes('-p') || args.some((a, i) => args[i - 1] === '-c' && /^\s*(approval_policy|profile)\b/.test(a))) return null
    let mode = value('--sandbox') ?? value('-s')
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '-c') { const m = /^\s*sandbox_mode\s*=\s*"?([a-z-]+)"?\s*$/.exec(args[i + 1] || ''); if (m) mode = m[1] }
    }
    // Totem gives Codex workspace-write for both Auto-accept edits and Auto (codexSandbox).
    return { 'danger-full-access': 'full', 'workspace-write': 'edits', 'read-only': 'supervised' }[mode] ?? null
  }
  return null
}

/** Why this spawn is refused, or '' when it may run. */
export function checkSpawn(req, { clis, maxAccess }) {
  if (!CLIS.includes(req.cli)) return `${String(req.cli).slice(0, 40)} is not an agent this computer runs`
  const cli = clis[req.cli]
  if (!cli?.path) return `${req.cli} is not installed on this computer`
  if (!Array.isArray(req.args) || req.args.length > LIMITS.args) return 'bad arguments'
  let total = 0
  for (const a of req.args) {
    if (typeof a !== 'string' || a.includes('\0')) return 'bad arguments'
    const n = Buffer.byteLength(a)
    if (n > LIMITS.argBytes) return 'an argument is too long'
    total += n
  }
  if (total > LIMITS.argsBytes) return 'arguments are too long'
  for (const [k, v] of Object.entries(req.env || {})) {
    if (!ENV_ALLOWED.has(k) || typeof v !== 'string' || v.length > 4000 || v.includes('\0')) return `environment variable ${String(k).slice(0, 40)} is not allowed`
  }
  if (maxAccess !== 'full') {
    const got = accessOf(req.cli, req.args)
    if (!got) return `this computer allows at most ${maxAccess} access, and the run did not say what it needs`
    if (rank(got) > rank(maxAccess)) return `this computer allows at most ${maxAccess} access; the run asked for ${got}`
  }
  return ''
}

// A path under `root` from a relative path the server sent: plain segments only.
export function safeJoin(root, rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 500 || isAbsolute(rel) || rel.includes('\0')) return null
  const parts = rel.split(/[\\/]+/).filter(Boolean)
  if (!parts.length || parts.some((p) => p === '.' || p === '..' || /[<>:"|?*]/.test(p) && IS_WIN)) return null
  const out = join(root, ...parts)
  return out.startsWith(root + sep) ? out : null
}

function within(root, path) {
  const r = resolve(root)
  const p = resolve(path)
  return p === r || p.startsWith(r + sep)
}

// ---------------------------------------------------------------------------
// Killing an agent and everything it started (as scripts/kill-tree.ts does)
// ---------------------------------------------------------------------------

function processPairs(): number[][] | Promise<number[][]> {
  try {
    const pairs = []
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue
      try {
        const stat = readFileSync(`/proc/${name}/stat`, 'utf8')
        pairs.push([Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])])
      } catch { /* gone */ }
    }
    return pairs
  } catch { /* no /proc */ }
  return new Promise((done) => {
    execFile('ps', ['-A', '-o', 'pid=,ppid='], { timeout: 2000 }, (e, out) => {
      done(e ? [] : String(out).split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter(([a, b]) => a > 0 && b >= 0))
    })
  })
}

export async function killTree(child) {
  const pid = child?.pid
  if (!pid) return
  if (IS_WIN) {
    await new Promise<void>((done) => execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => done()))
    return
  }
  // Freeze the group, then read the tree, then kill. Killing first would orphan what the
  // CLI started in a session of its own (it goes to init before the tree is read, and
  // lives on); a stopped group can neither exit nor start anything while `ps` runs.
  try { process.kill(-pid, 'SIGSTOP') } catch { /* no group */ }
  const pairs = await processPairs()
  const kids = new Map()
  for (const [p, pp] of pairs) { if (!kids.has(pp)) kids.set(pp, []); kids.get(pp).push(p) }
  const below = []
  const queue = [pid]
  while (queue.length) for (const c of kids.get(queue.shift()) || []) { below.push(c); queue.push(c) }
  try { process.kill(-pid, 'SIGKILL') } catch { /* no group */ }
  try { child.kill('SIGKILL') } catch { /* gone */ }
  for (const p of below) { try { process.kill(p, 'SIGKILL') } catch { /* gone */ } }
}

// ---------------------------------------------------------------------------
// The runner
// ---------------------------------------------------------------------------

const b64 = (buf) => Buffer.from(buf).toString('base64')
const unb64 = (s) => Buffer.from(String(s || ''), 'base64')
const sameToken = (a, b) => {
  const x = createHash('sha256').update(String(a)).digest()
  const y = createHash('sha256').update(String(b)).digest()
  return timingSafeEqual(x, y)
}

/**
 * One connected runner. `connect()` keeps a socket to the server open, with
 * backoff, until `stop()`. Everything the server can ask is in `handle()`.
 */
export function createRunner({ configPath = defaultConfigPath(), env = process.env, log = (...a) => console.error(new Date().toISOString(), ...a), WebSocketImpl = globalThis.WebSocket, probe = probeClis, onState = () => {} }: { configPath?: string; env?: NodeJS.ProcessEnv; log?: (...args: any[]) => void; WebSocketImpl?: any; probe?: (...args: any[]) => any; onState?: (state: any) => unknown } = {}) {
  let config = readConfig(configPath)
  const dataDir = dataDirFor(configPath)
  const outputsRoot = join(dataDir, 'outputs')
  const uploadsRoot = join(dataDir, 'uploads')
  mkdirSync(outputsRoot, { recursive: true, mode: 0o700 })
  mkdirSync(uploadsRoot, { recursive: true, mode: 0o700 })
  const procs = new Map() // proc id -> { child, tokens: Set }
  const pipes = new Map() // pipe id -> net socket
  const https = new Map() // request id -> http response
  let clis: Record<string, any> = {}
  let ws = null
  let stopped = false
  let backoff = 1000
  let lastHeard = 0
  let timers = []
  let state = { status: 'starting', detail: '' }
  let pipeServer = null
  let httpServer = null
  let pipePort = 0
  let httpPort = 0

  const setState = (status, detail = '') => {
    if (state.status === status && state.detail === detail) return
    state = { status, detail }
    try { onState(state) } catch { /* ignore */ }
  }

  const send = (msg) => {
    if (!ws || ws.readyState !== 1) return false
    try { ws.send(JSON.stringify(msg)); return true } catch { return false }
  }

  const liveTokens = () => {
    const out = new Set<string>()
    for (const p of procs.values()) for (const t of p.tokens) out.add(t)
    return out
  }
  const tokenLive = (token) => {
    if (!token) return false
    for (const t of liveTokens()) if (t.length === token.length && sameToken(t, token)) return true
    return false
  }

  // Totem's tools, relayed to the agent this runner started: a byte pipe for the
  // gateway (an MCP server over stdio) and an HTTP relay for the run's own tools.
  async function listen() {
    pipeServer = createNetServer((sock) => {
      let head = Buffer.alloc(0)
      let id = null
      sock.setNoDelay(true)
      const close = () => { if (id) { pipes.delete(id); send({ t: 'pipe_close', pipe: id }) } ; sock.destroy() }
      sock.on('error', () => close())
      sock.on('close', () => { if (id && pipes.has(id)) { pipes.delete(id); send({ t: 'pipe_close', pipe: id }) } })
      sock.on('data', (chunk) => {
        if (id) { send({ t: 'pipe_data', pipe: id, data: b64(chunk) }); return }
        head = Buffer.concat([head, chunk])
        const nl = head.indexOf(10)
        if (nl < 0) { if (head.length > 512) sock.destroy(); return }
        const line = head.subarray(0, nl).toString('utf8').trim()
        const rest = head.subarray(nl + 1)
        const m = /^TOTEM-PIPE ([A-Za-z0-9_-]{20,200})$/.exec(line)
        if (!m || !tokenLive(m[1]) || pipes.size >= LIMITS.pipes) { sock.destroy(); return }
        id = randomUUID()
        pipes.set(id, sock)
        send({ t: 'pipe_open', pipe: id, token: m[1] })
        if (rest.length) send({ t: 'pipe_data', pipe: id, data: b64(rest) })
      })
    })
    httpServer = createHttpServer((req, res) => {
      const auth = String(req.headers.authorization || '')
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
      if (req.url.split('?')[0] !== '/agent-mcp' || !tokenLive(token)) {
        res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}')
        return
      }
      const chunks = []
      let size = 0
      req.on('data', (c) => {
        size += c.length
        if (size > LIMITS.httpBody) { res.writeHead(413).end(); req.destroy(); return }
        chunks.push(c)
      })
      req.on('end', () => {
        if (res.writableEnded) return
        const rid = randomUUID()
        https.set(rid, res)
        const headers = {}
        for (const k of ['authorization', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id']) if (req.headers[k]) headers[k] = String(req.headers[k])
        if (!send({ t: 'http_req', rid, method: req.method, path: '/agent-mcp', headers, body: b64(Buffer.concat(chunks)) })) {
          https.delete(rid)
          res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"Totem is not connected"}')
          return
        }
        res.on('close', () => { if (https.delete(rid)) send({ t: 'http_abort', rid }) })
      })
    })
    await new Promise((ok, fail) => pipeServer.once('error', fail).listen(0, '127.0.0.1', ok))
    await new Promise((ok, fail) => httpServer.once('error', fail).listen(0, '127.0.0.1', ok))
    pipePort = pipeServer.address().port
    httpPort = httpServer.address().port
  }

  function hello() {
    return {
      t: 'hello', protocol: PROTOCOL, runnerVersion: RUNNER_VERSION, now: Date.now(),
      platform: process.platform, arch: arch(), hostname: hostname().slice(0, 80), node: process.version,
      name: config.name || hostname().slice(0, 60),
      maxAccess: config.maxAccess,
      workdir: config.workdir || homedir(),
      dataDir, outputsRoot, uploadsRoot, configDir: dirname(configPath), codexHome: env.CODEX_HOME || join(homedir(), '.codex'),
      node_path: process.execPath, script: SCRIPT,
      pipePort, httpPort,
      clis: Object.fromEntries(Object.entries(clis).map(([k, v]) => [k, { state: v.state, detail: v.detail || '', version: v.version || '' }])),
    }
  }

  async function refreshClis() {
    try { clis = await probe(env) } catch (e) { log('probe failed', e?.message || e) }
  }

  function startProc(req) {
    const why = checkSpawn(req, { clis, maxAccess: config.maxAccess })
    if (why) throw new Error(why)
    if (procs.size >= LIMITS.procs) throw new Error('this computer is already running as many agents as it allows')
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(req.proc || '') || procs.has(req.proc)) throw new Error('bad process id')
    const spec = launchSpec(clis[req.cli].path)
    if (!spec) throw new Error(`${req.cli} cannot be started here`)
    const workdir = config.workdir || homedir()
    const cwd = typeof req.cwd === 'string' && req.cwd && isAbsolute(req.cwd) && existsSync(req.cwd) ? req.cwd : workdir
    const child = spawn(spec.command, [...spec.prefix, ...req.args], {
      cwd, env: { ...env, ...(req.env || {}) }, stdio: ['pipe', 'pipe', 'pipe'], detached: !IS_WIN, windowsHide: true,
    })
    const tokens = new Set((Array.isArray(req.tokens) ? req.tokens : []).filter((t) => typeof t === 'string' && /^[A-Za-z0-9_-]{20,200}$/.test(t)).slice(0, 4))
    const entry = { child, tokens, ended: false }
    procs.set(req.proc, entry)
    const pump = (stream, fd) => {
      stream.on('data', (d) => {
        send({ t: 'out', proc: req.proc, fd, data: b64(d) })
        // The socket is slower than the agent: hold its output until it drains.
        if (ws && ws.bufferedAmount > LIMITS.outBuffered) {
          stream.pause()
          const wait = setInterval(() => { if (!ws || ws.readyState !== 1 || ws.bufferedAmount < LIMITS.outBuffered / 2) { clearInterval(wait); stream.resume() } }, 50)
        }
      })
    }
    pump(child.stdout, 1)
    pump(child.stderr, 2)
    child.stdin.on('error', () => {})
    child.on('error', (e) => {
      if (entry.ended) return
      entry.ended = true
      procs.delete(req.proc)
      send({ t: 'exit', proc: req.proc, code: -1, error: String(e?.message || e).slice(0, 300) })
    })
    child.on('close', (code, signal) => {
      if (entry.ended) return
      entry.ended = true
      procs.delete(req.proc)
      send({ t: 'exit', proc: req.proc, code: code ?? -1, signal: signal || null })
    })
    log(`started ${req.cli} (${req.proc.slice(0, 8)})`)
    return { pid: child.pid || null }
  }

  async function putFile(req) {
    const path = safeJoin(uploadsRoot, req.rel)
    if (!path) throw new Error('bad path')
    const data = unb64(req.data)
    const offset = Number(req.offset) || 0
    if (offset < 0 || offset + data.length > LIMITS.fileBytes) throw new Error('file too large')
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const part = `${path}.part`
    if (offset === 0) writeFileSync(part, data, { mode: 0o600 })
    else {
      const st = statSync(part)
      if (st.size !== offset) throw new Error('out of order')
      writeFileSync(part, data, { flag: 'a' })
    }
    if (req.final) renameSync(part, path)
    return { path }
  }

  // What the server may read back: this runner's own folder, and Codex's images.
  function readable(path) {
    if (typeof path !== 'string' || !isAbsolute(path)) return false
    const codexImages = join(env.CODEX_HOME || join(homedir(), '.codex'), 'generated_images')
    return within(dataDir, path) || within(codexImages, path)
  }

  function listFiles(req) {
    const root = req.root === 'outputs' ? safeJoin(outputsRoot, req.rel || '') : readable(req.path) ? resolve(req.path) : null
    if (!root) throw new Error('bad path')
    const since = Number(req.since) || 0
    const files = []
    const walk = (dir, depth) => {
      if (files.length >= LIMITS.listed || depth > 6) return
      let names = []
      try { names = readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const d of names) {
        if (files.length >= LIMITS.listed) return
        const p = join(dir, d.name)
        if (d.isSymbolicLink()) continue
        if (d.isDirectory()) { walk(p, depth + 1); continue }
        if (!d.isFile()) continue
        let st
        try { st = statSync(p) } catch { continue }
        // ctime too: a file moved or copied in with its old mtime (mv, cp -p, unzip) is still new here.
        const changed = Math.max(st.mtimeMs, st.ctimeMs)
        if (changed + 1000 < since) continue
        files.push({ path: p, rel: p.slice(root.length + 1).split(sep).join('/'), size: st.size, mtimeMs: Math.round(changed) })
      }
    }
    walk(root, 0)
    return { root, files }
  }

  function readChunk(req) {
    if (!readable(req.path)) throw new Error('not readable')
    const st = statSync(req.path)
    if (!st.isFile()) throw new Error('not a file')
    if (st.size > LIMITS.fileBytes) throw new Error('file too large')
    const offset = Math.max(0, Number(req.offset) || 0)
    const length = Math.min(LIMITS.chunk, Math.max(0, st.size - offset))
    const buf = Buffer.alloc(length)
    const fd = openSync(req.path, 'r')
    try { readSync(fd, buf, 0, length, offset) } finally { closeSync(fd) }
    return { size: st.size, offset, data: b64(buf), done: offset + length >= st.size }
  }

  async function handle(msg) {
    switch (msg.t) {
      case 'ping': send({ t: 'pong', at: msg.at }); return
      case 'req': {
        let result
        try {
          if (msg.op === 'spawn') result = startProc(msg)
          else if (msg.op === 'probe') { await refreshClis(); result = hello() }
          else if (msg.op === 'put_file') result = await putFile(msg)
          else if (msg.op === 'list_files') result = listFiles(msg)
          else if (msg.op === 'read_file') result = readChunk(msg)
          else throw new Error(`unknown request ${String(msg.op).slice(0, 40)}`)
          send({ t: 'res', id: msg.id, ok: true, result })
        } catch (e) {
          send({ t: 'res', id: msg.id, ok: false, error: String(e?.message || e).slice(0, 400) })
        }
        return
      }
      case 'stdin': { const p = procs.get(msg.proc); if (p && !p.child.stdin.writableEnded) p.child.stdin.write(unb64(msg.data)); return }
      case 'stdin_end': { const p = procs.get(msg.proc); if (p && !p.child.stdin.writableEnded) p.child.stdin.end(); return }
      case 'kill': { const p = procs.get(msg.proc); if (p) await killTree(p.child); return }
      case 'pipe_data': { const s = pipes.get(msg.pipe); if (s && !s.destroyed) s.write(unb64(msg.data)); return }
      case 'pipe_close': { const s = pipes.get(msg.pipe); pipes.delete(msg.pipe); s?.end(); return }
      case 'http_head': { const r = https.get(msg.rid); if (r && !r.headersSent) r.writeHead(Number(msg.status) || 502, sanitizeHeaders(msg.headers)); r?.flushHeaders?.(); return }
      case 'http_body': { const r = https.get(msg.rid); if (r && !r.writableEnded) r.write(unb64(msg.data)); return }
      case 'http_end': { const r = https.get(msg.rid); https.delete(msg.rid); if (r && !r.writableEnded) { if (!r.headersSent) r.writeHead(502); r.end() } return }
      default: return
    }
  }

  function sanitizeHeaders(h = {}) {
    const out = {}
    for (const k of ['content-type', 'mcp-session-id', 'cache-control', 'mcp-protocol-version']) if (typeof h[k] === 'string') out[k] = h[k].slice(0, 500)
    return out
  }

  function dropEverything(why) {
    const kills = []
    for (const [id, p] of procs) { procs.delete(id); kills.push(killTree(p.child)) }
    for (const [id, s] of pipes) { pipes.delete(id); s.destroy() }
    for (const [id, r] of https) {
      https.delete(id)
      if (!r.writableEnded) { if (!r.headersSent) r.writeHead(503, { 'content-type': 'application/json' }); r.end(JSON.stringify({ error: why })) }
    }
    return Promise.all(kills)
  }

  function wsUrl() {
    const u = new URL(config.server)
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
    u.pathname = `${u.pathname.replace(/\/+$/, '')}/api/hosts/connect`
    return u.toString()
  }

  function scheduleReconnect(ms) {
    if (stopped) return
    const jitter = Math.round(ms * (0.8 + Math.random() * 0.4))
    timers.push(setTimeout(open, jitter))
  }

  function open() {
    if (stopped) return
    config = readConfig(configPath)
    if (!config.server || !config.token || !config.hostId) { setState('unpaired', 'Pair this computer with Totem first.'); return }
    if (!config.enabled) { setState('off', 'Running AI here is switched off.'); return }
    let sock
    try {
      sock = new WebSocketImpl(wsUrl(), { headers: { authorization: `Bearer ${config.token}`, 'x-totem-host': config.hostId, ...config.headers } })
    } catch (e) {
      setState('error', String(e?.message || e))
      scheduleReconnect(backoff = Math.min(30_000, backoff * 2))
      return
    }
    ws = sock
    setState('connecting', config.server)
    sock.onopen = () => {
      backoff = 1000
      lastHeard = Date.now()
      send(hello())
      setState('online', config.server)
      log(`connected to ${config.server}`)
    }
    sock.onmessage = (ev) => {
      lastHeard = Date.now()
      const raw = typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')
      if (raw.length > LIMITS.frameBytes) return
      let msg
      try { msg = JSON.parse(raw) } catch { return }
      handle(msg).catch((e) => log('request failed', e?.message || e))
    }
    sock.onerror = () => {}
    sock.onclose = (ev) => {
      if (ws === sock) ws = null
      dropEverything('Lost the connection to Totem.')
      if (stopped) return
      const code = ev?.code
      if (code === 4401) {
        setState('removed', 'Totem no longer knows this computer. Pair it again.')
        log('the server refused this computer: pair it again')
        return
      }
      if (code === 4409) {
        // Another runner with the same pairing took over. This one's own reconnects never
        // see 4409 (its old socket is already closed here), so another process holds the
        // pairing: retrying would knock it off and be knocked off in turn, every minute.
        setState('replaced', 'Another copy of the runner with this pairing took over. Stop one of them.')
        log('another runner with this pairing took over; stopping')
        return
      }
      setState('offline', ev?.reason || 'Reconnecting…')
      scheduleReconnect(backoff)
      backoff = Math.min(30_000, backoff * 2)
    }
  }

  return {
    get state() { return state },
    get ports() { return { pipePort, httpPort } },
    async start() {
      await listen()
      await refreshClis()
      // Sign-ins change: look again now and then, and tell the server.
      timers.push(setInterval(async () => { await refreshClis(); send(hello()) }, 10 * 60_000))
      // The server pings every 15 seconds; silence for 45 means the link is gone.
      timers.push(setInterval(() => { if (ws && ws.readyState === 1 && Date.now() - lastHeard > 45_000) { try { ws.close(4000, 'silent') } catch { /* closed */ } } }, 5000))
      open()
    },
    /** Stops, and resolves once every agent it started has been killed. */
    stop() {
      stopped = true
      for (const t of timers) { clearTimeout(t); clearInterval(t) }
      timers = []
      const killed = dropEverything('The runner stopped.')
      try { ws?.close(1000, 'stopping') } catch { /* closed */ }
      pipeServer?.close()
      httpServer?.close()
      return killed
    },
    // For tests.
    _handle: handle,
    _procs: procs,
  }
}

// ---------------------------------------------------------------------------
// The MCP pipe an agent CLI starts: its stdio to the runner's pipe port.
// ---------------------------------------------------------------------------

function mcpPipe(env = process.env) {
  const port = Number(env.TOTEM_PIPE_PORT)
  const token = String(env.TOTEM_PIPE_TOKEN || '')
  if (!port || !token) { process.stderr.write('totem-runner mcp-pipe: missing TOTEM_PIPE_PORT or TOTEM_PIPE_TOKEN\n'); process.exit(2) }
  const sock = netConnect({ host: '127.0.0.1', port }, () => {
    sock.write(`TOTEM-PIPE ${token}\n`)
    process.stdin.pipe(sock)
    sock.pipe(process.stdout)
  })
  sock.on('error', (e) => { process.stderr.write(`totem-runner mcp-pipe: ${e.message}\n`); process.exit(1) })
  sock.on('close', () => process.exit(0))
  process.stdin.on('end', () => sock.end())
}

// ---------------------------------------------------------------------------
// Pairing, status, install
// ---------------------------------------------------------------------------

export async function pair({ server, code, name, configPath, fetchImpl = fetch, headers = {} }) {
  const base = String(server || '').trim().replace(/\/+$/, '')
  let url
  try { url = new URL(`${base}/api/hosts/claim`) } catch { throw new Error('That server address is not a URL.') }
  if (!/^https?:$/.test(url.protocol)) throw new Error('The server address must start with http:// or https://.')
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ code: String(code || '').trim(), name: name || hostname().slice(0, 60), platform: process.platform, runnerVersion: RUNNER_VERSION }),
  })
  let body = null
  try { body = await res.json() } catch { /* not json */ }
  // A sign-in page (Cloudflare Access, say) answers with HTML, often a redirect.
  if (!body || typeof body !== 'object') throw new Error(`${url.host} answered with a web page, not Totem. Is it behind a sign-in page? Use an address that reaches Totem directly, such as its Tailscale address.`)
  if (!res.ok) throw new Error(body?.error?.message || body?.error || `Totem answered ${res.status}`)
  if (typeof body.hostId !== 'string' || typeof body.token !== 'string' || !body.hostId || !body.token) throw new Error(`${url.host} did not answer like Totem. Check the address.`)
  const prior = readConfig(configPath)
  writeConfig(configPath, { ...prior, server: base, hostId: body.hostId, token: body.token, name: body.name || name || prior.name, enabled: true, headers: { ...prior.headers, ...headers } })
  return { hostId: body.hostId, name: body.name }
}

function shellPath() {
  // A service starts with almost no PATH; keep the one this shell had, where the CLIs are.
  return String(process.env.PATH || '/usr/local/bin:/usr/bin:/bin')
}

function install(configPath) {
  const node = process.execPath
  const logDir = IS_WIN ? '' : process.platform === 'darwin' ? join(homedir(), 'Library', 'Logs') : join(homedir(), '.local', 'state', 'totem-runner')
  if (process.platform === 'darwin') {
    const plist = join(homedir(), 'Library', 'LaunchAgents', 'com.totem.runner.plist')
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    mkdirSync(dirname(plist), { recursive: true })
    writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.totem.runner</string>
  <key>ProgramArguments</key><array><string>${esc(node)}</string><string>${esc(SCRIPT)}</string><string>run</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${esc(shellPath())}</string><key>TOTEM_RUNNER_CONFIG</key><string>${esc(configPath)}</string></dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${esc(join(logDir, 'totem-runner.log'))}</string>
  <key>StandardErrorPath</key><string>${esc(join(logDir, 'totem-runner.log'))}</string>
</dict></plist>
`)
    console.log(`Wrote ${plist}. Start it with:\n  launchctl bootstrap gui/$(id -u) ${plist}`)
    return
  }
  if (process.platform === 'linux') {
    const unit = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'systemd', 'user', 'totem-runner.service')
    mkdirSync(dirname(unit), { recursive: true })
    const q = (s) => `"${String(s).replace(/(["\\])/g, '\\$1')}"`
    writeFileSync(unit, `[Unit]
Description=Totem runner: run Totem's AI on this computer
After=network-online.target

[Service]
ExecStart=${q(node)} ${q(SCRIPT)} run
Environment=${q(`PATH=${shellPath()}`)}
Environment=${q(`TOTEM_RUNNER_CONFIG=${configPath}`)}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`)
    console.log(`Wrote ${unit}. Start it with:\n  systemctl --user daemon-reload && systemctl --user enable --now totem-runner`)
    return
  }
  console.log('On Windows, run the Totem desktop app and switch on "Run AI on this computer", or start this script at login with Task Scheduler.')
}

function uninstall() {
  if (process.platform === 'darwin') {
    const plist = join(homedir(), 'Library', 'LaunchAgents', 'com.totem.runner.plist')
    console.log(`Stop it with:\n  launchctl bootout gui/$(id -u) ${plist}\nthen delete ${plist}`)
  } else if (process.platform === 'linux') {
    console.log('Stop it with:\n  systemctl --user disable --now totem-runner\nthen delete ~/.config/systemd/user/totem-runner.service')
  }
}

function usage() {
  console.log(`Totem runner ${RUNNER_VERSION}: run Totem's AI on this computer.

  totem-runner pair <server url> <code> [--name "MacBook"]
  totem-runner                       connect and wait for work
  totem-runner status
  totem-runner set max-access supervised|edits|auto|full
  totem-runner set workdir <folder>
  totem-runner install | uninstall   run at login
  totem-runner unpair

Get a pairing code in Totem: Settings → Providers → Computers → Add a computer.
Config: ${defaultConfigPath()}`)
}

function argValue(args, flag) {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : undefined
}

async function main(argv) {
  const [cmd = 'run', ...rest] = argv
  const configPath = argValue(rest, '--config') ? resolve(argValue(rest, '--config')) : defaultConfigPath()
  if (cmd === 'mcp-pipe') return mcpPipe()
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') return usage()
  if (cmd === '--version' || cmd === 'version') return console.log(RUNNER_VERSION)
  if (Number(process.versions.node.split('.')[0]) < 22) {
    console.error(`The Totem runner needs Node 22 or later; this is ${process.version}.`)
    process.exit(1)
  }
  if (cmd === 'pair') {
    const [server, code] = rest.filter((a, i) => !a.startsWith('--') && !rest[i - 1]?.startsWith('--'))
    if (!server || !code) { usage(); process.exit(2) }
    try {
      const r = await pair({ server, code, name: argValue(rest, '--name'), configPath })
      console.log(`Paired as "${r.name}". Start the runner with: node ${SCRIPT}`)
    } catch (e) { console.error(`Pairing failed: ${e.message}`); process.exit(1) }
    return
  }
  if (cmd === 'status') {
    const c = readConfig(configPath)
    console.log(JSON.stringify({ config: configPath, server: c.server || null, paired: !!c.token, name: c.name, maxAccess: c.maxAccess, workdir: c.workdir || homedir(), enabled: c.enabled, clis: await probeClis() }, null, 2))
    return
  }
  if (cmd === 'set') {
    const [key, value] = rest
    const c = readConfig(configPath)
    if (key === 'max-access' && ACCESS_ORDER.includes(value)) c.maxAccess = value
    else if (key === 'workdir' && value && isAbsolute(value) && existsSync(value)) c.workdir = value
    else if (key === 'enabled' && /^(on|off)$/.test(value || '')) c.enabled = value === 'on'
    else { usage(); process.exit(2) }
    writeConfig(configPath, c)
    console.log(`Set ${key} to ${value}. A running runner picks it up when it next connects.`)
    return
  }
  if (cmd === 'unpair') {
    const c = readConfig(configPath)
    writeConfig(configPath, { ...c, token: '', hostId: '' })
    console.log('Forgot the server on this computer. Remove it in Totem too: Settings → Providers → Computers.')
    return
  }
  if (cmd === 'install') return install(configPath)
  if (cmd === 'uninstall') return uninstall()
  if (cmd !== 'run') { usage(); process.exit(2) }
  // The desktop app reads STATE lines on stdout to show the runner's state.
  const lines = process.env.TOTEM_RUNNER_STATE_LINES === '1'
  const runner = createRunner({ configPath, onState: (st) => { if (lines) process.stdout.write(`STATE ${JSON.stringify(st)}\n`) } })
  await runner.start()
  // Exit once its agents are killed (or after 3 s, whatever a slow `ps` does).
  const stop = () => { Promise.race([runner.stop(), new Promise((r) => setTimeout(r, 3000))]).finally(() => process.exit(0)) }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  // Started by the desktop app: its stdin is the app. When the app quits or dies the
  // pipe closes, and the runner stops with it, taking its agents down too.
  if (process.env.TOTEM_RUNNER_PARENT_STDIN === '1') {
    process.stdin.on('end', stop)
    process.stdin.on('error', stop)
    process.stdin.resume()
  }
}

// Entry check by real path: a symlinked or bundled copy still runs (scripts/is-entry.ts).
function isMain() {
  if (!process.argv[1]) return false
  const real = (p) => { try { return realpathSync(p) } catch { return resolve(p) } }
  return real(process.argv[1]) === real(SCRIPT)
}

if (isMain()) {
  main(process.argv.slice(2)).catch((e) => { console.error(e?.stack || e); process.exit(1) })
}
