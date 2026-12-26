// data/feed.db: the Feed's own SQLite file (node:sqlite, WAL, foreign keys), with
// ordered migrations recorded in schema_migrations the way todos/db.ts records its
// own. Its own file rather than tables in the task database: the Feed is a separate
// feature that is off on a fresh install, and dropping the file resets it whole.
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import * as initialMigration from './migrations/001-initial.ts'
import * as extrasWrappedMigration from './migrations/003-extras-wrapped.ts'
import * as tasteMigration from './migrations/004-taste.ts'
import * as deckMigration from './migrations/005-deck.ts'
import * as wrappedDeclinedMigration from './migrations/006-wrapped-declined.ts'

interface FeedMigration { version: number; migrate: (db: any) => unknown }

/** In order. A later PR adds its module here with the next version (docs/feed.md → The store). */
export const MIGRATIONS: FeedMigration[] = [initialMigration, extrasWrappedMigration, tasteMigration, deckMigration, wrappedDeclinedMigration]

function migrate(db, migrations: FeedMigration[]) {
  let previous = 0
  for (const m of migrations) {
    if (!Number.isSafeInteger(m.version) || m.version <= previous || typeof m.migrate !== 'function') {
      throw new Error('Feed migrations must have ordered, unique positive integer versions')
    }
    previous = m.version
  }
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT')
  const applied = db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?')
  const record = db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
  for (const m of migrations) {
    if (applied.get(m.version)) continue
    withFeedTransaction(db, () => {
      if (applied.get(m.version)) return
      m.migrate(db)
      record.run(m.version, new Date().toISOString())
    })
  }
}

export function openFeedDatabase({ file, migrations = MIGRATIONS }: { file: string; migrations?: FeedMigration[] }) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON')
    if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
    migrate(db, migrations)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function withFeedTransaction<T>(db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = fn()
    db.exec('COMMIT')
    return value
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
