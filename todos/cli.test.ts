// Run with: node --test todos/cli.test.ts
//
// The backup and restore command starts, and does what it is for. Nothing else runs this file,
// and Node can refuse to load one that type-checks (AGENTS.md → `import type`).
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { closeTodoDatabase, openTodoDatabase } from './db.ts'
import { createTodoService } from './service.ts'
import { removeTree } from '../scripts/test-bridge.ts'

const ROOT = join(import.meta.dirname, '..')
const cli = (args: string[]) => new Promise<{ code: number, output: string }>((resolve) => {
  execFile(process.execPath, ['todos/cli.ts', ...args], { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME } },
    (error: any, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr }))
})

test('backup copies the tasks, export then restore brings them back, and an unknown command prints the usage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'todos-cli-'))
  try {
    const [database, backup, exported, restored] = ['todos.db', 'backup.db', 'export.json', 'restored.db'].map((f) => join(dir, f))
    const db = openTodoDatabase({ file: database })
    createTodoService({ db, actionLog: { record() {} } as any }).create({ title: 'Kept' })
    closeTodoDatabase(db)
    for (const args of [
      ['backup', '--database', database, '--output', backup],
      ['export', '--database', database, '--output', exported],
      ['restore', '--source', exported, '--database', restored],
    ]) {
      const run = await cli(args)
      assert.equal(run.code, 0, run.output)
    }
    for (const file of [backup, restored]) {
      const copy = openTodoDatabase({ file })
      assert.deepEqual(copy.prepare('SELECT title FROM todos').all().map((r: any) => r.title), ['Kept'], file)
      closeTodoDatabase(copy)
    }
    const unknown = await cli(['sheet-inspect'])
    assert.equal(unknown.code, 1)
    assert.match(unknown.output, /Usage:/)
  } finally {
    await removeTree(dir)
  }
})
