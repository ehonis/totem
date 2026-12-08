// The admin screens' shapes and the config-flow renderer model are one copy shared
// with the web: web/src/home/admin/<file>, mirrored byte for byte here (docs/home.md
// § Admin). Change them on the web and copy them. This checks no copy has drifted,
// that they import nothing but each other, and that the app's copy loads in node
// and reads a recorded step (the full fixture tests are the web's,
// web/src/home/admin/flowModel.test.ts).
// Run with `node --test mobile/src/lib/home/adminShared.test.ts` (also in the root test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path) => readFileSync(join(repo, path), 'utf8')

const SHARED = ['types.ts', 'flowModel.ts']

for (const file of SHARED) {
  test(`mobile/src/lib/home/admin/${file} is web/src/home/admin/${file}, byte for byte`, () => {
    assert.equal(read(`mobile/src/lib/home/admin/${file}`), read(`web/src/home/admin/${file}`), `mobile/src/lib/home/admin/${file} has drifted from web/src/home/admin/${file}`)
  })

  test(`admin ${file} imports only the shared types`, () => {
    const source = read(`web/src/home/admin/${file}`)
    for (const [line, path] of source.matchAll(/^\s*(?:import|export)\b[^'"\n]*?from\s+['"]([^'"]+)['"]/gm)) {
      assert.equal(path, './types', `${file} loads ${path}`)
      assert.match(line, /^\s*import type\b/, `${file} imports ./types for more than its types`)
    }
    assert.doesNotMatch(source, /\b(?:import|require)\s*\(/, `${file} loads a module`)
  })
}

test('the app copy loads in node and reads a recorded step', async () => {
  const model = await import('./admin/flowModel.ts')
  const { flows } = JSON.parse(read('web/src/home/admin/fixtures/flows.json'))
  const view = model.viewOf(flows['zha.port_config'])
  assert.equal(view.kind, 'form')
  assert.deepEqual(view.fields.map((f) => f.kind), ['text', 'number', 'select'])
  assert.deepEqual(model.toInput(view.fields, model.initialValues(flows['zha.port_config'].step, view.fields)), { path: '/dev/ttyUSB0', baudrate: 115200, flow_control: 'none' })
})
