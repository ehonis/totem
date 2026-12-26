// The activity log as it is read: which entries fold into one row, what a row says, and how
// pages are gathered. One copy for the web and the app: mobile/src/lib/components/settings/
// holds the same bytes (mobile/src/features/settings/paneRoutes.test.ts checks).
//
// Folding only changes what is drawn. Every entry stays in its row and opens on its own.

export interface LogEntry {
  id: string
  ts: number
  iso: string
  action: string
  actor: string
  status: string
  channel?: string
  target?: string
  summary?: string
  why?: string
  detail?: string
  error?: string
  ms?: number
  correlationId?: string
}

export interface LogRow {
  /** The newest entry's id. */
  key: string
  /** Newest first; one entry for a row that is not a fold. */
  entries: LogEntry[]
}

export interface LogQuery {
  /** An action prefix, or several separated by commas. */
  action?: string
  status?: string
  hours: number
  /** One chain of actions; the window and the other filters stand aside for it. */
  correlationId?: string
}

export interface LogPage {
  entries?: unknown[]
  total?: number
  timezone?: string
  owner?: string
}

export interface LogState {
  entries: LogEntry[]
  /** Every match, on this page or not. */
  total: number
  timezone?: string
  owner?: string
}

export const ACTION_FILTERS = [
  { value: '', label: 'Everything' },
  { value: 'inbox', label: 'Inbox' },
  { value: 'command', label: 'Commands' },
  { value: 'approval', label: 'Approvals' },
  // Tasks have been logged as todo.* since the task service took over from task.*.
  { value: 'todo,task', label: 'Tasks' },
  { value: 'event,calendar', label: 'Calendar' },
  { value: 'note', label: 'Notes' },
  { value: 'habit', label: 'Habits' },
  { value: 'connection', label: 'Connections' },
] as const

export const STATUS_FILTERS = [
  { value: '', label: 'Any result' },
  { value: 'ok', label: 'Worked' },
  { value: 'error', label: 'Failed' },
  { value: 'denied', label: 'Blocked' },
  { value: 'uncertain', label: 'Not confirmed' },
] as const

export const WINDOWS = [
  { value: 1, label: '1h', words: 'the last hour' },
  { value: 24, label: '24h', words: 'the last 24 hours' },
  { value: 168, label: '7d', words: 'the last 7 days' },
  { value: 720, label: '30d', words: 'the last 30 days' },
] as const

export const windowWords = (hours: number) => WINDOWS.find((w) => w.value === hours)?.words ?? `the last ${hours} hours`

// ---- what a row says -------------------------------------------------------

/** A word only when the action did not simply work. */
export function statusWord(status: string): string | null {
  if (status === 'ok') return null
  if (status === 'error') return 'Failed'
  if (status === 'denied') return 'Blocked'
  if (status === 'uncertain') return 'Not confirmed'
  if (status === 'skipped') return 'Skipped'
  return status || 'Unknown result'
}

export function statusTone(status: string): 'error' | 'warn' | undefined {
  return status === 'error' ? 'error' : status === 'denied' || status === 'uncertain' ? 'warn' : undefined
}

const ACTORS: Record<string, string> = {
  chatgpt: 'ChatGPT', claude: 'Claude', cursor: 'Grok Build', agent: 'An agent', job: 'A scheduled job', system: 'Totem', unknown: 'Unknown',
}
export const actorWords = (actor: string, owner?: string) => (owner && actor === owner ? 'You' : ACTORS[actor] || actor || 'Unknown')

/** The line a person reads first. */
export const entryWords = (e: LogEntry) => String(e.summary || e.target || e.action || 'Something happened')

// ---- folding ---------------------------------------------------------------

// Only what is known to be quiet folds, and everything else has a row of its own: an action
// nobody has listed here may spend, delete, start an agent or leave Totem. These are the names
// Totem writes for its own upkeep, a changed order and a re-read.
const QUIET_ACTIONS = new Set(['todo.archive-completed', 'todo.t3-thread.snooze-sync', 'todo.reorder', 'strava.sync'])

// A call to another server is quiet when its tool only reads, by its name: a read verb first,
// and no word anywhere that writes or joins two things ("get_or_create"). The log keeps only
// the names of a call's arguments, so two writes that differ would read the same.
const READ_FIRST = /^(get|list|search|read|find|fetch|lookup|describe|count)(_|$)/
const WRITES = /_(create|update|delete|remove|send|set|add|write|post|put|patch|run|rerun|execute|perform|archive|unarchive|publish|move|trash|merge|assign|log|upsert|approve|cancel|restart|rotate|reset|deploy|modify|edit|replace|propose|call|sync|submit|reply|forward|schedule|save|link|unlink|complete|postpone|invite|ask|mark|clear|toggle|trigger|start|stop|close|lock|unlock|ack|acknowledge|purge|resolve|revoke|grant|enable|disable|import|upload|transfer|accept|reject|share|comment|notify|store|dequeue|claim|consume|redeem|pay|charge|refund|buy|order|book|pop|dismiss|snooze|escalate|kill|unsubscribe|subscribe|launch|spawn|steer|interrupt|handoff|dispatch|configure|organize|clone|and|or|then)(_|$)/

function onlyReads(tool: string): boolean {
  const words = tool.slice(tool.indexOf('__') < 0 ? 0 : tool.indexOf('__') + 2)
    .replace(/([a-z])([A-Z0-9])/g, '$1_$2').replace(/([0-9])([A-Za-z])/g, '$1_$2').replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_').toLowerCase()
  return READ_FIRST.test(words) && !WRITES.test(words)
}

/** Whether an entry may sit inside a fold. When in doubt, no. */
export function canFold(e: LogEntry): boolean {
  if ((e.status !== 'ok' && e.status !== 'skipped') || e.error) return false
  const action = String(e.action)
  return action.startsWith('connection.') ? onlyReads(String(e.target || '')) : QUIET_ACTIONS.has(action)
}

const foldKey = (e: LogEntry) => JSON.stringify([e.action, e.actor, e.status, entryWords(e), e.target || ''])

/** Entries, newest first, with runs of the same thing gathered into one row each. */
export function foldEntries(entries: LogEntry[]): LogRow[] {
  const rows: LogRow[] = []
  let last = ''
  for (const e of entries) {
    const key = canFold(e) ? foldKey(e) : ''
    if (key && key === last) rows[rows.length - 1].entries.push(e)
    else rows.push({ key: e.id, entries: [e] })
    last = key
  }
  return rows
}

// ---- times, in Totem's own zone --------------------------------------------

function format(ts: number, options: Intl.DateTimeFormatOptions, tz?: string) {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  try { return d.toLocaleString([], { ...options, timeZone: tz }) } catch { return d.toLocaleString([], options) }
}
const day = (ts: number, tz?: string) => format(ts, { year: 'numeric', month: 'numeric', day: 'numeric' }, tz)
const time = (ts: number, tz?: string) => format(ts, { hour: 'numeric', minute: '2-digit' }, tz)

/** "2:02 PM", or "Dec 21, 2:02 PM" on another day. */
export function entryTime(ts: number, tz?: string, now = Date.now()): string {
  return day(ts, tz) === day(now, tz) ? time(ts, tz) : format(ts, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, tz)
}

/** To the second, for one opened entry. */
export const exactTime = (ts: number, tz?: string) => format(ts, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }, tz)

/** The time of a row, or the span a fold covers. */
export function rowTime(row: LogRow, tz?: string, now = Date.now()): string {
  const newest = row.entries[0].ts
  const oldest = row.entries[row.entries.length - 1].ts
  const to = entryTime(newest, tz, now)
  const from = entryTime(oldest, tz, now)
  if (from === to) return to
  return day(newest, tz) === day(oldest, tz) ? `${from} – ${time(newest, tz)}` : `${from} – ${to}`
}

// ---- gathering pages -------------------------------------------------------

export const PAGE = 200
/** Rows to have on screen before stopping: a page can fold to one. */
const ENOUGH_ROWS = 40
const MAX_PAGES = 5

type Read = (params: Record<string, string | number>) => Promise<LogPage>

const usable = (page: LogPage) => (page.entries || []).filter((e): e is LogEntry => !!e && typeof e === 'object' && typeof (e as LogEntry).id === 'string')

function params(query: LogQuery, now: number, before?: string) {
  return {
    ...(query.correlationId
      ? { correlationId: query.correlationId }
      : { action: query.action || '', status: query.status || '', since: now - query.hours * 3_600_000 }),
    limit: PAGE,
    ...(before ? { before } : {}),
  }
}

async function older(read: Read, query: LogQuery, state: LogState, rows: number, now: number): Promise<LogState> {
  let { entries, total } = state
  for (let page = 0; page < MAX_PAGES && entries.length < total && foldEntries(entries).length < rows; page += 1) {
    const got = await read(params(query, now, entries[entries.length - 1]?.id))
    const known = new Set(entries.map((e) => e.id))
    const fresh = usable(got).filter((e) => !known.has(e.id))
    // Nothing older: a bridge from before paging answers with the newest page again.
    if (!fresh.length) return { ...state, entries, total: entries.length }
    entries = [...entries, ...fresh]
    total = got.total ?? total
  }
  return { ...state, entries, total }
}

/**
 * The newest entries, kept together with what `have` already holds from the same query. A
 * refresh that joins up reads one page: each page is a read of the whole log on the bridge.
 */
export async function readLog(read: Read, query: LogQuery, have: LogState | null = null, now = Date.now()): Promise<LogState> {
  const got = await read(params(query, now))
  const first = usable(got)
  const total = got.total ?? first.length
  const ids = new Set(first.map((e) => e.id))
  // Older pages are kept only when they join up with this one; past a gap they would hide it.
  const joins = !!have?.entries.some((e) => ids.has(e.id))
  const kept = joins ? have!.entries.filter((e) => !ids.has(e.id) && e.ts <= (first[first.length - 1]?.ts ?? 0)) : []
  const entries = [...first, ...kept].slice(0, Math.max(total, first.length))
  const log = { entries, total, timezone: got.timezone, owner: got.owner }
  if (!joins) return older(read, query, log, ENOUGH_ROWS, now)
  // Where the end was already reached it still is, also on a bridge that cannot page.
  return have!.entries.length < have!.total ? log : { ...log, total: entries.length }
}

/** At least `ENOUGH_ROWS` more rows, or the end of the log. */
export function readOlder(read: Read, query: LogQuery, have: LogState, now = Date.now()): Promise<LogState> {
  return older(read, query, have, foldEntries(have.entries).length + ENOUGH_ROWS, now)
}
