// The Brain page's list (#541). Run with `node --test mobile/src/features/brain/notes.test.ts`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { brainFolders, noteBody, noteGone, noteParams } from './notes.ts'

const note = (path, label = path) => ({ id: `note:${path}`, type: 'note', path, label, category: path.includes('/') ? path.split('/')[0] : 'root' })
const NODES = [
  { id: 'folder:projects', type: 'folder', label: 'projects', category: 'projects' },
  note('README.md', 'About these notes'),
  note('projects/sauna.md', 'Sauna build'),
  note('projects/archive/boat.md', 'Boat'),
  { id: 'topic:cedar', type: 'topic', label: 'cedar', category: 'topic' },
  { id: 'person:robin', type: 'person', label: 'Robin', category: 'people' },
  note('home/plants.md', 'Plants'),
]
const shape = (folders) => folders.map((f) => [f.title, f.data.map((n) => n.label)])

test('notes are grouped by folder in name order, loose ones last; the graph’s other nodes are left out', () => {
  assert.deepEqual(shape(brainFolders(NODES)), [
    ['home', ['Plants']],
    ['projects', ['Boat', 'Sauna build']],
    ['Other notes', ['About these notes']],
  ])
})

test('a note in a deeper folder says so, and two of one name say their files', () => {
  const [, projects] = brainFolders(NODES)
  assert.deepEqual(projects.data.map((n) => n.hint), ['archive', null])
  const [twins] = brainFolders([note('log/a.md', 'Log'), note('log/b.md', 'Log'), note('log/c.md', 'Other')])
  assert.deepEqual(twins.data.map((n) => n.hint), ['a.md', 'b.md', null])
  // In one deeper folder too, where the folder alone tells nothing; elsewhere the folder is enough.
  const [deep] = brainFolders([note('log/2026/a.md', 'Log'), note('log/2026/b.md', 'Log'), note('log/2025/a.md', 'Log')])
  assert.deepEqual(deep.data.map((n) => n.hint), ['2025', '2026/a.md', '2026/b.md'])
})

test('a note’s path reaches the sheet whole through expo-router’s two decodes', () => {
  for (const path of ['home/plants.md', 'odd%20name.md', '100% done.md', 'a+b & c?d#e.md', 'café/naïve.md']) {
    const { path: param, title } = noteParams(path, '50% done')
    // Into the URL, then out of it once by the URL parser and once by useLocalSearchParams.
    const parsed = new URLSearchParams(new URLSearchParams({ path: param, title }).toString())
    assert.equal(decodeURIComponent(parsed.get('path')), path)
    assert.equal(decodeURIComponent(parsed.get('title')), '50% done')
  }
  assert.deepEqual(noteParams('a.md'), { path: 'a.md' })
})

test('a deleted note is told from a failed read, on an older bridge too', () => {
  assert.equal(noteGone(Object.assign(new Error('This note is no longer there.'), { status: 404 })), true)
  assert.equal(noteGone(Object.assign(new Error("ENOENT: no such file or directory, open '/srv/notes/a.md'"), { status: 500 })), true)
  assert.equal(noteGone(Object.assign(new Error('Bad gateway'), { status: 502 })), false)
  assert.equal(noteGone(new Error('Network request failed')), false)
})

test('the filter wants every word, in the title or the path, and drops empty folders', () => {
  assert.deepEqual(shape(brainFolders(NODES, 'SAUNA')), [['projects', ['Sauna build']]])
  assert.deepEqual(shape(brainFolders(NODES, ' archive  boat ')), [['projects', ['Boat']]])
  assert.deepEqual(brainFolders(NODES, 'sauna boat'), [])
  assert.equal(shape(brainFolders(NODES, '   ')).length, 3)
})

test('an answer with no notes, or none of the shape expected, is an empty list', () => {
  for (const nodes of [[], null, undefined, {}, [null, { type: 'note' }, { type: 'note', path: 3 }]]) assert.deepEqual(brainFolders(nodes), [])
})

test('the sheet says a note’s title once', () => {
  assert.equal(noteBody('# Plants\n\nWater on Sunday.', 'Plants'), 'Water on Sunday.')
  assert.equal(noteBody('\r\n#  Plants \r\nWater.', 'Plants'), 'Water.')
  assert.equal(noteBody('# Plants', 'Plants'), '')
  // Another heading, or a later one, is the note's own text.
  assert.equal(noteBody('# Garden\nWater.', 'Plants'), '# Garden\nWater.')
  assert.equal(noteBody('Intro\n# Plants\nWater.', 'Plants'), 'Intro\n# Plants\nWater.')
  assert.equal(noteBody('', 'Plants'), '')
})
