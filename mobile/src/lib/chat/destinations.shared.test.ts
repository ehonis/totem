// The composer's `$` menu is one copy shared with the web (#378): web/src/chat/destinations.ts
// (what `$` offers in a chat not started yet, and where a pick puts it) and destinationRows.ts
// (what each row says, and the question "New folder …" asks before anything is made), mirrored
// byte for byte to mobile/src/lib/chat/. Their behaviour is tested once, on the web
// (destinations.test.ts, destinationRows.test.ts); this checks the copies have not drifted,
// import nothing but files node can load, and answer in node as the app reads them.
// Run with `node --test mobile/src/lib/chat/*.test.ts` (also in the root npm test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { placeAfter, rankDestinations, stripToken } from './destinations.ts'
import { destDesc, destGroup, destTitle, folderPick, folderQuestion, sameNamed } from './destinationRows.ts'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (path) => readFileSync(join(repo, path), 'utf8')
// What each shared file may import: types from anywhere, values only from files node loads (a `.ts` path).
const SHARED = {
  'destinations.ts': ['./types', '../work/groups', '../snooze/presets.ts', './models.ts'],
  'destinationRows.ts': ['./destinations', './types', '../work/groups.ts'],
}

for (const [name, allowed] of Object.entries(SHARED)) {
  test(`${name} is the web’s, byte for byte`, () => {
    assert.equal(read(`mobile/src/lib/chat/${name}`), read(`web/src/chat/${name}`), `mobile/src/lib/chat/${name} has drifted from web/src/chat/${name}`)
  })

  test(`${name} reads no store and nothing of the web or React Native`, () => {
    const source = read(`web/src/chat/${name}`)
    for (const [, what, from] of source.matchAll(/^\s*(?:import|export)\b([^'"]*?)from\s+['"]([^'"]+)['"]/gm)) {
      assert.ok(allowed.includes(from), `${name} imports ${from}`)
      if (!from.endsWith('.ts')) assert.match(what, /^\s*type\b/, `${name} takes only types from ${from}, so the copy loads without the app`)
    }
    assert.doesNotMatch(source, /\bimport\s*\(|\brequire\s*\(/)
  })
}

const project = (id, name, updatedAt, parentId) => ({ id, name, instructions: '', createdAt: 0, updatedAt, ...(parentId ? { parentId } : {}) })
const projects = [project('lp', 'Work - Acme', 30), project('harbor', 'Harbor', 1, 'lp'), project('wp', 'Ballpark', 20)]
const tasks = [{ ref: 't1', kind: 'local', title: 'Harbor site map fix', dueDate: null, priority: 1, done: false, status: '', updatedAt: 0 }]

test('the app’s copy lists places and tasks for `$`, and a typo offers a folder that asks first', () => {
  const ctx = { projects, tasks, projectId: 'harbor', taskId: null, startOptions: true, now: new Date(2026, 10, 25, 10, 0) }
  const bare = rankDestinations(ctx, '')
  assert.deepEqual(bare.map((d) => d.key), ['home', 'p:lp', 'p:wp', 'new-task', 'ghost', 't:t1'])
  assert.deepEqual(bare.map(destGroup), ['Start it in', 'Start it in', 'Start it in', 'Quick actions', 'Quick actions', 'Start it for a task'])
  assert.equal(placeAfter(bare.find((d) => d.key === 't:t1'), { taskId: null, projectId: 'harbor' }, () => 'lp').taskId, 't1')

  const [inFolder, asProject] = rankDestinations(ctx, 'taxx', 'taxx')
  assert.deepEqual([destTitle(inFolder), destDesc(inFolder)], ['New folder “Taxx”', 'New folder in Work - Acme, then start the chat in it'])
  assert.equal(asProject.key, 'new-project')
  // Picking it moves nothing until Create.
  assert.deepEqual(placeAfter(inFolder, { taskId: null, projectId: 'harbor' }, () => null), { taskId: null, projectId: 'harbor' })
  assert.equal(folderQuestion(inFolder, ' Tax  receipts ', undefined).question, 'Create folder “Tax receipts” in Work - Acme?')
  const there = sameNamed(projects, inFolder, 'harbor')
  assert.equal(folderQuestion(inFolder, 'harbor', there).action, 'Start there')
  assert.equal(folderPick(projects, inFolder, 'harbor').key, 'p:harbor')
  assert.equal(folderPick(projects, inFolder, '  '), null)

  assert.deepEqual(stripToken('sort the 1099s $taxx', 15, 20), { value: 'sort the 1099s', caret: 14 })
  assert.deepEqual(rankDestinations(ctx, 'snooze-tom').map((d) => d.key), ['snooze:at:tomorrow:09:00'])
})
