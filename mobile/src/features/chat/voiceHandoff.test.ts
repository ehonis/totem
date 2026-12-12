// Run with: node --test mobile/src/features/chat/voiceHandoff.test.ts
// The app says what the web says about a chat a voice hand-off started.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const constant = (src, name) => {
  const m = new RegExp(`export const ${name} = '((?:[^'\\\\]|\\\\.)*)'`).exec(src)
  assert.ok(m, `${name} not found`)
  return m[1]
}

test('the voice access label and explanation read the same on the web and in the app', () => {
  const web = read('../../../../web/src/chat/ModelPicker.tsx')
  const app = read('./voiceHandoff.ts')
  for (const name of ['VOICE_ACCESS_WHY', 'VOICE_ACCESS_LABEL']) assert.equal(constant(app, name), constant(web, name), name)
})

test('the app hides the composer in the Voice chat and locks access in a hand-off chat', () => {
  const screen = read('./ChatScreen.tsx')
  assert.match(screen, /const voiceChat = active\?\.kind === 'voice'/)
  assert.match(screen, /\{voiceChat \? null : <Composer/)
  assert.match(screen, /voiceHandoff=\{voiceHandoff\}/)
})

test('the Voice chat\'s native menu leaves out what the bridge refuses', async () => {
  const { voiceChatActions } = await import('./voiceHandoff.ts')
  const actions = [
    { id: 'state', title: '', subactions: [{ id: 'read', title: 'Mark as read' }, { id: 'settle', title: 'Settle' }] },
    { id: 'rename', title: 'Rename' },
    { id: 'retitle', title: 'Regenerate title and icon' },
    { id: 'pin', title: 'Pin' },
    { id: 'move', title: 'Move to…', subactions: [{ id: 'move:p1', title: 'Work' }] },
    { id: 'task', title: 'Link to task…' },
    { id: 'danger', title: '', subactions: [{ id: 'delete', title: 'Delete' }] },
  ]
  const ids = (list) => list.flatMap((a) => [a.id, ...(a.subactions ? ids(a.subactions) : [])])
  const voice = ids(voiceChatActions({ kind: 'voice' }, actions))
  for (const refused of ['retitle', 'move', 'move:p1', 'delete', 'danger']) assert.ok(!voice.includes(refused), refused)
  for (const kept of ['read', 'settle', 'rename', 'pin', 'task']) assert.ok(voice.includes(kept), kept)
  assert.deepEqual(ids(voiceChatActions({ kind: 'regular' }, actions)), ids(actions), 'any other chat keeps them all')
  // The drawer's menu and the chat's title menu are both built through it.
  assert.match(read('./threadMenu.ts'), /const actions: MenuAction\[\] = voiceChatActions\(t, \[/)
  assert.match(read('./ChatScreen.tsx'), /!active\.totemId && !empty && !voiceChat \?/)
})
