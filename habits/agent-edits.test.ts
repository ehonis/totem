import assert from 'node:assert/strict'
import test from 'node:test'
import { habitReply } from './agent-edits.ts'

const edits = JSON.stringify([{ action: 'log', id: 'read', date: '2024-02-29', delta: 1 }])
const marker = (rules: string) => rules.match(/HABIT_EDITS_[a-f0-9-]+:/)[0]

test('only the current run can return one edit batch, separate from a clarification', async () => {
  let writes = 0
  const save = async () => { writes++; return ['read'] }
  const current = habitReply(save)
  const line = marker(current.rules) + edits
  const old = marker(habitReply(save).rules) + edits
  assert.equal(await current.finish('Nothing to save.'), 'Nothing to save.')
  for (const invalid of [old, line + '\n' + line, 'NEED_INPUT: Which day?\n' + line, marker(current.rules) + '[']) {
    await assert.rejects(current.finish(invalid), /No habit changes saved/)
  }
  assert.equal(writes, 0)
  assert.equal(await current.finish(line), 'Saved habit changes for read.')
  assert.equal(writes, 1)
})
