// What Totem remembers about Messages that chat.db cannot: which messages the
// owner has seen here, chats he marked unread, and his pinned chats.
//
// Reading a chat in Totem never marks it read on the Mac, since that would send a
// read receipt (he sends one himself: react.ts). It records "seen up to message N", and the
// unread count leaves out what he has seen. Read on his phone, chat.db's own
// is_read flips too, and the two agree. Kept in one small 0600 JSON file under
// data/, keyed by chat guid (ROWIDs are reused if Messages rebuilds its store).

import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const MAX_PINS = 9

export function createMessagesState({ file }: { file?: string | null }) {
  let state = null

  function load() {
    if (state) return state
    state = { seen: {}, markedUnread: {}, pins: [] }
    if (file && existsSync(file)) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8'))
        if (raw && typeof raw === 'object') {
          for (const [k, v] of Object.entries(raw.seen || {})) if (Number.isSafeInteger(v) && (v as number) > 0) state.seen[k] = v
          for (const [k, v] of Object.entries(raw.markedUnread || {})) if (v === true) state.markedUnread[k] = true
          if (Array.isArray(raw.pins)) state.pins = raw.pins.filter((p) => typeof p === 'string').slice(0, MAX_PINS)
        }
      } catch {}
    }
    return state
  }

  function save() {
    if (!file) return
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
    renameSync(tmp, file)
  }

  return {
    seenThrough: (guid) => load().seen[guid] || 0,
    isMarkedUnread: (guid) => !!load().markedUnread[guid],
    pins: () => [...load().pins],
    // Opening a chat: everything up to `rowid` is seen, and a manual "unread" mark goes.
    markSeen(guid, rowid) {
      const s = load()
      const n = Number(rowid)
      let changed = false
      if (Number.isSafeInteger(n) && n > (s.seen[guid] || 0)) { s.seen[guid] = n; changed = true }
      if (s.markedUnread[guid]) { delete s.markedUnread[guid]; changed = true }
      if (changed) save()
    },
    markUnread(guid, on = true) {
      const s = load()
      if (on) s.markedUnread[guid] = true
      else delete s.markedUnread[guid]
      save()
    },
    setPinned(guid, on) {
      const s = load()
      s.pins = s.pins.filter((p) => p !== guid)
      if (on) {
        if (s.pins.length >= MAX_PINS) throw Object.assign(new Error(`At most ${MAX_PINS} pinned conversations`), { status: 400 })
        s.pins.push(guid)
      }
      save()
      return [...s.pins]
    },
  }
}
