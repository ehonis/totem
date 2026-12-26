// Loaded by `pnpm test` into every test file, and by FAST_SQLITE (test-bridge.ts) into the
// bridges they start: the SQLite databases opened there stop waiting
// for the disk (PRAGMA synchronous = OFF). Everything a test can see is the same (files,
// WAL, locks, backups); only a power cut could tell. The CI runners share one disk, and
// waiting on it was most of the time the task suites took.
//
// It patches the prototype because syncBuiltinESMExports() skips node:sqlite: replacing
// the exported class would leave every `import { DatabaseSync }` on the slow one.
import { DatabaseSync } from 'node:sqlite'

const { exec, prepare } = DatabaseSync.prototype
const relaxed = new WeakSet<DatabaseSync>()

function relax(db: DatabaseSync) {
  if (relaxed.has(db)) return
  // Another process can hold a new database before the caller has set its busy timeout: leave
  // the error to the caller's own statement, and try again at the next one.
  try { exec.call(db, 'PRAGMA synchronous = OFF') } catch { return }
  relaxed.add(db)
}

DatabaseSync.prototype.exec = function (sql) {
  relax(this)
  return exec.call(this, sql)
}
DatabaseSync.prototype.prepare = function (...args) {
  relax(this)
  return prepare.apply(this, args)
}
