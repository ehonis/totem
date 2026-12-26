export const version = 4

/**
 * Taste training (docs/feed.md → Taste training). Version 4: the other wave-2
 * Feed migrations take 2 and 3, and the runner allows gaps.
 *
 * - taste_items: the pool of taste cards made ahead of time (a design example or
 *   variation, a writing situation with two drafts). `status` is ready until an
 *   edition takes it, then used. `ref` dedupes (a page, a message's hashed id).
 * - taste_ratings: what the owner said on a taste card: a verdict, the draft he
 *   picked, a note, a tapped region. The taste files under data/ are rebuilt from it.
 * - taste_proposals: each weekly proposed skill edit, by domain, with the inbox id
 *   it was staged as.
 */
export function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS taste_items (
      id TEXT PRIMARY KEY,
      domain TEXT NOT NULL CHECK (domain IN ('design', 'writing')),
      origin TEXT NOT NULL CHECK (origin IN ('real', 'generated')),
      context TEXT,
      ref TEXT,
      data TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'used', 'dropped')),
      created_at INTEGER NOT NULL,
      used_at INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS taste_items_ready ON taste_items(domain, status, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS taste_items_ref ON taste_items(domain, ref) WHERE ref IS NOT NULL;

    CREATE TABLE IF NOT EXISTS taste_ratings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      item_id TEXT REFERENCES taste_items(id) ON DELETE SET NULL,
      domain TEXT NOT NULL,
      context TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('verdict', 'pick', 'note', 'region')),
      value TEXT NOT NULL,
      at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS taste_ratings_domain ON taste_ratings(domain, at);
    CREATE INDEX IF NOT EXISTS taste_ratings_card ON taste_ratings(card_id);

    CREATE TABLE IF NOT EXISTS taste_proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      domain TEXT NOT NULL,
      skill TEXT NOT NULL,
      inbox_id TEXT,
      status TEXT NOT NULL,
      at INTEGER NOT NULL
    ) STRICT;
  `)
}
