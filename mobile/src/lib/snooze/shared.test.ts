// Snooze options are one copy shared with the web (#373): web/src/snooze/presets.ts,
// mirrored byte for byte to mobile/src/lib/snooze/presets.ts. Its behaviour is tested
// once, on the web (web/src/snooze/presets.test.ts); this file checks the copy has not
// drifted, imports nothing, and that node loads the app's copy and it answers.
// Run with `node --test mobile/src/lib/snooze/*.test.ts` (also in the root test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import * as presets from './presets.ts'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path) => readFileSync(join(repo, path), 'utf8')

test('the app’s snooze options are the web’s, byte for byte', () => {
  assert.equal(read('mobile/src/lib/snooze/presets.ts'), read('web/src/snooze/presets.ts'), 'mobile/src/lib/snooze/presets.ts has drifted from web/src/snooze/presets.ts')
})

test('the shared file imports nothing', () => {
  const source = read('web/src/snooze/presets.ts')
  assert.doesNotMatch(source, /^\s*(?:import|export)\b[^'"\n]*?from\s+['"]/m)
  assert.doesNotMatch(source, /^\s*import\s+['"]/m)
  assert.doesNotMatch(source, /\bimport\s*\(|\brequire\s*\(/)
})

test('node loads the app’s copy and it answers', () => {
  const morning = new Date(2026, 11, 2, 10, 5)
  const tasks = presets.resolveSnoozePresets(morning, presets.snoozePresetsOrDefault(null, 'task'))
  assert.deepEqual(tasks.map((c) => c.id), ['at:today:13:00', 'at:today:17:30', 'at:tomorrow:09:00', 'in:3:09:00', 'in:7:09:00'])
  assert.equal(presets.snoozePresetsError([{ kind: 'at', day: 'someday', time: '09:00' }]) !== null, true)
})
