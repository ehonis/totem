// Noticing chat.db change, so the Messages tab updates within a second instead
// of on a poll.
//
// SQLite itself says when another process has written: `PRAGMA data_version` on
// a connection kept open moves with every commit. It reads one counter from
// shared memory (microseconds), so it is asked four times a second while a page
// listens, and never otherwise. Watching the files does not work: macOS reports
// a file as changed when it is closed, and Messages keeps chat.db's WAL open for
// hours, so fs.watch said nothing for messages that were already in chat.db.
//
// Once a burst of commits pauses (or a second has passed), one probe asks which
// chats changed since the last: new rows, and rows whose read, delivered, edited
// or unsent date moved (those update an existing row, which a max-ROWID check
// alone would miss).
//
// Listeners get only chat ids, never message text; the client refetches what
// it shows.
//
// Cost: the probe reads MAX(ROWID) from the rowid itself and looks at dates
// only in the newest WINDOW rows (a receipt or an edit on an older message is
// rare, and the page's slow poll still catches it), so it stays a few ms on a
// chat.db with hundreds of thousands of rows.

import { statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const DATE_COLS = ['date_read', 'date_delivered', 'date_edited', 'date_retracted']
const WINDOW = 5000
// A burst that never pauses is still probed this often, in ticks.
const MAX_WAIT_TICKS = 4
// How often, in ticks, to check that chat.db is still the file held open.
const SAME_FILE_TICKS = 20
// Messages writes a row, then what conversation it is in, in separate commits.
// A row with no conversation is asked about again this many times.
const MAX_UNPLACED_PROBES = 8

export function createLive({ file, everyMs = 250, log = () => {} }: { file?: string; everyMs?: number; log?: (line: string) => void } = {}) {
  const listeners = new Set<(event: { chats: any[]; error?: boolean }) => void>()
  let watching = null
  let marks = null
  let unplaced = 0

  function withDb(fn) {
    const db = new DatabaseSync(file, { readOnly: true })
    try { return fn(db) } finally { db.close() }
  }

  // The high-water marks: the newest ROWID, and the newest of each date column
  // among the rows from `from` on.
  function readMarks(db, cols, from) {
    const top = db.prepare('SELECT MAX(ROWID) rowid FROM message')
    top.setReadBigInts(true)
    const rowid = top.get().rowid ?? 0n
    if (!cols.length) return { rowid }
    const st = db.prepare(`SELECT ${cols.map((c) => `MAX(${c}) ${c}`).join(', ')} FROM message WHERE ROWID > ?`)
    st.setReadBigInts(true)
    const r = st.get(from)
    return { rowid, ...Object.fromEntries(cols.map((c) => [c, r[c] ?? 0n])) }
  }

  function probe() {
    return withDb((db) => {
      const have = new Set(db.prepare('PRAGMA table_info(message)').all().map((c) => c.name))
      const cols = DATE_COLS.filter((c) => have.has(c))
      const max = db.prepare('SELECT MAX(ROWID) n FROM message')
      max.setReadBigInts(true)
      const newest = max.get().n ?? 0n
      // The window starts WINDOW rows back, or earlier if more than that arrived.
      let from = newest > BigInt(WINDOW) ? newest - BigInt(WINDOW) : 0n
      if (marks && marks.rowid < from) from = marks.rowid
      const now = readMarks(db, cols, from)
      if (!marks) { marks = now; return [] }
      const conds = ['m.ROWID > ?', ...cols.map((c) => `m.${c} > ?`)]
      // CROSS JOIN fixes the order: walk the window by rowid, then look each row's
      // chat up; left to itself SQLite scans all of chat_message_join first.
      const st = db.prepare(`SELECT DISTINCT cmj.chat_id id FROM message m CROSS JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
        WHERE m.ROWID > ? AND (${conds.join(' OR ')})`)
      st.setReadBigInts(true)
      const ids = st.all(from, marks.rowid, ...cols.map((c) => marks[c] ?? 0n)).map((r) => Number(r.id))
      const loose = db.prepare(`SELECT MIN(m.ROWID) n FROM message m WHERE m.ROWID > ?
        AND NOT EXISTS (SELECT 1 FROM chat_message_join j WHERE j.message_id = m.ROWID)`)
      loose.setReadBigInts(true)
      const first = loose.get(marks.rowid).n
      // Some rows never get a conversation, so this gives up on them.
      unplaced = first !== null && unplaced < MAX_UNPLACED_PROBES ? unplaced + 1 : 0
      marks = unplaced ? { ...now, rowid: first - 1n } : now
      return ids
    })
  }

  function announce() {
    let chats = []
    try { chats = probe() } catch (e) { log(`messages live probe failed: ${e.message}`) }
    if (chats.length) for (const fn of [...listeners]) { try { fn({ chats }) } catch {} }
  }

  function start() {
    if (watching) return
    let db = null
    try {
      db = new DatabaseSync(file, { readOnly: true })
      const st = db.prepare('PRAGMA data_version')
      const version = () => Number(st.get().data_version)
      let last = version()
      let waited = 0
      const ino = statSync(file).ino
      let ticks = 0
      probe()
      const timer = setInterval(() => {
        try {
          if (++ticks % SAME_FILE_TICKS === 0 && statSync(file).ino !== ino) throw new Error('chat.db was replaced')
          const v = version()
          const moved = v !== last
          last = v
          if (moved && ++waited < MAX_WAIT_TICKS) return
          if (!waited && !unplaced) return
          waited = 0
        } catch (e) {
          log(`messages live: ${e.message}`)
          fail()
          return
        }
        announce()
      }, everyMs)
      timer.unref?.()
      watching = { stop: () => { clearInterval(timer); db.close() } }
    } catch (e) {
      log(`messages live unavailable: ${e.message}`)
      try { db?.close() } catch {}
      fail()
    }
  }

  // chat.db stopped answering: tell every listener, so each stream ends and its
  // page falls back on polling and reconnects (which opens it afresh).
  function fail() {
    stop()
    for (const fn of [...listeners]) { try { fn({ chats: [], error: true }) } catch {} }
  }

  function stop() {
    try { watching?.stop() } catch {}
    watching = null
    marks = null
    unplaced = 0
  }

  return {
    // fn({ chats: [id…] }); returns an unsubscribe.
    subscribe(fn) {
      listeners.add(fn)
      start()
      return () => {
        listeners.delete(fn)
        if (!listeners.size) stop()
      }
    },
    watching: () => !!watching,
    probe,
  }
}
