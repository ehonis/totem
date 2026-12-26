// analytics/history/cli.ts — import a saved /api/cliproxy/history answer, or see what is
// kept. docs/analytics.md has the commands. Prints counts only, never a login.
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { createHistoryStore } from './store.ts'

const CHECKOUT = fileURLToPath(new URL('../../', import.meta.url))
const USAGE = `node analytics/history/cli.ts import <history.json> [--apply] [--db <file>]
node analytics/history/cli.ts status [--db <file>]

import  adds a saved /api/cliproxy/history answer to the history. A dry run unless --apply.
status  shows what the history holds.`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { apply: { type: 'boolean', default: false }, db: { type: 'string' }, help: { type: 'boolean', default: false } },
})
const [command, dump] = positionals
const file = resolve(values.db || process.env.ANALYTICS_HISTORY_DB || join(CHECKOUT, 'data', 'analytics-history.db'))
const day = (ms: number | null) => ms ? new Date(ms).toISOString() : 'nothing'

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

if (values.help || !command) {
  console.log(USAGE)
} else if (command === 'status') {
  if (!existsSync(file)) fail(`No history at ${file} yet.`)
  const store = createHistoryStore({ file })
  const count = (table: string) => (store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n
  const { quota, pages, alarms, jobs, sources } = store.coverage()
  console.log(`History: ${file}
  quota readings  ${count('quota_readings')}, ${day(quota.since)} to ${day(quota.until)}, last asked ${day(quota.checkedAt)}
  page opens      ${count('page_opens')}, ${day(pages.since)} to ${day(pages.until)}
  alarm events    ${count('alarm_events')}, ${day(alarms.since)} to ${day(alarms.until)}
  job days        ${count('job_days')}, ${jobs.since ?? 'nothing'} to ${jobs.until ?? 'nothing'}
  source days     ${count('source_days')}, ${sources.since ?? 'nothing'} to ${sources.until ?? 'nothing'}`)
  store.close()
} else if (command === 'import' && dump) {
  let answer: any
  try { answer = JSON.parse(readFileSync(dump, 'utf8')) } catch (error) { fail(`Could not read ${dump}: ${error.message}`) }
  if (!Array.isArray(answer?.samples)) fail(`${dump} is not a saved /api/cliproxy/history answer: it has no samples.`)
  // A dry run makes no file: with none there yet, it counts against an empty history.
  const store = createHistoryStore({ file: values.apply || existsSync(file) ? file : ':memory:' })
  const counts = store.addSamples(answer.samples, { dryRun: !values.apply })
  store.close()
  const times = answer.samples.map((s: any) => s?.t).filter(Number.isFinite)
  const from = times.reduce((a: number, b: number) => Math.min(a, b), Infinity)
  const to = times.reduce((a: number, b: number) => Math.max(a, b), 0)
  console.log(`${values.apply ? 'Imported' : 'Dry run, nothing saved'}: ${file}
  in the file     ${counts.samples} samples, ${counts.readings} readings${times.length ? `, ${day(from)} to ${day(to)}` : ''}
  ${values.apply ? 'added     ' : 'would add '}      ${counts.added}
  ${values.apply ? 'raised    ' : 'would raise'}     ${counts.raised}
  already kept    ${counts.readings - counts.added - counts.raised}
  skipped         ${counts.skipped} samples${values.apply ? '' : '\nRun it again with --apply to save them.'}`)
} else {
  fail(USAGE)
}
