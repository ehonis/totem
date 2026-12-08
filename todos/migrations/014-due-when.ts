export const version = 14;

/**
 * A task's due date may carry a part of the day (`due_when`): morning, midday or
 * night. Not a clock time on purpose: it orders a day's tasks and reads as
 * "Today · Morning", and nothing turns late at a set hour. NULL is any time that
 * day. It means nothing without a due date, which the service keeps true.
 */
export function migrate(db) {
  // Idempotent: a database that already has the column is left alone.
  const columns = db.prepare('PRAGMA table_info(todos)').all().map(({ name }) => name);
  if (!columns.includes('due_when')) {
    db.exec(`ALTER TABLE todos ADD COLUMN due_when TEXT
      CHECK (due_when IS NULL OR due_when IN ('morning', 'midday', 'night'))`);
  }
}
