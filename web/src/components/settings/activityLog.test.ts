import { describe, expect, it } from 'vitest'
import { PAGE, canFold, foldEntries, readLog, readOlder, rowTime, type LogEntry, type LogQuery } from './activityLog'

const START = Date.UTC(2026, 11, 20, 12)
let n = 0
const entry = (over: Partial<LogEntry> = {}): LogEntry => {
  n += 1
  const ts = over.ts ?? START - n * 60_000
  return { id: `e${n}`, ts, iso: new Date(ts).toISOString(), action: 'todo.archive-completed', actor: 'system', status: 'ok', summary: 'Archived 0 completed todos', ...over }
}
const sizes = (entries: LogEntry[]) => foldEntries(entries).map((r) => r.entries.length)
const QUERY: LogQuery = { hours: 24 }

/** The bridge's paging: newest first, `before` an id, `total` for every match. */
const bridge = (all: LogEntry[]) => {
  const asked: any[] = []
  const read = async (p: any) => {
    asked.push(p)
    const at = p.before ? all.findIndex((e) => e.id === p.before) + 1 : 0
    return { entries: all.slice(at, at + p.limit), total: all.length }
  }
  return { asked, read }
}

describe('folding', () => {
  it('gathers the same action, actor and words in a row, and nothing else', () => {
    expect(sizes([entry(), entry(), entry()])).toEqual([3])
    expect(sizes([entry(), entry({ summary: 'Archived 2 completed todos' }), entry()])).toEqual([1, 1, 1])
    expect(sizes([entry(), entry({ actor: 'claude' })])).toEqual([1, 1])
    expect(sizes([entry(), entry({ action: 'todo.update' })])).toEqual([1, 1])
  })

  it('keeps every entry', () => {
    const all = [entry(), entry(), entry({ action: 'habit.log' }), entry()]
    expect(foldEntries(all).flatMap((r) => r.entries)).toEqual(all)
  })

  it.each([
    ['totem_strava_sync', { action: 'strava.sync' }],
    ...['google-calendar__list-events', 'list-events', 'github__get_issue', 'stripe__listRefunds', 'neon__describe_table_schema', 'search_tickets']
      .map((target) => [target, { action: 'connection.call', target, summary: 'totem_call_connection(server, tool, arguments)' }]),
  ] as [string, Partial<LogEntry>][])('folds repeats of a read: %s', (_, over) => {
    expect(sizes([entry(over), entry(over), entry(over)])).toEqual([3])
  })

  // The names the server writes for what spends, deletes, starts an agent or leaves Totem.
  it.each([
    'cliproxy.credit_consume', 'cliproxy.grant_claim', 'cliproxy.refresh_all', 'todo.purge', 'drive.sheet.clear', 'agent.delegate', 'change.pr',
    'home.call_service', 'event.create', 'feed.refresh', 'reminder.create', 'run.stop', 't3.thread.launch', 'todo.update',
    'something.nobody_listed', 'todo.archive-completed.more', 'connection', 'undefined',
  ])('never folds %s', (action) => {
    expect(sizes([entry({ action }), entry({ action })])).toEqual([1, 1])
  })

  it.each([
    'github__add_issue_comment', 'stripe__create_refund', 'stripe__api_write', 'neon__run_sql', 'billing__createAndSendInvoice', 'mail__batchSend',
    'files__bulkDelete', 'createPayment', 'get_or_create', 'helpdesk__getTicketAndClose', 'list_then_purge', 'x__find-and-replace', 'get_x.delete',
    'getHTMLDelete', 'get_v2delete', 'fetch_pay_invoice', 'x__enviar_mensaje', 'gettysend', 'list__delete_all', '',
  ])('never folds a call to another server that may write: %s', (target) => {
    const over = { action: 'connection.call', target, summary: 'totem_call_connection(server, tool, arguments)' }
    expect(sizes([entry(over), entry(over), entry(over)])).toEqual([1, 1, 1])
  })

  it.each([
    ['a failure', { status: 'error' }],
    ['a refusal', { status: 'denied' }],
    ['a send not confirmed', { status: 'uncertain' }],
    ['one that carries an error', { error: 'boom' }],
    ['an approval', { action: 'approval.approve' }],
    ['an accepted proposal', { action: 'inbox.accept' }],
    ['a command', { action: 'command.run' }],
    ['a message', { action: 'apple.message_send' }],
    ['an email', { action: 'gmail.sent' }],
    ['a deletion', { action: 'todo.delete' }],
    ['a send through another server', { action: 'connection.call', target: 'resend__send-email' }],
  ])('never folds %s', (_, over) => {
    expect(canFold(entry(over))).toBe(false)
    expect(sizes([entry(over), entry(over), entry(over)])).toEqual([1, 1, 1])
  })

  it('says the span it covers', () => {
    const [row] = foldEntries([entry({ ts: START }), entry({ ts: START - 3 * 3_600_000 })])
    expect(rowTime(row, 'UTC', START)).toMatch(/^9:00.* – 12:00/)
  })
})

describe('paging', () => {
  it('reads on when a page folds away, and still counts every match', async () => {
    const all = [...Array.from({ length: PAGE + 50 }, () => entry()), ...Array.from({ length: 60 }, (_, i) => entry({ action: 'habit.log', summary: `Habit ${i}` }))]
    const { read, asked } = bridge(all)
    const log = await readLog(read, QUERY, null, START)
    expect(asked.map((p) => p.before)).toEqual([undefined, all[PAGE - 1].id])
    expect(log.total).toBe(all.length)
    expect(log.entries).toEqual(all)
  })

  it('reaches the last entry through Load older', async () => {
    const all = Array.from({ length: PAGE * 2 + 30 }, (_, i) => entry({ action: 'habit.log', summary: `Habit ${i}` }))
    const { read } = bridge(all)
    let log = await readLog(read, QUERY, null, START)
    expect(log.entries).toHaveLength(PAGE)
    for (let i = 0; i < 5 && log.entries.length < log.total; i += 1) log = await readOlder(read, QUERY, log, START)
    expect(log.entries).toEqual(all)
  })

  it('keeps the older pages on a refresh, and drops them when they no longer join up', async () => {
    const all = Array.from({ length: PAGE + 40 }, (_, i) => entry({ action: 'habit.log', summary: `Habit ${i}` }))
    const have = await readOlder(bridge(all).read, QUERY, await readLog(bridge(all).read, QUERY, null, START), START)
    const newer = entry({ ts: START, action: 'habit.log', summary: 'Newest' })
    const refreshed = await readLog(bridge([newer, ...all]).read, QUERY, have, START)
    expect(refreshed.entries).toEqual([newer, ...all])
    const burst = Array.from({ length: PAGE }, (_, i) => entry({ ts: START, action: 'habit.log', summary: `Burst ${i}` }))
    const gap = await readLog(bridge([...burst, ...all]).read, QUERY, have, START)
    expect(gap.entries).toEqual(burst)
  })

  it('stops at what an older bridge can give', async () => {
    const all = Array.from({ length: PAGE + 40 }, () => entry())
    const read = async (p: any) => ({ entries: all.slice(0, p.limit), total: all.length })
    const log = await readLog(read, QUERY, null, START)
    expect(log.entries).toHaveLength(PAGE)
    expect(log.total).toBe(PAGE)
    // A refresh does not promise older ones again.
    expect((await readLog(read, QUERY, log, START)).total).toBe(PAGE)
  })

  it('reads one page on a refresh, however few rows it folds to, and more after a gap', async () => {
    const all = Array.from({ length: PAGE * 8 }, () => entry())
    const { read, asked } = bridge(all)
    const first = await readLog(read, QUERY, null, START)
    expect(asked).toHaveLength(6)
    const newer = entry({ ts: START })
    const next = bridge([newer, ...all])
    const refreshed = await readLog(next.read, QUERY, first, START)
    expect(next.asked).toHaveLength(1)
    expect(refreshed.entries).toEqual([newer, ...first.entries])
    expect(refreshed.total).toBe(all.length + 1)
    const burst = bridge([...Array.from({ length: PAGE + 1 }, () => entry({ ts: START })), ...all])
    await readLog(burst.read, QUERY, refreshed, START)
    expect(burst.asked).toHaveLength(6)
  })

  it('asks for one chain without the window or the filters', async () => {
    const { read, asked } = bridge([entry()])
    await readLog(read, { hours: 1, action: 'todo', status: 'ok', correlationId: 'c1' }, null, START)
    expect(asked[0]).toEqual({ correlationId: 'c1', limit: PAGE })
  })
})
