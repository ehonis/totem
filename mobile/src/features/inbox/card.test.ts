import test from 'node:test'
import assert from 'node:assert/strict'
import { ACTION_LABEL, metaEntries, metaLabel } from './card.ts'

test('chips leave out the ids and files the card shows elsewhere', () => {
  const item = { kind: 'todo', src: 'journal', when: '2026-12-30', meta: { thread: 't1', run: 'r1', to: 'x', src: 'journal' } }
  assert.equal(ACTION_LABEL[item.kind], 'Add task')
  assert.deepEqual(metaEntries(item).map(([k, v]) => `${metaLabel(k, item.kind)} ${v}`), ['Due 2026-12-30', 'Src journal'])
})
