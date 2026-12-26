// The Feed's pure logic is one copy shared with the web: web/src/feed/{types,model}.ts,
// mirrored byte for byte to mobile/src/lib/feed/. Their behaviour is tested once, on the
// web (web/src/feed/model.test.ts); this file checks that the copies have not drifted,
// that node loads the app's copies with no React Native or DOM, and that the card types
// the clients know are the bridge's.
// Run with `node --test mobile/src/features/feed/*.test.ts` (also in the root pnpm test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Loading these here is the check that node can.
import '../../lib/feed/model.ts'
import * as libTypes from '../../lib/feed/types.ts'
import '../../lib/feed/extras/model.ts'
import '../../lib/feed/wrapped/model.ts'
import { cardTypes } from '../../../../feed/cards/index.ts'
import * as libTaste from '../../lib/feed/taste/model.ts'
import { AUDIENCES, CHANNELS, CHANNEL_NAMES } from '../../../../feed/taste/contexts.ts'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path: string) => readFileSync(join(repo, path), 'utf8')
const SHARED = ['types.ts', 'model.ts', 'deck.ts']
// The card extras' and Weekly Wrapped's pure logic, one level down (docs/feed.md → Extras, → Wrapped).
const SHARED_SUB = ['extras/model.ts', 'wrapped/model.ts']
// Byte copies that import the app's own api.ts, so they stay out of the import check below.
const COPIED = ['sourcesApi.ts']

test('the shared Feed files are the web’s, byte for byte', () => {
  for (const name of [...SHARED, ...COPIED]) {
    assert.equal(read(`mobile/src/lib/feed/${name}`), read(`web/src/feed/${name}`), `mobile/src/lib/feed/${name} has drifted from web/src/feed/${name}`)
  }
})

test('the shared modules import nothing but each other', () => {
  for (const name of SHARED) {
    const source = read(`web/src/feed/${name}`)
    const specifiers = [
      ...source.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/gm),
      ...source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm),
    ].map((m) => m[1])
    for (const specifier of specifiers) assert.match(specifier, /^\.\/(types|model)(\.ts)?$/, `${name} imports ${specifier}`)
    assert.doesNotMatch(source, /\bimport\s*\(/, `${name} has a dynamic import()`)
    assert.doesNotMatch(source, /\brequire\s*\(/, `${name} calls require()`)
  }
})

test('the clients know every card type the bridge registers', () => {
  const bridge = cardTypes().map((def) => def.type).sort()
  assert.deepEqual([...libTypes.CARD_TYPE_NAMES].sort(), bridge)
})

test('the extras and Wrapped files are the web’s, byte for byte, and import only the shared types', () => {
  for (const name of SHARED_SUB) {
    assert.equal(read(`mobile/src/lib/feed/${name}`), read(`web/src/feed/${name}`), `mobile/src/lib/feed/${name} has drifted from web/src/feed/${name}`)
    const source = read(`web/src/feed/${name}`)
    const specifiers = [...source.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1])
    for (const specifier of specifiers) assert.match(specifier, /^\.\.\/types(\.ts)?$/, `${name} imports ${specifier}`)
    assert.doesNotMatch(source, /\bimport\s*\(|\brequire\s*\(/, `${name} loads something at run time`)
  }
})

test('the taste model is the web’s, byte for byte, and imports only the shared types', () => {
  assert.equal(read('mobile/src/lib/feed/taste/model.ts'), read('web/src/feed/taste/model.ts'), 'mobile/src/lib/feed/taste/model.ts has drifted')
  const source = read('web/src/feed/taste/model.ts')
  const specifiers = [...source.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1])
  for (const specifier of specifiers) assert.match(specifier, /^\.\.\/types(\.ts)?$/, `taste/model.ts imports ${specifier}`)
})

test('writing cards name the bridge’s channels and audiences, every one labelled', () => {
  assert.deepEqual(Object.keys(libTaste.CHANNEL_LABELS), [...CHANNELS])
  assert.deepEqual(Object.keys(libTaste.AUDIENCE_LABELS), [...AUDIENCES])
  assert.deepEqual(libTaste.CHANNEL_LABELS, CHANNEL_NAMES)
  assert.equal(libTaste.contextLine({ channel: 'teams', audience: 'manager' }), 'Teams · Manager')
  assert.deepEqual([...libTaste.TASTE_TYPES].sort(), cardTypes().filter((d) => d.type === 'design' || d.type === 'writing').map((d) => d.type).sort())
})

test('the app draws a taste card with its own actions, never the like row', () => {
  const index = read('mobile/src/features/feed/cards/index.tsx')
  assert.match(index, /design: DesignBody/)
  assert.match(index, /writing: WritingBody/)
  const card = read('mobile/src/features/feed/FeedCard.tsx')
  assert.match(card, /touches = taste \? null : \{ onPress: onTap, onLongPress: chips \}/)
  assert.match(card, /<View style=\{fs\.acts\}>\s*\{taste \? null : \(/)
  assert.match(read('mobile/src/features/feed/cards/taste/DesignBody.tsx'), /originLabel\('design', d\)/)
  assert.match(read('mobile/src/features/feed/cards/taste/WritingBody.tsx'), /contextLine\(d\)/)
})
