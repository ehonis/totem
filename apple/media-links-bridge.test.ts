// Run with: node --test apple/media-links-bridge.test.ts
//
// The Messages pictures against a real bridge.ts with no session cookie, the way a
// dashboard unlocked with BRIDGE_SECRET loads them: every photo once answered 401 and
// showed "Photo in iCloud". Apple data is macOS only, so a preload makes this bridge
// believe it is on a Mac, over a home folder with a small chat.db.
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { removeTree, shadowCheckout, startBridge } from '../scripts/test-bridge.ts'
import { writeKeyedArchive } from './bplist.ts'
import { build, JPEG } from './testing/messages-home.ts'

const SECRET = 'apple-links-bridge-test-secret'
const B: Record<string, any> = {}
const get = (path, init = {}) => fetch(`${B.base}${path}`, { redirect: 'manual', ...init })

before(async () => {
  B.root = realpathSync(mkdtempSync(join(tmpdir(), 'totem-apple-bridge-')))
  shadowCheckout(B.root)
  mkdirSync(join(B.root, 'data'), { recursive: true })
  writeFileSync(join(B.root, 'data', 'auth.json'), '{}')
  B.home = build().home
  // Sofia has no picture on her card, and shares one through iMessage.
  const shared = join(B.home, 'Library', 'Messages', 'NickNameCache')
  mkdirSync(shared)
  writeFileSync(join(shared, 'sofia-ad'), JPEG)
  const store = new DatabaseSync(join(shared, 'pendingNicknamesKeyStore.db'))
  store.exec('CREATE TABLE kvtable (key TEXT, value BLOB)')
  store.prepare('INSERT INTO kvtable VALUES (?, ?)').run('+15550101003', writeKeyedArchive({ ai: { imageFilePath: join(shared, 'sofia-ad') } }))
  store.close()
  const bin = join(B.root, 'data', 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'sips'), '#!/bin/sh\nfor out; do :; done\nprintf small > "$out"\n', { mode: 0o755 })
  const mac = join(B.root, 'data', 'mac.mjs')
  writeFileSync(mac, "Object.defineProperty(process, 'platform', { value: 'darwin' })\n")
  Object.assign(B, await startBridge(B.root, { HOME: B.home, PATH: `${bin}:${process.env.PATH}`, BRIDGE_SECRET: SECRET, AGENT_CWD: B.root, APPLE_ENABLED: 'true', NODE_OPTIONS: `--import ${mac}` }))
})
after(async () => {
  await B.stop?.()
  for (const dir of [B.root, B.home]) if (dir) await removeTree(dir)
})

test('a photo and a contact picture open from their signed links with no credentials, and nothing else does', async () => {
  assert.equal((await get('/api/apple/chats/1')).status, 401)
  assert.equal((await get('/api/apple/attachments/2')).status, 401)
  const page = await (await get('/api/apple/chats/1', { headers: { authorization: `Bearer ${SECRET}` } })).json() as any
  const { exp, sigs } = page.mediaLinks
  const signed = `exp=${exp}&sig=${sigs['attachments/2']}`

  const photo = await get(`/api/apple/attachments/2?${signed}`)
  assert.equal(photo.status, 200)
  assert.equal(photo.headers.get('content-type'), 'image/jpeg')
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), JPEG)
  assert.equal((await get(`/api/apple/attachments/2?${signed}`, { method: 'HEAD' })).status, 200)
  const maya = 'avatar?handle=%2B15550101001'
  assert.equal((await get(`/api/apple/${maya}&exp=${exp}&sig=${sigs[maya]}`)).status, 200)

  const crew = await (await get('/api/apple/chats/2', { headers: { authorization: `Bearer ${SECRET}` } })).json() as any
  const sofia = 'avatar?handle=%2B15550101003'
  const face = await get(`/api/apple/${sofia}&exp=${crew.mediaLinks.exp}&sig=${crew.mediaLinks.sigs[sofia]}`)
  assert.equal(face.headers.get('content-type'), 'image/png')
  assert.equal(await face.text(), 'small')

  for (const path of ['attachments/1', 'attachments/6', 'chats', 'chats/1', 'chats/2/photo', 'status', 'contacts?q=maya', 'attachments/2/', 'attachments/%32']) {
    assert.equal((await get(`/api/apple/${path}${path.includes('?') ? '&' : '?'}${signed}`)).status, 401, path)
  }
  assert.equal((await get(`/api/apple/attachments/2?exp=${exp + 1}&sig=${sigs['attachments/2']}`)).status, 401)
  // A page open for days renews what it holds; only names of pictures and files are signed.
  const names = ['attachments/2', maya, 'chats/1', 'attachments/2/../3', 5]
  assert.equal((await get('/api/apple/links', { method: 'POST', body: JSON.stringify({ names }) })).status, 401)
  const renewed = await (await get('/api/apple/links', { method: 'POST', body: JSON.stringify({ names }), headers: { authorization: `Bearer ${SECRET}` } })).json() as any
  assert.deepEqual(renewed.mediaLinks, { exp, sigs: { 'attachments/2': sigs['attachments/2'], [maya]: sigs[maya] } })
  // Read only: a signature never carries a write.
  assert.equal((await get(`/api/apple/chats/1/react?${signed}`, { method: 'POST', body: '{}' })).status, 401)
  assert.equal((await get(`/api/apple/attachments/2?${signed}`, { method: 'POST' })).status, 401)
})
