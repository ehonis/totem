// Starting a throwaway bridge in a test without racing other test files for its port.
//
// Most bridge tests take a port from listen(0), which the kernel hands out from its
// ephemeral range, release it, and start a bridge on it seconds later; one that only
// waits until something accepts a connection there can be answered by another file's
// short-lived bridge that took the same port. These helpers pick a port below the
// ephemeral range, so they never take one another file was handed, and wait for their
// own bridge to say it listens, starting it again on another port when it lost the bind.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { ChildProcess } from 'node:child_process'

// Linux's range by default starts at 32768, macOS's at 49152.
function ephemeralStart() {
  try { return Number(readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/)[0]) || 32768 } catch { return 32768 }
}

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
    await new Promise((r) => setTimeout(r, 50))
  }
}
