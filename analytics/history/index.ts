// analytics/history/index.ts — the bridge's side of the history store. Every call hands
// its work to the worker thread and returns; nothing here reads or writes a file, and a
// history that cannot be written is a line in the log, never an error for the caller.
import { Worker } from 'node:worker_threads'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const ROLL_UP_EVERY = 5 * MINUTE
const QUOTA_EVERY = HOUR
const QUOTA_RETRY = 10 * MINUTE
/** The 21 days CLIProxy keeps: what a first run, or one after a long gap, asks for. */
const PROXY_KEEPS_HOURS = 504

export interface HistoryOptions {
  file: string
  tz?: string
  /** The logs that trim themselves, read where their owners write them. */
  jobRunsFile?: string
  sourceRunsFile?: string
  alarmsFile?: string
  /** The proxy's last `hours` of readings (cliproxy/manage.ts historyRaw); null when it has none to give. */
  fetchQuota?: (hours: number) => Promise<{ body: ArrayBuffer; files: any[] } | null>
  log?: (line: string) => void
  now?: () => number
}

export type HistoryKind = 'coverage' | 'pages' | 'alarms' | 'jobs' | 'sources'

export function createHistory({ file, tz, jobRunsFile, sourceRunsFile, alarmsFile, fetchQuota, log = () => {}, now = Date.now }: HistoryOptions) {
  let worker: Worker | null = null
  let closed = false
  let nextId = 0
  const waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()

  /** Started by the first thing worth keeping, and again by the next one if it ever dies. */
  function thread() {
    if (worker) return worker
    const started = new Worker(new URL('./worker.ts', import.meta.url), { workerData: { file, tz, jobRunsFile, sourceRunsFile, alarmsFile } })
    const gone = (why: string) => {
      if (worker !== started) return
      worker = null
      for (const { reject } of waiting.values()) reject(new Error(why))
      waiting.clear()
    }
    started.on('message', (message) => {
      if (message.log) return log(message.log)
      const call = waiting.get(message.id)
      waiting.delete(message.id)
      if (!waiting.size) started.unref()
      if (message.error) call?.reject(new Error(message.error))
      else call?.resolve(message.result)
    })
    started.on('error', (error) => gone(String(error?.message || error)))
    started.on('exit', () => gone('the history worker stopped'))
    // An idle worker must never be what keeps a process from exiting; one still saving may.
    started.unref()
    worker = started
    return started
  }

  function ask<T = any>(op: string, args?: unknown, transfer: ArrayBuffer[] = []): Promise<T> {
    if (closed) return Promise.reject(new Error('the history is closed'))
    return new Promise((resolve, reject) => {
      const id = nextId += 1
      waiting.set(id, { resolve, reject })
      try {
        const saving = thread()
        saving.ref()
        saving.postMessage({ id, op, args }, transfer)
      } catch (error) { waiting.delete(id); reject(error) }
    })
  }

  // Said when it starts and when it is over, not on every tick between.
  const troubles = new Map<string, string>()
  function note(what: string, trouble: string | null) {
    if (trouble === (troubles.get(what) ?? null)) return
    if (trouble) troubles.set(what, trouble)
    else troubles.delete(what)
    log(trouble ? `analytics history: ${what} not saved: ${trouble}` : `analytics history: ${what} saved again`)
  }
  const keep = (what: string, saved: Promise<unknown>) => saved.then(() => note(what, null), (error) => note(what, String(error?.message || error)))

  let rollUpAt = 0
  let quotaAt = 0
  let ticking: Promise<void> | null = null

  async function saveQuota() {
    const at = now()
    const checkedAt = await ask<number | null>('quotaCheckedAt')
    if (checkedAt && at - checkedAt < QUOTA_EVERY && checkedAt <= at) {
      quotaAt = checkedAt + QUOTA_EVERY
      return
    }
    quotaAt = at + QUOTA_RETRY
    // An hour more than has passed, for a reading the proxy filed late.
    const hours = checkedAt ? Math.min(PROXY_KEEPS_HOURS, Math.max(1, Math.ceil((at - checkedAt) / HOUR)) + 1) : PROXY_KEEPS_HOURS
    const answer = await fetchQuota!(hours)
    if (!answer) return
    await ask('quota', { body: answer.body, files: answer.files, at }, [answer.body])
    quotaAt = at + QUOTA_EVERY
  }

  async function run() {
    const at = now()
    if (at >= rollUpAt) {
      rollUpAt = at + ROLL_UP_EVERY
      await keep('daily totals', ask('rollUp'))
    }
    if (fetchQuota && at >= quotaAt) await keep('quota readings', saveQuota())
  }

  return {
    pageOpen(page: string, client: string) {
      keep('page opens', ask('page', { ts: now(), page, client }))
    },
    alarm(event: { id: string; state: string; at: string; snoozes?: number }) {
      keep('alarm rings', ask('alarm', event))
    },
    /** Called on every job tick; does something every few minutes, and never twice at once. */
    tick(): Promise<void> {
      ticking ??= run().finally(() => { ticking = null })
      return ticking
    },
    read: (kind: HistoryKind, range: { from?: number; to?: number } = {}) => ask('read', { kind, ...range }),
    /** Everything handed over so far is on disk when this resolves. */
    async close() {
      if (closed) return
      if (worker) await ask('read', { kind: 'coverage' }).catch(() => {})
      closed = true
      await worker?.terminate()
    },
  }
}
