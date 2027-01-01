import { stripTypes } from '../runner/build.ts'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { supportsUsage, type Machine } from './sections/t3.ts'
import type { DateRange } from './range.ts'

const remote = 'export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"; if ! command -v node >/dev/null; then for bin in "$HOME"/.nvm/versions/node/*/bin; do PATH="$bin:$PATH"; done; fi; exec node --input-type=module -'

function run(host: string, script: string, requestBase64: string): Promise<Machine> {
  const local = host === 'local'
  const args = local ? ['--input-type=module', '-', requestBase64] :
    ['-T', '-oBatchMode=yes', '-oConnectTimeout=4', '-oServerAliveInterval=5', '-oServerAliveCountMax=2', '-oStrictHostKeyChecking=yes', '--', host, remote + ' ' + requestBase64]
  return new Promise((resolve, reject) => {
    const { HOME, PATH, T3CODE_HOME, SSH_AUTH_SOCK, USER } = process.env
    const env = { HOME, PATH, T3CODE_HOME, SSH_AUTH_SOCK, USER }
    const child = execFile(local ? process.execPath : 'ssh', args, { env, timeout: 40_000, maxBuffer: 8 * 1024 ** 2 }, (err, stdout) => {
      if (err) return reject(Error(err.killed ? 'timeout' : err.code === 255 ? 'SSH unavailable' : 'T3 unavailable'))
      try { resolve(JSON.parse(stdout)) } catch { reject(Error('Invalid summary')) }
    })
    child.stdin.on('error', () => reject(Error('Could not start T3 reader')))
    child.stdin.end(script)
  })
}

const pending = new Map<string, Promise<Machine>>()

export async function readUsage(range: DateRange, file: string, log: (message: string) => void = () => {}) {
  const hosts = await readFile(file, 'utf8').then(s => JSON.parse(s).hosts, e => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  if (!Array.isArray(hosts) || hosts.length > 12 || hosts.some(h => typeof h !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(h))) {
    throw Error('Invalid T3 usage hosts')
  }
  if (!hosts.length) return {}
  const windows = [range, ...(range.previous && !(range.partial && range.days === 1) ? [range.previous] : [])].map(({ from, to }) =>
    ({ sinceDay: from, untilDay: to, timeZone: range.tz, awaitRefresh: true }))
  const requestBase64 = Buffer.from(JSON.stringify(windows)).toString('base64')
  const script = stripTypes(await readFile(new URL('./t3-read.ts', import.meta.url), 'utf8'))
  const machines = await Promise.all([...new Set(hosts)].map(async host => {
    const key = host + ':' + requestBase64
    if (!pending.has(key)) pending.set(key, run(host, script, requestBase64).finally(() => pending.delete(key)))
    const machine = await pending.get(key)!.catch(error => {
      log(`analytics: T3 Code on ${host}: ${error.message}`)
      return null
    })
    if (machine) {
      for (const s of machine.summaries ?? []) if (Number.isInteger(s?.contractVersion) && !supportsUsage(s.contractVersion)) {
        log(`analytics: T3 Code on ${host}: unsupported usage version ${s.contractVersion}`)
      }
      if (machine.summaries?.length < windows.length) log(`analytics: T3 Code on ${host}: comparison unavailable`)
    }
    return machine
  }))
  return { machines }
}
