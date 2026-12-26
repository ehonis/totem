// Starting a throwaway bridge in a test without racing other test files for its port.
//
// A port from listen(0) comes from the kernel's ephemeral range and is released before the
// bridge starts on it seconds later, so a test that only waits until something accepts a
// connection there can be answered by another file's short-lived server. These helpers pick a port below the
// ephemeral range, so they never take one another file was handed, and wait for their
// own bridge to say it listens, starting it again on another port when it lost the bind.
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'

// Linux's range by default starts at 32768, macOS's at 49152.
function ephemeralStart() {
  try { return Number(readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/)[0]) || 32768 } catch { return 32768 }
}

/**
 * Node arguments that give a spawned bridge the suite's fast SQLite (test-fast-sqlite.ts).
 * It opens its databases in its own process, where `--import` on the test run does not reach,
 * and on a busy disk waiting for them to sync made one boot take 4-8 s instead of under one.
 */
export const FAST_SQLITE = ['--import', new URL('./test-fast-sqlite.ts', import.meta.url).href]

const bindable = (port: number) => new Promise<boolean>((resolve) => {
  const server = createServer()
  server.once('error', () => resolve(false))
  server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
})

/**
 * The ports to pick from, [bottom, top): up to 12,000 below the ephemeral range, or a fixed
 * band when the range starts so low that fewer than 2,000 are left below it.
 */
export function portBand(ephemeral: number): [number, number] {
  const top = Math.min(ephemeral, 32768)
  const bottom = Math.max(1024, top - 12000)
  return top - bottom < 2000 ? [20000, 30000] : [bottom, top]
}

/** A free port below the kernel's ephemeral range. */
export async function bridgePort(): Promise<number> {
  const [bottom, top] = portBand(ephemeralStart())
  for (let tries = 0; tries < 200; tries++) {
    const port = bottom + Math.floor(Math.random() * (top - bottom))
    if (await bindable(port)) return port
  }
  throw new Error(`no free port in ${bottom}-${top} after 200 tries`)
}

/**
 * Waits until this child bridge logs that it listens on `port`. 'taken' when it exited
 * because something else had the port (start it again on another), and an error when
 * it exited for any other reason or never came up.
 */
export async function untilListening(child: ChildProcess, port: number, output: () => string, timeoutMs = 30_000): Promise<'up' | 'taken'> {
  // 'exit' can come before the child's stderr is read to the end, which is where
  // EADDRINUSE is; 'close' comes after it.
  let closed = false
  const close = new Promise<void>((resolve) => child.once('close', () => { closed = true; resolve() }))
  const drained = () => [child.stdout, child.stderr].every((s) => !s || s.destroyed || s.readableEnded)
  for (const deadline = Date.now() + timeoutMs; ;) {
    if (output().includes(`listening on :${port} `)) return 'up'
    if (child.exitCode !== null || child.signalCode !== null) {
      if (!closed && !drained()) await Promise.race([close, new Promise((r) => setTimeout(r, 2000).unref())])
      if (output().includes(`listening on :${port} `)) return 'up'
      if (/EADDRINUSE/.test(output())) return 'taken'
      throw new Error(`bridge exited early:\n${output()}`)
    }
    if (Date.now() > deadline) throw new Error(`bridge never listened on :${port}:\n${output()}`)
    await new Promise((r) => setTimeout(r, 20))
  }
}

/**
 * Fills `root` with links to this checkout's top-level entries, all but the owner's data and
 * settings, for a bridge started there with `--preserve-symlinks --preserve-symlinks-main`.
 * Copying the tree instead took up to a minute on a busy disk.
 */
export function shadowCheckout(root: string) {
  const repo = join(import.meta.dirname, '..')
  for (const entry of readdirSync(repo)) {
    if (!['data', 'secrets', '.env', '.git', 'AGENTS.local.md'].includes(entry)) symlinkSync(join(repo, entry), join(root, entry))
  }
}

/**
 * Runs the bridge of the shadow checkout at `root` until `stop()`, on a port of its own. A
 * port that merely accepts a connection may be another test file's bridge, which answers 401
 * to this one's secret, so this waits for its own child to say it listens. `onSpawn` sees each
 * child as it starts, for a test about the boot itself.
 */
export async function startBridge(root: string, env: Record<string, string | undefined>, onSpawn?: (child: ChildProcess, port: number) => void) {
  for (let tries = 0; ; tries++) {
    const port = await bridgePort()
    let output = ''
    const child = spawn(process.execPath, [...FAST_SQLITE, '--preserve-symlinks', '--preserve-symlinks-main', join(root, 'bridge.ts')], {
      cwd: root,
      env: { PATH: process.env.PATH, BRIDGE_PORT: String(port), BRIDGE_NO_SCHEDULER: '1', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', (d) => { output += d })
    child.stderr.on('data', (d) => { output += d })
    onSpawn?.(child, port)
    const stop = async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill('SIGTERM')
      const kill = setTimeout(() => child.kill('SIGKILL'), 3000)
      await exited
      clearTimeout(kill)
    }
    try {
      if (await untilListening(child, port, () => output) === 'up') return { base: `http://127.0.0.1:${port}`, port, output: () => output, stop }
    } catch (e) {
      await stop()
      throw e
    }
    if (tries >= 4) throw new Error(`no free port after 5 tries:\n${output}`)
  }
}

/** The one-time token in the setup link a new bridge prints, once it has printed it. */
export async function setupToken(output: () => string, timeoutMs = 30_000): Promise<string> {
  for (const deadline = Date.now() + timeoutMs; ;) {
    const token = output().match(/setup\?token=([A-Za-z0-9_-]+)/)?.[1]
    if (token) return token
    if (Date.now() > deadline) throw new Error(`the bridge printed no setup link:\n${output()}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

/**
 * Removes a stopped bridge's folder. Something it started (an agent CLI, git, a browser)
 * can still be writing there for a moment after it exits, which fails the removal with
 * ENOTEMPTY and turned a passing file red; so a removal that loses that race is tried again.
 */
export async function removeTree(dir: string, timeoutMs = 10_000): Promise<void> {
  for (const deadline = Date.now() + timeoutMs; ;) {
    try { return rmSync(dir, { recursive: true, force: true }) } catch (e: any) {
      if (!['ENOTEMPTY', 'EBUSY', 'EPERM'].includes(e?.code) || Date.now() > deadline) throw e
      await new Promise((r) => setTimeout(r, 100))
    }
  }
}
