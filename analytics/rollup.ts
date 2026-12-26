// analytics/rollup.ts — one row per chat reply, so no request reads every chat.
//
// Chats are one JSON file each, tens of megabytes together. This keeps what the
// Analytics sections need from them in its own SQLite file: when a reply was, on which
// account and model, its figures, and how many tool calls it made to which app; and when
// the owner sent a message. No text, title or path is kept.
//
// Figures are kept as the chat holds them and put right as they are read
// (chat/stats.ts correctReplies), so a better rule reaches every row without a rebuild.
// A row outlives its reply: ghost chats go at midnight and the Voice chat keeps 30 days,
// and a day's totals must not shrink when they do. docs/analytics.md → The reply rollup.
//
// Synchronous, and only ever on the analytics worker's thread (worker.ts).
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { correctReplies } from '../chat/stats.ts'

/** What a reply was for: a chat turn, a totem's posted run, the Voice chat, a wake, or `/compact`. */
export type ReplyKind = 'chat' | 'run' | 'voice' | 'wake' | 'compact'

export interface ChatRows {
  chat: string
  project: string | null
  kind: string
  replies: any[]
  prompts: { id: string; at: number }[]
}

const FIGURES = ['ttftMs', 'input', 'cached', 'output', 'reasoning', 'apiMs', 'costUsd', 'costTotalUsd', 'apiTotalMs', 'tps'] as const
const figure = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
const time = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0
const text = (v: unknown, max = 160) => typeof v === 'string' && v ? v.slice(0, max) : null

/** What the rollup keeps of a chat, from its file as saved. Reads it only. */
export function chatRows(thread: any): ChatRows {
  const messages: any[] = Array.isArray(thread?.messages) ? thread.messages : []
  const voice = thread?.kind === 'voice'
  const rows: ChatRows = { chat: String(thread.id), project: text(thread.projectId, 64), kind: voice ? 'voice' : text(thread.kind, 20) || 'regular', replies: [], prompts: [] }
  let asked: any = null
  for (const [i, m] of messages.entries()) {
    if (!m || typeof m !== 'object') continue
    const id = text(m.id) || `msg-${i}`
    const at = time(m.createdAt)
    const parts: any[] = Array.isArray(m.parts) ? m.parts : []
    if (m.role === 'user') {
      asked = m
      // Not his words: a compaction, a finished wait, an inbox card's outcome, and the
      // message an agent opened the chat with (chat/thread-tools.ts posts it beside its own).
      const opened = thread.sourceKey && i === 1 && messages[0]?.role === 'assistant' && Math.abs(at - time(messages[0].createdAt)) < 10_000
      if (!voice && !m.command && !m.wake && !m.inbox && !opened) rows.prompts.push({ id, at })
      continue
    }
    if (m.role !== 'assistant') continue
    for (const p of parts) if (p?.type === 'steer' && !voice) rows.prompts.push({ id: `${id}/${text(p.id, 64) || 'steer'}`, at: time(p.createdAt) || at })
    if (m.status === 'streaming') continue
    const tools = new Map<string, { calls: number; failed: number }>()
    for (const p of parts) {
      if (p?.type !== 'tool' || !p.server) continue
      const app = String(p.server).slice(0, 80)
      const seen = tools.get(app) || { calls: 0, failed: 0 }
      seen.calls += 1
      if (p.status === 'error') seen.failed += 1
      tools.set(app, seen)
    }
    const kind: ReplyKind = m.run ? 'run' : voice ? 'voice' : asked?.command === 'compact' ? 'compact' : asked?.wake ? 'wake' : 'chat'
    rows.replies.push({
      id, at, kind,
      provider: text(m.provider, 80), host: text(m.host, 64), model: text(m.model, 120),
      status: text(m.status, 20) || 'done',
      ms: figure(m.durationMs) || null,
      // Claude ended more than once in it: its saved figures may be several totals added up.
      several: parts.some((p) => p?.type === 'steer' || (p?.type === 'tool' && p.agent)) ? 1 : 0,
      stats: Object.fromEntries(FIGURES.map((k) => [k, figure(m.stats?.[k])])),
      tools: [...tools].map(([app, t]) => ({ app, ...t })),
    })
  }
  return rows
}

function createRollup(file: string, beforeClose?: (error: any) => void) {
  if (file !== ':memory:') {
    mkdirSync(dirname(file), { recursive: true })
    closeSync(openSync(file, 'a', 0o600))
  }
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL')
    db.exec(`
      CREATE TABLE IF NOT EXISTS chats (
        chat TEXT PRIMARY KEY, project TEXT, kind TEXT NOT NULL,
        mtime REAL, size INTEGER
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS replies (
        chat TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, seq INTEGER NOT NULL,
        kind TEXT NOT NULL, provider TEXT, host TEXT, model TEXT, status TEXT NOT NULL, ms INTEGER, several INTEGER NOT NULL,
        ${FIGURES.map((k) => `${k} REAL`).join(', ')},
        PRIMARY KEY (chat, id)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS reply_tools (
        chat TEXT NOT NULL, id TEXT NOT NULL, app TEXT NOT NULL, calls INTEGER NOT NULL, failed INTEGER NOT NULL,
        PRIMARY KEY (chat, id, app)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS prompts (
        chat TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (chat, id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS prompts_at ON prompts (at);
      PRAGMA user_version = 1;
    `)
  } catch (error) {
    try { beforeClose?.(error) } finally { try { db.close() } catch {} }
    throw error
  }

  const saveChat = db.prepare(`INSERT INTO chats (chat, project, kind, mtime, size) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (chat) DO UPDATE SET project = excluded.project, kind = excluded.kind, mtime = excluded.mtime, size = excluded.size`)
  const columns = ['chat', 'id', 'at', 'seq', 'kind', 'provider', 'host', 'model', 'status', 'ms', 'several', ...FIGURES]
  const saveReply = db.prepare(`INSERT INTO replies (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
    ON CONFLICT (chat, id) DO UPDATE SET ${columns.slice(2).map((c) => `${c} = excluded.${c}`).join(', ')}`)
  const saveTools = db.prepare(`INSERT INTO reply_tools (chat, id, app, calls, failed) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (chat, id, app) DO UPDATE SET calls = excluded.calls, failed = excluded.failed`)
  const savePrompt = db.prepare('INSERT INTO prompts (chat, id, at) VALUES (?, ?, ?) ON CONFLICT (chat, id) DO UPDATE SET at = excluded.at')
  const seen = db.prepare('SELECT mtime, size FROM chats WHERE chat = ?')

  /** Keep a chat's rows. Saving them again changes nothing; ones it no longer has stay. */
  function save(rows: ChatRows, stamp: { mtime: number; size: number } | null = null) {
    db.exec('BEGIN IMMEDIATE')
    try {
      saveChat.run(rows.chat, rows.project, rows.kind, stamp?.mtime ?? null, stamp?.size ?? null)
      for (const [seq, r] of rows.replies.entries()) {
        saveReply.run(rows.chat, r.id, r.at, seq, r.kind, r.provider, r.host, r.model, r.status, r.ms === null ? null : Math.round(r.ms), r.several, ...FIGURES.map((k) => r.stats[k]))
        for (const t of r.tools) saveTools.run(rows.chat, r.id, t.app, t.calls, t.failed)
      }
      for (const p of rows.prompts) savePrompt.run(rows.chat, p.id, p.at)
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch {}
      throw error
    }
  }

  /** Read one chat's file if it changed since it was last read. False when it did not, or does not read. */
  function readChat(dir: string, chat: string) {
    const path = join(dir, `${chat}.json`)
    let stamp: { mtime: number; size: number }
    try { const st = statSync(path); stamp = { mtime: st.mtimeMs, size: st.size } } catch { return false }
    const had = seen.get(chat) as { mtime: number | null; size: number | null } | undefined
    if (had && had.mtime === stamp.mtime && had.size === stamp.size) return false
    let thread: any
    try { thread = JSON.parse(readFileSync(path, 'utf8')) } catch { return false }
    if (thread?.id !== chat) return false
    save(chatRows(thread), stamp)
    return true
  }

  /** The chats there are files for. */
  function chats(dir: string) {
    try { return readdirSync(dir).filter((n) => /^[A-Za-z0-9_-]{1,128}\.json$/.test(n)).map((n) => n.slice(0, -5)) } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
  }

  /**
   * Every reply that has a time, each with its own figures. The whole of a chat is read
   * even for one day of it: what a reply cost is what its session's total rose by.
   */
  function replies(from = 0, to = Number.MAX_SAFE_INTEGER) {
    const out: any[] = []
    let chat = ''
    let rows: any[] = []
    const flush = () => {
      for (const r of correctReplies(rows)) if (r.at >= from && r.at <= to && r.at > 0) out.push(r)
      rows = []
    }
    const all = db.prepare(`SELECT r.*, c.project FROM replies r JOIN chats c ON c.chat = r.chat
      WHERE r.chat IN (SELECT chat FROM replies WHERE at BETWEEN ? AND ?) ORDER BY r.chat, r.at, r.seq`)
    for (const row of all.iterate(from, to) as Iterable<any>) {
      if (row.chat !== chat) { flush(); chat = row.chat }
      const stats: Record<string, number> = {}
      for (const k of FIGURES) if (row[k] !== null) stats[k] = row[k]
      rows.push({
        role: 'assistant', chat, id: row.id, at: row.at, project: row.project, kind: row.kind, provider: row.provider, host: row.host, model: row.model,
        status: row.status, ms: row.ms, stats, parts: row.several ? [{ type: 'steer' }] : [],
      })
    }
    flush()
    return out
  }

  return {
    save, readChat, chats, replies,
    prompts: (from = 0, to = Number.MAX_SAFE_INTEGER) => db.prepare(`SELECT p.at, p.chat, c.project, c.kind FROM prompts p JOIN chats c ON c.chat = p.chat
      WHERE p.at BETWEEN max(?, 1) AND ? ORDER BY p.at`).all(from, to) as { at: number; chat: string; project: string | null; kind: string }[],
    tools: (from = 0, to = Number.MAX_SAFE_INTEGER) => db.prepare(`SELECT r.at, t.app, t.calls, t.failed FROM reply_tools t JOIN replies r ON r.chat = t.chat AND r.id = t.id
      WHERE r.at BETWEEN max(?, 1) AND ?`).all(from, to) as { at: number; app: string; calls: number; failed: number }[],
    /** The time of the first of something: 'prompts', or 'replies' that satisfy a condition. */
    first(what: 'prompts' | 'replies' | 'duration' | 'cost' | 'tokens' | 'tools') {
      const sql = {
        prompts: 'SELECT min(at) AS at FROM prompts WHERE at > 0',
        replies: 'SELECT min(at) AS at FROM replies WHERE at > 0',
        duration: 'SELECT min(at) AS at FROM replies WHERE at > 0 AND ms IS NOT NULL',
        cost: 'SELECT min(at) AS at FROM replies WHERE at > 0 AND (costUsd IS NOT NULL OR costTotalUsd IS NOT NULL)',
        tokens: 'SELECT min(at) AS at FROM replies WHERE at > 0 AND output IS NOT NULL',
        tools: 'SELECT min(r.at) AS at FROM reply_tools t JOIN replies r ON r.chat = t.chat AND r.id = t.id WHERE r.at > 0',
      }[what]
      return (db.prepare(sql).get() as { at: number | null }).at
    },
    close: () => db.close(),
  }
}

export type Rollup = ReturnType<typeof createRollup>

/** Open the rollup; a file SQLite cannot read is kept beside it and a new one built from the chats. */
export function openRollup(file: string, log: (line: string) => void = () => {}): Rollup {
  let aside = ''
  try {
    return createRollup(file, (error) => {
      if (!/not a database|malformed|corrupt/i.test(String(error?.message))) return
      const name = `${file}.corrupt-${Date.now()}`
      for (const part of ['-wal', '-shm', '']) {
        if (!existsSync(`${file}${part}`)) continue
        chmodSync(`${file}${part}`, 0o600)
        renameSync(`${file}${part}`, `${name}${part}`)
      }
      aside = name
    })
  } catch (error) {
    if (!aside) throw error
    log(`the reply rollup could not be read (${error.message}); moved to ${aside} and building a new one`)
    return createRollup(file)
  }
}
