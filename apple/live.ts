// Noticing chat.db change, so the Messages tab updates within a second instead
// of on a poll.
//
// Messages writes chat.db through its WAL. Watching the WAL file itself stops
// working when a checkpoint truncates or replaces it, so the directory is
// watched and only chat.db* names count. Every burst of writes (a typing
// indicator, a delivery receipt) is coalesced by a short trailing debounce,
// then one probe asks which chats changed since the last probe: new rows, and
// rows whose read, delivered, edited or unsent date moved (those update an
// existing row, which a max-ROWID check alone would miss).
//
// Listeners get only chat ids, never message text; the client refetches what
// it shows. With no listener nothing is watched.
//
// Cost: the probe reads MAX(ROWID) from the rowid itself and looks at dates
// only in the newest WINDOW rows (a receipt or an edit on an older message is
// rare, and the page's slow poll still catches it), so it stays a few ms on a
// chat.db with hundreds of thousands of rows. `-shm` changes are ignored: our
// own read-only opens write read marks there, and reacting to them would make
// every probe trigger the next.

import { watch } from 'node:fs'
import { dirname, basename } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const DATE_COLS = ['date_read', 'date_delivered', 'date_edited', 'date_retracted']
const WINDOW = 5000

export function createLive({ file, debounceMs = 300, watchFn = watch, log = () => {} }: { file?: string; debounceMs?: number; watchFn?: (...args: any[]) => any; log?: (line: string) => void } = {}) {
  const listeners = new Set<(event: { chats: any[]; error?: boolean }) => void>()
  let watcher = null
  let timer = null
  let marks = null
  let probing = false
  let again = false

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
      marks = now
      return ids
    })
  }

  async function tick() {
    if (probing) { again = true; return }
    probing = true
    try {
      do {
        again = false
        let chats = []
        try { chats = probe() } catch (e) { log(`messages live probe failed: ${e.message}`) }
        if (chats.length) for (const fn of listeners) { try { fn({ chats }) } catch {} }
      } while (again)
    } finally {
      probing = false
    }
  }

  function start() {
    if (watcher) return
    try { probe() } catch (e) { log(`messages live: ${e.message}`) }
    const name = basename(file)
    try {
      watcher = watchFn(dirname(file), { persistent: false }, (_event, changed) => {
        const f = String(changed || '')
        if (changed && (!f.startsWith(name) || f.endsWith('-shm'))) return
        clearTimeout(timer)
        timer = setTimeout(tick, debounceMs)
      })
      watcher.on?.('error', (e) => { log(`messages live watch: ${e.message}`); fail() })
    } catch (e) {
      log(`messages live watch unavailable: ${e.message}`)
      watcher = null
    }
  }

  // The watch died: tell every listener, so each stream ends and its page falls
  // back on polling and reconnects (which starts a fresh watch).
  function fail() {
    stop()
    for (const fn of [...listeners]) { try { fn({ chats: [], error: true }) } catch {} }
  }

  function stop() {
    clearTimeout(timer)
    try { watcher?.close() } catch {}
    watcher = null
    marks = null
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
    watching: () => !!watcher,
    tick,
    probe,
  }
}
