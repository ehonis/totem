// analytics/history/store.ts — the history Totem's own logs forget.
//
// CLIProxy keeps 21 days of quota readings, the job log its last 2,000 lines, the source
// log 30 days, and an alarm only its latest ring. This SQLite file keeps them past that,
// beside the pages opened, for the Analytics page. docs/analytics.md says what is kept
// and how large each part grows.
//
// Everything here is synchronous. The bridge never calls it on its own thread: worker.ts
// does. cli.ts is a process of its own on the same file (WAL lets both have it open).
//
// Every write is one transaction, and every write may be repeated: a reading, a ring or a
// day's total lands once however often its source is read, in whatever order.
import { createHash } from 'node:crypto'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { WINDOWS } from '../../cliproxy/history.ts'
import { todayKey } from '../../dates/day-keys.ts'

/** Page opens past this many drop the oldest. */
export const MAX_PAGE_OPENS = 200_000
// The owner's snooze or dismiss is announced twice: when Totem sends it, and when Home
// Assistant confirms it. "Stop every alarm" is announced after Home Assistant's answer but
// carries the time it was asked for, so the two can arrive in either order.
const REPEAT_MS = 10 * 60_000
const EARLIEST = Date.UTC(2020, 0, 1)
const QUARTER_HOUR = 15 * 60_000

/** One reading of a login's limits, as `/api/cliproxy/history` serves it. */
export interface QuotaSample {
  t: number
  accountId: string
  provider: string
  source: string
  windows: Record<string, { used: number; resetAtMs: number | null; windowMinutes: number | null }>
}

export interface Range { from?: number; to?: number }

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= EARLIEST
const timeOrNull = (v: unknown) => isTime(v) ? v : null
const elapsed = (ms: unknown) => typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0

export function createHistoryStore({ file, tz }: { file: string; tz?: string }, beforeClose?: (error: any) => void) {
  if (file !== ':memory:') {
    mkdirSync(dirname(file), { recursive: true })
    // Private from its first byte; SQLite gives the -wal and -shm files the same mode.
    closeSync(openSync(file, 'a', 0o600))
  }
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL')
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS quota_series (
        id INTEGER PRIMARY KEY,
        account TEXT NOT NULL,
        window_id TEXT NOT NULL,
        UNIQUE (account, window_id)
      );
      CREATE TABLE IF NOT EXISTS quota_readings (
        series INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        used REAL NOT NULL,
        reset_at INTEGER,
        minutes INTEGER,
        active INTEGER NOT NULL,
        PRIMARY KEY (series, ts)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS page_opens (id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, page TEXT NOT NULL, client TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS alarm_events (
        alarm TEXT NOT NULL,
        ts INTEGER NOT NULL,
        state TEXT NOT NULL,
        snoozes INTEGER NOT NULL,
        PRIMARY KEY (alarm, ts, state)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS job_days (
        day TEXT NOT NULL,
        job TEXT NOT NULL,
        status TEXT NOT NULL,
        runs INTEGER NOT NULL,
        ms INTEGER NOT NULL,
        PRIMARY KEY (day, job, status)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS source_days (
        day TEXT NOT NULL,
        source TEXT NOT NULL,
        ok INTEGER NOT NULL,
        failed INTEGER NOT NULL,
        ms INTEGER NOT NULL,
        rows INTEGER NOT NULL,
        PRIMARY KEY (day, source)
      ) WITHOUT ROWID;
      PRAGMA user_version = 1;
    `)
  } catch (error) {
    try { beforeClose?.(error) } finally { try { db.close() } catch {} }
    throw error
  }

  function transaction<T>(work: () => T): T {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      try { db.exec('ROLLBACK') } catch {}
      throw error
    }
  }

  const readMeta = db.prepare('SELECT value FROM meta WHERE key = ?')
  const writeMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
  const meta = (key: string) => {
    const row = readMeta.get(key) as { value: string } | undefined
    return row ? JSON.parse(row.value) : null
  }
  const setMeta = (key: string, value: unknown) => { writeMeta.run(key, JSON.stringify(value)) }

  // The owner's local day. Zones only change offset on a quarter hour, so one lookup serves each.
  let quarter = -1
  let quarterDay = ''
  function dayOf(ms: number) {
    const slot = Math.floor(ms / QUARTER_HOUR)
    if (slot !== quarter) {
      quarterDay = todayKey(ms, tz)
      quarter = slot
    }
    return quarterDay
  }

  // ---- quota readings ----------------------------------------------------------------

  const findSeries = db.prepare('SELECT id FROM quota_series WHERE account = ? AND window_id = ?')
  const addSeries = db.prepare('INSERT INTO quota_series (account, window_id) VALUES (?, ?)')
  const addReading = db.prepare('INSERT OR IGNORE INTO quota_readings (series, ts, used, reset_at, minutes, active) VALUES (?, ?, ?, ?, ?, ?)')
  // Two readings of one limit at one moment: the same one wins whichever came first, the higher.
  const raiseReading = db.prepare(`
    UPDATE quota_readings SET used = :used, reset_at = :reset, minutes = :minutes, active = :active
    WHERE series = :series AND ts = :ts
      AND (:used, ifnull(:reset, 0), ifnull(:minutes, 0), :active) > (used, ifnull(reset_at, 0), ifnull(minutes, 0), active)`)

  /**
   * Keep these readings; ones already kept change nothing. `checkedAt`, the time the proxy
   * was asked, is saved in the same transaction, so a restart half way asks for them again.
   * `dryRun` counts and then undoes it.
   */
  function addSamples(samples: unknown[], { checkedAt = null, now = Date.now(), dryRun = false }: { checkedAt?: number | null; now?: number; dryRun?: boolean } = {}) {
    const counts = { samples: 0, readings: 0, added: 0, raised: 0, skipped: 0 }
    const seriesIds = new Map<string, number>()
    const seriesId = (account: string, window: string) => {
      const key = `${account}\n${window}`
      let id = seriesIds.get(key)
      if (id === undefined) {
        const row = findSeries.get(account, window) as { id: number } | undefined
        id = row ? row.id : Number(addSeries.run(account, window).lastInsertRowid)
        seriesIds.set(key, id)
      }
      return id
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const sample of samples as QuotaSample[]) {
        counts.samples += 1
        const match = /^([a-z]+):proxy:.{1,300}$/.exec(String(sample?.accountId))
        const known = match && Object.hasOwn(WINDOWS, match[1]) ? WINDOWS[match[1]] : null
        if (!known || !isTime(sample.t) || sample.t > now || !sample.windows || typeof sample.windows !== 'object') {
          counts.skipped += 1
          continue
        }
        for (const window of known) {
          const reading = sample.windows[window]
          if (!reading || typeof reading.used !== 'number' || !(reading.used >= 0 && reading.used <= 100)) continue
          counts.readings += 1
          const row = {
            series: seriesId(sample.accountId, window),
            ts: sample.t,
            used: reading.used,
            reset: timeOrNull(reading.resetAtMs),
            minutes: elapsed(reading.windowMinutes) || null,
            active: sample.source === 'active' ? 1 : 0,
          }
          if (addReading.run(row.series, row.ts, row.used, row.reset, row.minutes, row.active).changes) counts.added += 1
          else if (raiseReading.run(row).changes) counts.raised += 1
        }
      }
      if (checkedAt !== null) setMeta('quotaCheckedAt', checkedAt)
      db.exec(dryRun ? 'ROLLBACK' : 'COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch {}
      throw error
    }
    return counts
  }

  /** The readings between two times, oldest first, in the shape `/api/cliproxy/history` serves. */
  function quotaSamples({ from = 0, to = Number.MAX_SAFE_INTEGER }: Range = {}): QuotaSample[] {
    const samples = new Map<string, QuotaSample>()
    const rows = db.prepare(`
      SELECT s.account, s.window_id AS window, r.ts, r.used, r.reset_at AS reset, r.minutes, r.active
      FROM quota_series s JOIN quota_readings r ON r.series = s.id
      WHERE r.ts BETWEEN ? AND ?`).iterate(from, to) as Iterable<any>
    for (const row of rows) {
      const key = `${row.ts}\n${row.account}`
      let sample = samples.get(key)
      if (!sample) {
        sample = { t: row.ts, accountId: row.account, provider: row.account.split(':')[0], source: row.active ? 'active' : 'passive', windows: {} }
        samples.set(key, sample)
      }
      sample.windows[row.window] = { used: row.used, resetAtMs: row.reset, windowMinutes: row.minutes }
    }
    return [...samples.values()].sort((a, b) => a.t - b.t)
  }

  // ---- pages and alarms --------------------------------------------------------------

  const insertPage = db.prepare('INSERT INTO page_opens (ts, page, client) VALUES (?, ?, ?)')
  const trimPages = db.prepare('DELETE FROM page_opens WHERE id <= ?')

  function addPageOpen({ ts, page, client }: { ts: number; page: string; client: string }, keep = MAX_PAGE_OPENS) {
    transaction(() => {
      const { lastInsertRowid } = insertPage.run(ts, page, client)
      trimPages.run(Number(lastInsertRowid) - keep)
    })
  }

  const insertAlarm = db.prepare('INSERT OR IGNORE INTO alarm_events (alarm, ts, state, snoozes) VALUES (?, ?, ?, ?)')
  const alarmBefore = db.prepare('SELECT state, ts FROM alarm_events WHERE alarm = ? AND ts <= ? ORDER BY ts DESC LIMIT 1')
  const alarmAfter = db.prepare('SELECT state, ts FROM alarm_events WHERE alarm = ? AND ts > ? ORDER BY ts LIMIT 1')

  /** One thing an alarm did (ringing, snoozed, dismissed, backup, missed), as its engine announced it. */
  function addAlarmEvent({ id, state, at, snoozes }: { id: string; state: string; at: string | number; snoozes?: number }) {
    const ts = typeof at === 'number' ? at : Date.parse(at)
    if (!id || !state || !isTime(ts)) return false
    if (state === 'snoozed' || state === 'dismissed') {
      const beside = [alarmBefore.get(id, ts), alarmAfter.get(id, ts)] as ({ state: string; ts: number } | undefined)[]
      if (beside.some((event) => event?.state === state && Math.abs(ts - event.ts) < REPEAT_MS)) return false
    }
    return insertAlarm.run(id, ts, state, elapsed(snoozes)).changes > 0
  }

  /** The last ring each alarm still holds: rings from before this store, or lost to a restart. */
  function addLastRings(file: string) {
    if (!existsSync(file)) return 0
    const rings = JSON.parse(readFileSync(file, 'utf8'))?.rings || {}
    let added = 0
    for (const [id, ring] of Object.entries<any>(rings)) {
      if (addAlarmEvent({ id, state: 'ringing', at: Number(ring?.haRangAt) })) added += 1
    }
    return added
  }

  // ---- daily totals of the logs that trim themselves ---------------------------------

  const addJobDay = db.prepare(`
    INSERT INTO job_days (day, job, status, runs, ms) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT (day, job, status) DO UPDATE SET runs = runs + 1, ms = ms + excluded.ms`)
  const digest = (line: string) => createHash('sha256').update(line).digest('hex')

  /**
   * Add the job runs logged since the last call to their days' totals. The log is trimmed
   * from the front, so the place reached is remembered as the last line itself; if that
   * line is gone, runs later than it are the new ones.
   */
  function rollJobRuns(file: string) {
    if (!existsSync(file)) return 0
    const raw = readFileSync(file, 'utf8')
    // A line still being written has no newline yet: it is counted next time.
    const lines = raw.slice(0, raw.lastIndexOf('\n') + 1).split('\n').filter(Boolean)
    if (!lines.length) return 0
    const cursor = meta('jobRuns') as { line: string; ts: number } | null
    let start = 0
    if (cursor) for (let i = lines.length - 1; i >= 0 && !start; i -= 1) if (digest(lines[i]) === cursor.line) start = i + 1
    const lost = cursor && !start
    let added = 0
    let ts = cursor?.ts || 0
    transaction(() => {
      for (const line of lines.slice(start)) {
        let run
        try { run = JSON.parse(line) } catch { continue }
        if (!run?.jobId || !isTime(run.ts) || (lost && run.ts <= cursor.ts)) continue
        ts = Math.max(ts, run.ts)
        addJobDay.run(dayOf(timeOrNull(run.startedAt) ?? run.ts), String(run.jobId), String(run.status || 'unknown'), elapsed(run.ms))
        added += 1
      }
      setMeta('jobRuns', { line: digest(lines[lines.length - 1]), ts })
    })
    return added
  }

  const addSourceDay = db.prepare(`
    INSERT INTO source_days (day, source, ok, failed, ms, rows) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (day, source) DO UPDATE SET
      ok = ok + excluded.ok, failed = failed + excluded.failed, ms = ms + excluded.ms, rows = rows + excluded.rows`)

  /** The same for the source log, whose ids only grow; ids that went back mean a new log. */
  function rollSourceRuns(file: string) {
    if (!existsSync(file)) return 0
    const cursor = meta('sourceRuns') as { id: number; finishedAt: string } | null
    const source = new DatabaseSync(file, { readOnly: true })
    let runs: any[]
    try {
      source.exec('PRAGMA busy_timeout = 2000')
      const newest = source.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'source_runs'").get() as { seq: number } | undefined
      if (!newest) return 0
      const restarted = cursor && newest.seq < cursor.id
      runs = source.prepare(`SELECT id, source, started_at, finished_at, ok, rows FROM source_runs WHERE ${restarted ? 'finished_at' : 'id'} > ? ORDER BY id`)
        .all(restarted ? cursor.finishedAt : cursor?.id || 0)
    } finally {
      source.close()
    }
    if (!runs.length) return 0
    transaction(() => {
      for (const run of runs) {
        const started = Date.parse(run.started_at)
        if (!isTime(started)) continue
        addSourceDay.run(dayOf(started), run.source, run.ok ? 1 : 0, run.ok ? 0 : 1, elapsed(Date.parse(run.finished_at) - started), run.rows || 0)
      }
      const last = runs[runs.length - 1]
      setMeta('sourceRuns', { id: last.id, finishedAt: last.finished_at })
    })
    return runs.length
  }

  // ---- reading -----------------------------------------------------------------------

  const between = ({ from = 0, to = Number.MAX_SAFE_INTEGER }: Range): [number, number] => [from, to]
  const daysBetween = ({ from, to }: Range): [string, string] => [from ? dayOf(from) : '', to ? dayOf(to) : '9999']

  /** Per kind, the first and last thing kept (times, or day keys for totals): null means nothing was recorded. */
  function coverage() {
    const one = (sql: string) => {
      const row = db.prepare(sql).get() as { since: any; until: any }
      return { since: row.since, until: row.until }
    }
    return {
      quota: { ...one(`SELECT min(since) AS since, max(until) AS until FROM (SELECT
        (SELECT min(ts) FROM quota_readings WHERE series = s.id) AS since,
        (SELECT max(ts) FROM quota_readings WHERE series = s.id) AS until FROM quota_series s)`), checkedAt: meta('quotaCheckedAt') as number | null },
      pages: one('SELECT min(ts) AS since, max(ts) AS until FROM page_opens'),
      alarms: one('SELECT min(ts) AS since, max(ts) AS until FROM alarm_events'),
      jobs: one('SELECT min(day) AS since, max(day) AS until FROM job_days'),
      sources: one('SELECT min(day) AS since, max(day) AS until FROM source_days'),
    }
  }

  return {
    db,
    addSamples,
    quotaSamples,
    quotaCheckedAt: () => meta('quotaCheckedAt') as number | null,
    addPageOpen,
    pageOpens: (range: Range = {}) => db.prepare('SELECT ts, page, client FROM page_opens WHERE ts BETWEEN ? AND ? ORDER BY id').all(...between(range)) as any[],
    addAlarmEvent,
    addLastRings,
    alarmEvents: (range: Range = {}) => db.prepare('SELECT alarm, ts, state, snoozes FROM alarm_events WHERE ts BETWEEN ? AND ? ORDER BY ts').all(...between(range)) as any[],
    rollJobRuns,
    jobDays: (range: Range = {}) => db.prepare('SELECT day, job, status, runs, ms FROM job_days WHERE day BETWEEN ? AND ? ORDER BY day, job, status').all(...daysBetween(range)) as any[],
    rollSourceRuns,
    sourceDays: (range: Range = {}) => db.prepare('SELECT day, source, ok, failed, ms, rows FROM source_days WHERE day BETWEEN ? AND ? ORDER BY day, source').all(...daysBetween(range)) as any[],
    coverage,
    close: () => db.close(),
  }
}

export type HistoryStore = ReturnType<typeof createHistoryStore>

/** Open the store; a file SQLite cannot open is kept beside it, with its log, and a new one started. */
export function openHistoryStore(options: { file: string; tz?: string; log?: (line: string) => void }): HistoryStore {
  let aside = ''
  try {
    return createHistoryStore(options, (error) => {
      if (!/not a database|malformed|corrupt/i.test(String(error?.message))) return
      // While it is still open: closing it would fold the -wal into the damaged file and delete
      // it. The file itself goes last, so one stopped half way is still found damaged next time.
      const name = `${options.file}.corrupt-${Date.now()}`
      for (const part of ['-wal', '-shm', '']) {
        if (!existsSync(`${options.file}${part}`)) continue
        chmodSync(`${options.file}${part}`, 0o600)
        renameSync(`${options.file}${part}`, `${name}${part}`)
      }
      aside = name
    })
  } catch (error) {
    if (!aside) throw error
    options.log?.(`the analytics history could not be read (${error.message}); moved to ${aside} and started a new one`)
    return createHistoryStore(options)
  }
}
