// analytics/worker.ts — the thread every section is worked out on, and the only writer of
// the reply rollup. index.ts starts it and is its only caller.
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { parentPort, workerData } from 'node:worker_threads'
import { localClock } from './range.ts'
import type { DateRange } from './range.ts'
import { openRollup } from './rollup.ts'
import type { ChatRows, Rollup } from './rollup.ts'
import { SECTIONS } from './sections/index.ts'
import type { Files } from './sources.ts'

const files: Files = workerData.files
const clock = localClock(workerData.tz)
const log = (line: string) => parentPort!.postMessage({ log: line })

let open: Rollup | null = null
const rollup = () => (open ??= openRollup(files.rollup, log))

let reading: Promise<void> | null = null
/** Read every chat changed since it was last read, one at a time, letting other work in between. */
function catchUp() {
  reading ??= (async () => {
    for (const chat of rollup().chats(files.threads)) if (rollup().readChat(files.threads, chat)) await nextTurn()
  })().finally(() => { reading = null })
  return reading
}

const FROM_CHATS = new Set(['ai-usage', 'models', 'cost', 'agent-time', 'connectors', 'work-pattern'])

async function build({ section, range, input }: { section: string; range: DateRange; input: any }) {
  if (FROM_CHATS.has(section)) await catchUp()
  const opened: DatabaseSync[] = []
  const reader = (file: string) => {
    let db: DatabaseSync | null | undefined
    return () => {
      if (db !== undefined) return db
      if (!existsSync(file)) return db = null
      db = new DatabaseSync(file, { readOnly: true })
      opened.push(db)
      db.exec('PRAGMA busy_timeout = 5000')
      return db
    }
  }
  try {
    return await SECTIONS[section](range, { files, clock, rollup, todos: reader(files.todos), history: reader(files.history), input: input || {} })
  } finally {
    for (const db of opened) db.close()
  }
}

const operations: Record<string, (args: any) => unknown> = {
  catchUp,
  chat: (id: string) => { rollup().readChat(files.threads, id) },
  // Rows of a chat whose file is already gone.
  rows: (rows: ChatRows) => { rollup().save(rows) },
  build,
}

parentPort!.on('message', async ({ id, op, args }) => {
  try {
    parentPort!.postMessage({ id, result: await operations[op](args) })
  } catch (error) {
    parentPort!.postMessage({ id, error: String(error?.message || error) })
  }
})
