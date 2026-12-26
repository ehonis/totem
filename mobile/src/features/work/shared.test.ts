// The drawer's task badges, a chat's strip and the link sheet read the web's task rules (web/src/work/groups.ts),
// copied byte for byte to mobile/src/lib/work/groups.ts, and the drawer's By task order reads
// web/src/tasksnav/lists.ts, copied to mobile/src/lib/tasksnav/lists.ts (tested on the web too). Their behaviour is tested
// once, on the web (web/src/work/groups.test.ts); this file checks the copy has not
// drifted, imports nothing at run time, and that node loads it as the app does.
// Run with `node --test mobile/src/features/work/*.test.ts` (also in the root npm test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import '../../lib/work/groups.ts' // loading it here is the check that node can

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path) => readFileSync(join(repo, path), 'utf8')

test('lib/work/groups.ts is the web’s, byte for byte', () => {
  assert.equal(read('mobile/src/lib/work/groups.ts'), read('web/src/work/groups.ts'), 'mobile/src/lib/work/groups.ts has drifted from web/src/work/groups.ts')
})

test('lib/tasksnav/lists.ts (the drawer\u2019s By task order) is the web\u2019s, byte for byte', () => {
  assert.equal(read('mobile/src/lib/tasksnav/lists.ts'), read('web/src/tasksnav/lists.ts'), 'mobile/src/lib/tasksnav/lists.ts has drifted from web/src/tasksnav/lists.ts')
})

test('it imports only types, so it carries nothing of the web or React Native', () => {
  const source = read('web/src/work/groups.ts')
  for (const m of source.matchAll(/^\s*(import|export)\b([^'"]*?)from\s+['"]([^'"]+)['"]/gm)) {
    assert.match(m[2], /^\s*type\b/, `groups.ts has a value import from ${m[3]}`)
  }
  assert.doesNotMatch(source, /\bimport\s*\(|\brequire\s*\(/)
})
