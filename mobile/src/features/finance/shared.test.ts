import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('Money shares its types, calculations and trend with the web', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  for (const name of ['types.ts', 'cashflow.ts', 'useCashFlow.ts']) {
    assert.equal(read('../../lib/finance/' + name), read('../../../../web/src/finance/' + name), name)
  }
})
