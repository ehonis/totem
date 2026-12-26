// analytics/history/worker.ts — the thread the history store is written on, so its disk
// and JSON work never holds up the bridge. index.ts starts it and is its only caller.
//
// A chart over a long range should be worked out here and sent as its totals: a reply is
// copied to the bridge's thread, and months of raw readings are millions of rows.
import { parentPort, workerData } from 'node:worker_threads'
import { WINDOWS, normalizeHistory } from '../../cliproxy/history.ts'
import { openHistoryStore, type HistoryStore } from './store.ts'

const { file, tz, jobRunsFile, sourceRunsFile, alarmsFile } = workerData
const log = (line: string) => parentPort!.postMessage({ log: line })

let store: HistoryStore | null = null
const history = () => (store ??= openHistoryStore({ file, tz, log }))

/** Each log on its own: one that cannot be read must not keep the others from being counted. */
function rollUp() {
  const failed: string[] = []
  const attempt = (name: string, work: () => unknown) => {
    try { work() } catch (error) { failed.push(`${name}: ${error?.message || error}`) }
  }
  if (jobRunsFile) attempt('job runs', () => history().rollJobRuns(jobRunsFile))
  if (sourceRunsFile) attempt('source runs', () => history().rollSourceRuns(sourceRunsFile))
  if (alarmsFile) attempt('alarm rings', () => history().addLastRings(alarmsFile))
  if (failed.length) throw new Error(failed.join('; '))
}

const operations: Record<string, (args: any) => unknown> = {
  page: (args) => history().addPageOpen(args),
  alarm: (args) => { history().addAlarmEvent(args) },
  rollUp,
  quotaCheckedAt: () => history().quotaCheckedAt(),
  quota: ({ body, files, at }) => {
    const answer = JSON.parse(new TextDecoder().decode(body))
    if (!Array.isArray(answer?.samples)) throw new Error('the proxy sent no list of readings')
    // Without the logins its readings belong to, none can be kept: they are asked for again.
    const known = files.some((login: any) => Object.hasOwn(WINDOWS, login.provider))
    return history().addSamples(normalizeHistory(answer, files, at).samples, { checkedAt: known ? at : null, now: at })
  },
  read: ({ kind, from, to }) => {
    if (kind === 'coverage') return history().coverage()
    if (kind === 'pages') return history().pageOpens({ from, to })
    if (kind === 'alarms') return history().alarmEvents({ from, to })
    if (kind === 'jobs') return history().jobDays({ from, to })
    if (kind === 'sources') return history().sourceDays({ from, to })
    throw new Error(`unknown history: ${kind}`)
  },
}

parentPort!.on('message', ({ id, op, args }) => {
  try {
    parentPort!.postMessage({ id, result: operations[op](args) })
  } catch (error) {
    parentPort!.postMessage({ id, error: String(error?.message || error) })
  }
})
