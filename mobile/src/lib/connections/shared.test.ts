// The Connections page's rules are one copy shared with the web (#539): names, search,
// sign-in wording and mark colours. Their behaviour is tested once, on the web
// (web/src/connections/*.test.ts); this file checks the copies have not drifted.
// Run with `node --test mobile/src/lib/connections/*.test.ts` (also in the root test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { displayName } from './names.ts'
import { matches } from './search.ts'
import { signInCopy } from './signin.ts'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path: string) => readFileSync(join(repo, path), 'utf8')

for (const file of ['names.ts', 'search.ts', 'signin.ts', 'ink.ts', 'marks.gen.ts']) {
  test(`${file} is the web’s, byte for byte, and imports nothing`, () => {
    const source = read(`web/src/connections/${file}`)
    assert.equal(read(`mobile/src/lib/connections/${file}`), source, `mobile/src/lib/connections/${file} has drifted from web/src/connections/${file}`)
    assert.doesNotMatch(source, /^\s*import\b/m)
  })
}

test('node loads the app’s copies and they answer', () => {
  assert.equal(displayName('team-wiki'), 'Team wiki')
  assert.equal(matches('wiki', ['Team wiki']), true)
  assert.match(signInCopy({ phase: 'waiting', name: 'Vercel', paste: true }).body, /paste it here/)
})
