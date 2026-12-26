// analytics/index.ts — the bridge's side of Analytics: one worker thread that keeps the
// reply rollup and works out every section, so neither a chat's save nor a year's chart
// holds up a request. docs/analytics.md.
import { Worker } from 'node:worker_threads'
import type { DateRange } from './range.ts'
import type { Report } from './report.ts'
import { chatRows } from './rollup.ts'
import type { Files } from './sources.ts'

/** A chat saving its reply as it streams is read once per this long. */
const SETTLE = 5_000
const CATCH_UP_EVERY = 10 * 60_000

export interface AnalyticsOptions {
  files: Files
  tz: string
  /** Keep the rollup as chats are saved. Off, it still catches up when a section is asked for. */
  live?: boolean
  /** What a section needs that only the bridge holds, gathered when it is asked for. */
  inputs?: Record<string, (range: DateRange, query: URLSearchParams) => unknown>
  log?: (line: string) => void
  settleMs?: number
}

export function createAnalytics({ files, tz, live = true, inputs = {}, log = () => {}, settleMs = SETTLE }: AnalyticsOptions) {
  let worker: Worker | null = null
  let closed = false
  let nextId = 0
  const waiting = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()

  /** Started by the first thing to do, and again by the next one if it ever dies. */
  function thread() {
    if (worker) return worker
    const started = new Worker(new URL('./worker.ts', import.meta.url), { workerData: { files, tz } })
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
    started.on('exit', () => gone('the analytics worker stopped'))
    // An idle worker never keeps a process from exiting; one still saving may.
    started.unref()
    worker = started
    return started
  }

  function ask<T = any>(op: string, args?: unknown): Promise<T> {
    if (closed) return Promise.reject(new Error('analytics is closed'))
    return new Promise((resolve, reject) => {
      const id = nextId += 1
      waiting.set(id, { resolve, reject })
      try {
        const busy = thread()
        busy.ref()
        busy.postMessage({ id, op, args })
      } catch (error) { waiting.delete(id); reject(error) }
    })
  }

  // Said when it starts and when it is over, not for every chat between.
  let trouble: string | null = null
  function note(problem: string | null) {
    if (problem === trouble) return
    trouble = problem
    log(problem ? `analytics: replies not counted: ${problem}` : 'analytics: replies counted again')
  }
  const keep = (saved: Promise<unknown>) => saved.then(() => note(null), (error) => { if (!closed) note(String(error?.message || error)) })

  // A chat whose reply is streaming is saved every few seconds: read it at once, then once more
  // after the saves that follow.
  const settling = new Map<string, { again: boolean; timer: NodeJS.Timeout }>()
  function chatSaved(id: string) {
    if (!live || closed) return
    const pending = settling.get(id)
    if (pending) { pending.again = true; return }
    const timer = setTimeout(() => {
      const { again } = settling.get(id)!
      settling.delete(id)
      if (again) chatSaved(id)
    }, settleMs)
    timer.unref()
    settling.set(id, { again: false, timer })
    keep(ask('chat', id))
  }

  let caughtUpAt = 0
  return {
    chatSaved,
    /** A chat that is going: what it holds is kept first, since its file is gone. */
    chatDeleted(chat: any) {
      if (!live || closed || !chat?.id) return
      clearTimeout(settling.get(chat.id)?.timer)
      settling.delete(chat.id)
      keep(ask('rows', chatRows(chat)))
    },
    /** Called on every job tick: reads what a restart or a crash missed, now and then. */
    tick(now = Date.now()) {
      if (!live || closed || now - caughtUpAt < CATCH_UP_EVERY) return
      caughtUpAt = now
      return keep(ask('catchUp'))
    },
    async report(section: string, range: DateRange, query = new URLSearchParams()): Promise<Report> {
      return ask('build', { section, range, input: await inputs[section]?.(range, query) })
    },
    async close() {
      if (closed) return
      for (const { timer } of settling.values()) clearTimeout(timer)
      closed = true
      await worker?.terminate()
    },
  }
}

export type Analytics = ReturnType<typeof createAnalytics>
