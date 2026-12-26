export const version = 3

/**
 * Card extras and Weekly Wrapped (docs/feed.md → Extras, → Wrapped). IF NOT EXISTS
 * throughout, so running it twice changes nothing.
 *
 * - card_extras: what the agent wrote on a card when the owner asked: "Explain like
 *   I'm busy" (one paragraph) and the thread collapse (three key points). One row per
 *   card and kind, so asking twice reads the first answer.
 * - card_saves: a card the owner saved to memory or as a task, once per card and kind,
 *   with where it went (the note's path, the task's id).
 * - wraps: a week's built Wrapped (`kind` 'week', one per week key), with its slides
 *   as JSON. A wrap asked for on demand is never stored.
 * - wrap_suggestions: the "between the lines" suggestions of a week's wrap. Each is a
 *   row in the recs ledger (`rec_id`); its effect and payload are fixed here when the
 *   wrap is built and are carried out only after the owner accepts the rec, once.
 */
export function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS card_extras (
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('explain', 'collapse')),
      body TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (card_id, kind)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS card_saves (
      card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('memory', 'task')),
      target TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (card_id, kind)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS wraps (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('week')),
      week_key TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS wraps_week ON wraps(week_key) WHERE kind = 'week';

    CREATE TABLE IF NOT EXISTS wrap_suggestions (
      id TEXT PRIMARY KEY,
      wrap_id TEXT NOT NULL REFERENCES wraps(id) ON DELETE CASCADE,
      rec_id TEXT NOT NULL UNIQUE,
      effect TEXT NOT NULL CHECK (effect IN ('task', 'note')),
      payload TEXT NOT NULL,
      applied_at INTEGER,
      result TEXT
    ) STRICT;
  `)
}
