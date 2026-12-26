export const version = 5

/**
 * The daily deck (docs/feed.md → The deck). Only adds: five tables, IF NOT EXISTS
 * throughout, so running it twice changes nothing.
 *
 * - deck_pool: facts, games and lines made ahead of time, one row per `items` row.
 *   `keys` names each fact it tells (for good), `about` the subjects it touches (two
 *   cards on one subject never share a day), `on_day` the MM-DD an "on this day" card
 *   belongs to, `good_until` the last Feed day a line about his own week is true.
 * - deck_shown: every fact ever dealt, by key and fingerprint. Never pruned: it is
 *   what "never repeat a fact" means.
 * - deck_answers: his answer to a game, once per card; the first one counts.
 * - deck_places: the card he stopped at, one per Feed day.
 * - deck_reads: what the pool was filled from (a Wikipedia day, a Curator run), so
 *   each is read once.
 */
export function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS deck_pool (
      item_id TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      keys TEXT NOT NULL,
      about TEXT NOT NULL DEFAULT '[]',
      words TEXT NOT NULL DEFAULT '',
      quality REAL NOT NULL DEFAULT 0,
      on_day TEXT,
      good_until TEXT,
      created_at INTEGER NOT NULL,
      used_at INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS deck_pool_ready ON deck_pool(type, used_at);

    CREATE TABLE IF NOT EXISTS deck_shown (
      key TEXT PRIMARY KEY,
      words TEXT NOT NULL DEFAULT '',
      item_id TEXT,
      day_key TEXT NOT NULL,
      at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS deck_answers (
      card_id TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
      answer TEXT NOT NULL,
      is_right INTEGER NOT NULL CHECK (is_right IN (0, 1)),
      points INTEGER NOT NULL,
      at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS deck_answers_at ON deck_answers(at);

    CREATE TABLE IF NOT EXISTS deck_places (
      day_key TEXT PRIMARY KEY,
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      at INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS deck_reads (
      source TEXT PRIMARY KEY,
      at INTEGER NOT NULL,
      ok INTEGER NOT NULL,
      added INTEGER NOT NULL DEFAULT 0
    ) STRICT;
  `)
}
