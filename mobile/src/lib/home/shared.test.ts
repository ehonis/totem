// Totem Home's shapes and pure logic are one copy shared with the web: the files in
// SHARED are web/src/home/<file>, mirrored byte for byte here (docs/home-design.md
// §3, §7). Change them on the web and copy them. This checks no copy has drifted,
// that they import nothing but each other's types, and that they load in node
// with no React Native or DOM.
// Run with `node --test mobile/src/lib/home/*.test.ts` (also in the root test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path) => readFileSync(join(repo, path), 'utf8')

const SHARED = ['types.ts', 'state.ts', 'automationModel.ts']

for (const file of SHARED) {
  test(`mobile/src/lib/home/${file} is web/src/home/${file}, byte for byte`, () => {
    assert.equal(read(`mobile/src/lib/home/${file}`), read(`web/src/home/${file}`), `mobile/src/lib/home/${file} has drifted from web/src/home/${file}`)
  })

  test(`${file} imports only the shared types`, () => {
    const source = read(`web/src/home/${file}`)
    const from = [...source.matchAll(/^\s*(?:import|export)\b[^'"\n]*?from\s+['"]([^'"]+)['"]/gm)]
    for (const [line, path] of from) {
      assert.equal(path, './types', `${file} loads ${path}`)
      assert.match(line, /^\s*import type\b/, `${file} imports ./types for more than its types`)
    }
    assert.doesNotMatch(source, /\b(?:import|require)\s*\(/, `${file} loads a module`)
  })
}

test('the app copies load in node and work', async () => {
  await import('./types.ts')
  const state = await import('./state.ts')
  const model = await import('./automationModel.ts')
  assert.deepEqual(state.SWITCHABLE, ['light', 'switch', 'input_boolean'])
  const config = { alias: 'Dusk', triggers: [{ trigger: 'sun', event: 'sunset' }], actions: [{ choose: [] }], max: 3 }
  assert.deepEqual(model.writeAutomation(model.readAutomation(config)), config)
})
