export const version = 1

/**
 * The Feed's whole store (docs/feed.md → The store). Every statement is
 * IF NOT EXISTS, so running it twice is harmless.
 *
 * - items: what a source produced, one row per (source, external id): the dedupe.
 * - editions: one batch of cards. `seq` 0 is the day's free edition, unique per
 *   day key; refreshes and prompts take the next numbers.
 * - cards: a card in an edition, its type from the card-type registry.
 * - signals: everything the owner did to a card (ratings and quiet signals).
 * - refreshes: the ledger the daily allowance is counted against.
 * - refresh_allowance: refreshes per day from a day key on; a change made on one
 *   day is written for the next.
 * - prompts: saved prompt chips. taste_profile: every version, the last is current.
 * - ingest_runs: when each source was last read. settings: small key/value.
 */
export function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT,
      url TEXT,
      author TEXT,
      topics TEXT NOT NULL DEFAULT '[]',
      minutes INTEGER,
      data TEXT NOT NULL DEFAULT '{}',
      published_at INTEGER,
      fetched_at INTEGER NOT NULL,
      UNIQUE (source_id, external_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS items_fetched ON items(fetched_at);

    CREATE TABLE IF NOT EXISTS editions (
      id TEXT PRIMARY KEY,
      day_key TEXT NOT NULL,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('edition', 'refresh', 'prompt')),
      prompt TEXT,
      curated INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      UNIQUE (day_key, seq)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      edition_id TEXT NOT NULL REFERENCES editions(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      type TEXT NOT NULL,
      item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
      reason TEXT,
      summary TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS cards_edition ON cards(edition_id, position);
    CREATE INDEX IF NOT EXISTS cards_item ON cards(item_id);

    CREATE TABLE IF NOT EXISTS signals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      value REAL,
      at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS signals_card ON signals(card_id);

    CREATE TABLE IF NOT EXISTS refreshes (
      id TEXT PRIMARY KEY,
      day_key TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('refresh', 'prompt')),
      prompt TEXT,
      status TEXT NOT NULL CHECK (status IN ('reserved', 'done')),
      edition_id TEXT REFERENCES editions(id) ON DELETE SET NULL,
      at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS refreshes_day ON refreshes(day_key);

    CREATE TABLE IF NOT EXISTS refresh_allowance (
      effective_day TEXT PRIMARY KEY,
      per_day INTEGER NOT NULL CHECK (per_day >= 0 AND per_day <= 50)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS prompts (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL UNIQUE,
      position INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS taste_profile (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      by TEXT NOT NULL CHECK (by IN ('owner', 'curator')),
      at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS ingest_runs (
      source_id TEXT PRIMARY KEY,
      last_at INTEGER NOT NULL,
      ok INTEGER NOT NULL,
      error TEXT,
      added INTEGER NOT NULL DEFAULT 0
    ) STRICT;

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) STRICT;
  `)
}
