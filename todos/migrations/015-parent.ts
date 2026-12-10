export const version = 15;

/**
 * A task may sit under one other task (`parent_id`): a sub-task. One level deep,
 * like chat folders and sub-habits; the service keeps it that way (a parent has no
 * parent, a sub-task no sub-tasks) and files a sub-task in its parent's folder.
 * A purged parent leaves its sub-tasks as plain tasks.
 */
export function migrate(db) {
  // Idempotent: a database that already has the column is left alone.
  const columns = db.prepare('PRAGMA table_info(todos)').all().map(({ name }) => name);
  if (!columns.includes('parent_id')) {
    db.exec('ALTER TABLE todos ADD COLUMN parent_id TEXT REFERENCES todos(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED');
  }
  db.exec('CREATE INDEX IF NOT EXISTS todos_parent_id ON todos(parent_id) WHERE parent_id IS NOT NULL');
}
