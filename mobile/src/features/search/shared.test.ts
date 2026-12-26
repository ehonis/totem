// Search's recents and the notes list are one copy shared with the web: these files are
// mirrored byte for byte, and tested there (web/src/searchRecents.test.tsx) and in
// ../brain/notes.test.ts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addOpened, addSearch, readRecents, RECENTS_KEY, saveRecents } from '../../lib/search/recents.ts'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path) => readFileSync(join(repo, path), 'utf8')

test('the shared files are the web’s, byte for byte', () => {
  for (const file of ['search/recents.ts', 'search/day.ts', 'brain/notes.ts']) {
    assert.equal(read(`mobile/src/lib/${file}`), read(`web/src/${file}`), `mobile/src/lib/${file} has drifted from web/src/${file}`)
    assert.doesNotMatch(read(`web/src/${file}`), /^\s*import /m, `${file} imports something the other client may not have`)
  }
})

test('recents live in the phone’s storage and nowhere else', () => {
  const kept = new Map()
  const store = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v) }, removeItem: (k) => { kept.delete(k) } }
  const item = { id: 'task:1', kind: 'task', title: 'Order seeds', target: { tab: 'productivity', app: 'todos', id: '1' } }
  saveRecents(store, addOpened(addSearch(readRecents(store), 'seeds'), item))
  assert.deepEqual([...kept.keys()], [RECENTS_KEY])
  assert.deepEqual(readRecents(store), { searches: ['seeds'], opened: [item] })
})
