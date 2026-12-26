// One chat run on another computer (docs/agent-hosts.md): what bridge.ts's
// streamers need to start the agent there instead of here.
//
// The streamers build the CLI's arguments exactly as for a local run; this
// object supplies the few things that differ: where the agent works, how it
// reaches Totem's tools (the runner's loopback relay and pipe instead of this
// server's), the attachments copied over, and, when the run ends, the files the
// agent made brought back into the chat with their paths rewritten.

import { mkdir, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { CODEX_GATEWAY_STARTUP_SEC } from '../providers/codex-gateway.ts'

export const REMOTE_DRIVERS = Object.freeze(['claude', 'codex'])
// What the runner lets the server set on an agent (runner/totem-runner.ts ENV_ALLOWED).
const ENV_PASSED = new Set(['TOTEM_RUN_TOKEN', 'TOTEM_BROWSER_TOKEN', 'TOTEM_BROWSER_URL', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'])
// The gateway's name in the agent's MCP config there. Claude's matches the one
// Totem syncs locally (`totem-gateway`), so the owner's per-tool switches apply.
const GATEWAY_NAME = { claude: 'totem-gateway', codex: 'totem' }
const OUTPUT_FILES_MAX = 20
const OUTPUT_BYTES_MAX = 25 * 1024 * 1024
const OUTPUT_TOTAL_MAX = 100 * 1024 * 1024
const STAGE_BYTES_MAX = 50 * 1024 * 1024

export const platformLabel = (p) => ({ darwin: 'Mac', win32: 'Windows PC', linux: 'Linux computer' }[p] || 'computer')

function sepFor(platform) { return platform === 'win32' ? '\\' : '/' }

// A name or relative path as plain segments, or null.
function cleanRel(rel) {
  const parts = String(rel || '').split(/[\\/]+/).filter(Boolean)
  if (!parts.length || parts.length > 8 || parts.some((p) => p === '.' || p === '..' || p.length > 200 || /[\0<>:"|?*]/.test(p))) return null
  return parts
}

const safeName = (name) => String(name || 'file').replace(/[\\/\0<>:"|?*\p{Cc}]/gu, '_').slice(0, 120) || 'file'

/**
 * `conn`: the host's live connection (hosts/hub.ts). `host`: its store entry.
 * `localOutputs`: this chat's outputs folder here. `grant(token)` registers a
 * token for Totem's tools on that host and returns a revoke function.
 */
export function createHostRun({ conn, host, threadId, localOutputs, gateway = true, log = () => {} }: {
  conn: any
  host: any
  threadId: string
  localOutputs?: string
  gateway?: boolean
  log?: (...args: any[]) => void
}) {
  const paths = conn.paths || {}
  const platform = conn.hello?.platform || host.platform
  const sep = sepFor(platform)
  const outputsDir = `${paths.outputsRoot}${sep}${threadId}`
  const agentMcpUrl = `http://127.0.0.1:${paths.httpPort}/agent-mcp`
  // The gateway pipe's token: always its own, never one of the dashboard's.
  const pipeToken = randomBytes(24).toString('base64url')
  const staged = new Map() // upload id -> path there
  // Every spawn carries the pipe's token, even one with no /agent-mcp grant (a `/compact`).
  let tokens = [pipeToken]
  let runToken = ''

  const run = {
    host: { id: host.id, name: host.name, platform },
    maxAccess: conn.hello?.maxAccess || 'supervised',
    workdir: paths.workdir,
    outputsDir,
    clis: conn.hello?.clis || {},

    /** The CLI account as the streamers use it: the computer's own login, no config of this server's. */
    account(driver) { return { id: driver, driver, cli: driver, name: driver, config: {}, remote: true } },

    /** The run's /agent-mcp token: the relay takes it, and the gateway names the run by it. */
    useTokens(list) {
      runToken = list.find(Boolean) || ''
      tokens = [...new Set([...list.filter(Boolean), pipeToken])]
    },

    /**
     * MCP wiring for the agent there: the run's own tools through the runner's
     * HTTP relay (browserArgs builds them from `access` with the relay's URL),
     * and the gateway through the runner's stdio pipe.
     */
    mcp(driver, browserArgs, access, opts) {
      const relayed = access ? browserArgs(driver, { ...access, url: agentMcpUrl }, opts) : { args: [], env: {} }
      if (!gateway || !paths.node || !paths.script || !paths.pipePort) return relayed
      const env = { TOTEM_PIPE_PORT: String(paths.pipePort), TOTEM_PIPE_TOKEN: pipeToken }
      const name = GATEWAY_NAME[driver]
      if (driver === 'claude') {
        // One --mcp-config with both servers: the relayed one (if any) and the gateway.
        let config = { mcpServers: {} }
        const i = relayed.args.indexOf('--mcp-config')
        if (i >= 0) { config = JSON.parse(relayed.args[i + 1]); relayed.args.splice(i, 2) }
        config.mcpServers[name] = { type: 'stdio', command: paths.node, args: [paths.script, 'mcp-pipe'], env, timeout: 24 * 60 * 60_000 }
        return { args: ['--mcp-config', JSON.stringify(config), ...relayed.args], env: relayed.env }
      }
      if (driver === 'codex') {
        const key = `mcp_servers.${name}`
        const toml = (v) => JSON.stringify(v)
        return {
          args: [
            ...relayed.args,
            '-c', `${key}.command=${toml(paths.node)}`,
            '-c', `${key}.args=[${toml(paths.script)},"mcp-pipe"]`,
            '-c', `${key}.env={TOTEM_PIPE_PORT=${toml(env.TOTEM_PIPE_PORT)},TOTEM_PIPE_TOKEN=${toml(env.TOTEM_PIPE_TOKEN)}}`,
            // exec cannot ask, as for the local gateway (codexGatewayArgs).
            '-c', `${key}.default_tools_approval_mode="approve"`,
            '-c', `${key}.tool_timeout_sec=86400`,
            '-c', `${key}.startup_timeout_sec=${CODEX_GATEWAY_STARTUP_SEC}`,
          ],
          env: relayed.env,
        }
      }
      return relayed
    },

    /** Start the CLI there. Same shape as child_process.spawn's result. */
    spawn(cli, args, { env = {} } = {}) {
      const passed = Object.fromEntries(Object.entries(env).filter(([k, v]) => ENV_PASSED.has(k) && typeof v === 'string'))
      return conn.spawn(cli, args, { env: passed, cwd: paths.workdir, tokens, runToken })
    },

    /** Read rules for Claude's file tools there: the runner's own config, which holds its token. */
    claudeDeny() {
      if (!paths.configDir) return []
      const dir = paths.configDir.replace(/\\/g, '/')
      return ['Read', 'Edit', 'Write'].map((t) => `${t}(${dir}/**)`)
    },

    /** Copy attachments there; each comes back with `path` there and `localPath` here. */
    async stage(files, readLocal) {
      const out = []
      for (const f of files || []) {
        if (!f?.id || !f.path) { out.push(f); continue }
        const local = f.localPath || f.path
        let there = staged.get(f.id)
        if (!there && (f.size || 0) <= STAGE_BYTES_MAX) {
          try {
            there = await conn.putFile(`${f.id}/${safeName(f.name)}`, await readLocal(local))
            staged.set(f.id, there)
          } catch (e) { log(`hosts: could not copy ${f.name} to ${host.name}`, e?.message || e) }
        }
        // Not copied (too large, or the copy failed): it stays on the server, for server_read or server_fetch.
        out.push(there ? { ...f, localPath: local, path: there } : { ...f, localPath: local, path: local, onServer: true })
      }
      return out
    },

    /** One server file copied there for the agent (server_fetch). */
    async fetchHere(localPath, buffer) {
      const name = safeName(localPath.split(/[\\/]/).pop())
      return conn.putFile(`fetched/${randomBytes(4).toString('hex')}/${name}`, buffer)
    },

    /** Codex's generated images for a session, read back from there (emitCodexImages, remote). */
    async codexImages(sessionId, since, onImage) {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(sessionId || '') || !paths.codexHome) return
      let listed
      try { listed = await conn.listFiles({ path: `${paths.codexHome}${sep}generated_images${sep}${sessionId}`, since: since - 1000 }) } catch { return }
      const images = (listed.files || []).filter((f) => /\.(png|jpe?g|webp)$/i.test(f.rel) && f.size <= 20 * 1024 * 1024).sort((a, b) => a.rel.localeCompare(b.rel)).slice(0, 8)
      for (const f of images) {
        try {
          const ext = f.rel.split('.').pop().toLowerCase()
          await onImage({ buffer: await conn.readFile(f.path, { max: 20 * 1024 * 1024 }), mime: ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`, name: f.rel.split('/').pop() })
        } catch (e) { log(`hosts: image from ${host.name} not shown`, e?.message || e) }
      }
    },

    /**
     * Bring the files the agent saved for the owner back into the chat's outputs
     * folder here. Returns what was copied, in its place under `localOutputs`.
     */
    async collectOutputs(since) {
      let listed
      // "Since" on that computer's clock, a few seconds early for any lag between the two.
      try { listed = await conn.listFiles({ root: 'outputs', rel: threadId, since: since + (conn.skew || 0) - 5000 }) } catch (e) {
        log(`hosts: could not list what ${host.name} made`, e?.message || e)
        return []
      }
      const copied = []
      let total = 0
      for (const f of (listed.files || []).slice(0, OUTPUT_FILES_MAX)) {
        const parts = cleanRel(f.rel)
        if (!parts || f.size > OUTPUT_BYTES_MAX || total + f.size > OUTPUT_TOTAL_MAX) continue
        try {
          const buf = await conn.readFile(f.path, { max: OUTPUT_BYTES_MAX })
          const dest = join(localOutputs, ...parts)
          await mkdir(dirname(dest), { recursive: true })
          await writeFile(dest, buf)
          total += buf.length
          copied.push({ rel: parts.join('/'), path: dest, size: buf.length })
        } catch (e) { log(`hosts: could not copy ${f.rel} from ${host.name}`, e?.message || e) }
      }
      return copied
    },

    /** A reply's paths to the outputs folder there, as paths here (after collectOutputs). */
    rewrite(text) {
      if (typeof text !== 'string' || !text || !paths.outputsRoot) return text
      let out = text.split(outputsDir).join(localOutputs)
      // Windows paths are often written with forward slashes too.
      if (sep === '\\') out = out.split(outputsDir.replace(/\\/g, '/')).join(localOutputs)
      return out
    },
  }
  return run
}
