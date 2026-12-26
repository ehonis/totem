// Which files are notes, and the errors a reader gets. Run with `node --test search/notes.test.ts`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { notePath, readNote, walkNotes } from './notes.ts'
import { noteSource } from './sources.ts'

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'totem-notes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'brain')
  for (const d of ['brain/home', 'brain-other', 'elsewhere']) mkdirSync(join(dir, d), { recursive: true })
  writeFileSync(join(root, 'home', 'plants.md'), '# Plants\n')
  writeFileSync(join(root, 'inbox.md'), 'staged')
  writeFileSync(join(dir, 'brain-other', 'x.md'), 'not his notes')
  writeFileSync(join(dir, 'elsewhere', 'secret.md'), 'secret')
  return { dir, root }
}
const refusal = (root, path, include?) => readNote(root, path, include).then(() => assert.fail(`${path} was read`), (e) => ({ status: e.status, message: e.message }))
const INVALID = { status: 400, message: 'invalid path' }

test('a folder beside the notes whose name starts the same is not the notes', async (t) => {
  const { root } = folder(t)
  assert.deepEqual(await refusal(root, '../brain-other/x.md'), INVALID)
  assert.deepEqual(await refusal(root, '../elsewhere/secret.md'), INVALID)
  assert.equal((await readNote(root, 'home/../home/plants.md')).markdown, '# Plants\n')
  // A root given with its slash is the same folder.
  assert.equal((await readNote(`${root}/`, 'home/plants.md')).markdown, '# Plants\n')
  await assert.rejects(notePath(root, '../brain-other/new.md'), INVALID)
})

test('a link that leads out of the notes is refused, listed nowhere, and never written through', async (t) => {
  const { dir, root } = folder(t)
  symlinkSync(join(dir, 'elsewhere', 'secret.md'), join(root, 'out.md'))
  symlinkSync(join(dir, 'elsewhere'), join(root, 'way-out'))
  symlinkSync(join(dir, 'elsewhere', 'made.md'), join(root, 'dangling.md'))
  symlinkSync(join(root, 'home', 'plants.md'), join(root, 'in.md'))
  assert.deepEqual(await refusal(root, 'out.md'), INVALID)
  assert.deepEqual(await refusal(root, 'way-out/secret.md'), INVALID)
  for (const path of ['dangling.md', 'way-out/new.md', 'way-out/deeper/new.md']) await assert.rejects(notePath(root, path), INVALID)
  assert.equal(existsSync(join(dir, 'elsewhere', 'made.md')), false)
  // One that stays inside is a note like any other.
  assert.equal((await readNote(root, 'in.md')).markdown, '# Plants\n')
  assert.deepEqual((await walkNotes(root)).map((f) => relative(root, f)).sort(), ['home/plants.md', 'in.md', 'inbox.md'])
  assert.deepEqual((await noteSource({ root }).load()).map((d) => d.target.path).sort(), ['home/plants.md', 'in.md', 'inbox.md'])
})

test('no failure carries the file’s place on this machine', async (t) => {
  const { root } = folder(t)
  symlinkSync(join(root, 'loop.md'), join(root, 'loop.md'))
  mkdirSync(join(root, 'folder.md'))
  writeFileSync(join(root, 'locked.md'), 'x')
  chmodSync(join(root, 'locked.md'), 0)
  const cant = { status: 422, message: 'This note can’t be read.' }
  assert.deepEqual(await refusal(root, 'loop.md'), cant)
  assert.deepEqual(await refusal(root, 'folder.md'), cant)
  if (process.getuid?.() !== 0) assert.deepEqual(await refusal(root, 'locked.md'), cant)
  assert.deepEqual(await refusal(root, `${'a'.repeat(400)}.md`), INVALID)
  assert.deepEqual(await refusal(root, 'home/\0plants.md'), INVALID)
  assert.deepEqual(await refusal(root, 'home/none.md'), { status: 404, message: 'This note is no longer there.' })
  assert.deepEqual(await refusal(root, 'home/plants.md/x.md'), { status: 404, message: 'This note is no longer there.' })
})

test('what is not a note is judged on the path as it resolves', async (t) => {
  const { root } = folder(t)
  const include = (rel) => rel !== 'inbox.md'
  assert.deepEqual(await refusal(root, 'home/../inbox.md', include), INVALID)
  assert.deepEqual(await refusal(root, './inbox.md', include), INVALID)
})

test('the first note can be written before there is a folder', async (t) => {
  const { dir } = folder(t)
  assert.equal(await notePath(join(dir, 'none-yet'), 'home/plants.md'), join(dir, 'none-yet', 'home', 'plants.md'))
})
