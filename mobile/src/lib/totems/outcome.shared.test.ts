import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('the app judges a totem run by the web’s rules', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  assert.equal(read('./outcome.ts'), read('../../../../web/src/totems/outcome.ts'))
})
