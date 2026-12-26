export const version = 6

/**
 * When the owner turned a Weekly Wrapped suggestion down (docs/feed.md → Wrapped).
 * Accepting one needs no column: it makes the task or note at once (`applied_at`).
 *
 * Until #555 both decisions lived in the task database's `recs` table, which is kept
 * and only read: a suggestion from before then has no `declined_at`, and its answer is
 * read from there (`oldDecision` in feed/wrapped/wrapped.ts).
 */
export function migrate(db) {
  const has = db.prepare('PRAGMA table_info(wrap_suggestions)').all().some((c) => c.name === 'declined_at')
  if (!has) db.exec('ALTER TABLE wrap_suggestions ADD COLUMN declined_at INTEGER')
}
