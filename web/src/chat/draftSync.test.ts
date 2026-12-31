import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDraftStore, loadDrafts, needsDraftSave, type DraftState } from './drafts'
import { startDraftExchange, type DraftRequest } from './draftSync'

const home = { place: { kind: 'home' as const } }
const file = { id: 'eight123', kind: 'text' as const, name: 'note', mime: 'text/plain', size: 1 }
const tick = (ms = 350) => vi.advanceTimersByTimeAsync(ms)
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

function bridge() {
  let drafts: DraftState['drafts'] = {}
  let version = 0
  const request = vi.fn<DraftRequest>(async (path, init) => {
    if (init.method === 'PUT') {
      const body = JSON.parse(String(init.body))
      if (body.version === String(version)) {
        drafts = body.drafts
        return { version: String(++version), saved: true }
      }
    } else if (path.endsWith('since=' + version)) return { version: String(version) }
    return { drafts, version: String(version) }
  })
  return { request, get: () => drafts }
}

function device(request: DraftRequest, disk: string | null = null) {
  let n = 0
  const store = createDraftStore(loadDrafts(disk, null, Date.now()), {
    now: Date.now, mint: () => 'id' + ++n, save: (v) => { disk = v },
  })
  const sync = startDraftExchange(store, request)
  return { store, sync, disk: () => disk }
}

it('hands off text, finished uploads and multiple new chats, including the active place, in both directions', async () => {
  const b = bridge()
  const a = device(b.request)
  const phone = device(b.request)
  await tick()
  a.store.write('new:home', { text: 'first' }, home)
  await tick(1)
  const key = a.store.fresh(home.place)
  a.store.write(key, { text: 'second', attachments: [file] }, home)
  await tick(3100)
  expect(phone.store.keyAt(home.place)).toBe(key)
  expect(phone.store.get().drafts[key]).toMatchObject({ text: 'second', attachments: [file] })
  expect(phone.store.get().drafts['new:home'].text).toBe('first')
  const project = { kind: 'project' as const, id: 'p' }
  phone.store.move(key, project)
  phone.store.write(key, { text: 'from phone' }, { place: project })
  phone.sync.wake(false)
  await tick(3000)
  expect(a.store.keyAt(project)).toBe(key)
  expect(a.store.keyAt(home.place)).not.toBe(key)
  expect(a.store.get().drafts[key].text).toBe('from phone')
  expect(b.request.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(2)
})

it('merges competing writes by field, preserves unrelated drafts and forgets a send across an offline restart', async () => {
  const b = bridge()
  const web = device(b.request)
  web.store.write('chat', { text: 'original' }, home)
  await tick()
  const phone = device(b.request)
  await tick()
  web.store.write('chat', { text: 'more' }, home)
  phone.store.write('chat', { attachments: [file] }, home)
  phone.store.write('other', { text: 'keep' }, home)
  await tick(4000)
  expect(b.get().chat).toMatchObject({ text: 'more', attachments: [file] })
  expect(web.store.get().drafts).toEqual(phone.store.get().drafts)
  phone.sync.stop()
  web.store.remove('chat')
  await tick()
  const reopened = device(b.request, phone.disk())
  await tick(3500)
  expect(reopened.store.get().drafts.chat).toBeUndefined()
  expect(Object.keys(b.get())).toEqual(['other'])
  const removed = reopened.store.discard('other')!
  await tick()
  expect(b.get()).toEqual({})
  reopened.store.undo(removed)
  await tick()
  web.sync.wake(true)
  await tick()
  expect(web.store.get().drafts.other.text).toBe('keep')
})

it('acknowledges only what left the device, even when typing continues during the request', async () => {
  const b = bridge()
  let finish!: () => void
  const wait = new Promise<void>((r) => { finish = r })
  const d = device(async (path, init) => {
    const result = await b.request(path, init)
    if (result.saved) await wait
    return result
  })
  await tick()
  d.store.write('chat', { text: 'started' }, home)
  await tick()
  d.store.write('chat', { text: 'continued' }, home)
  finish()
  await tick(5)
  expect(needsDraftSave(d.store.get())).toBe(true)
  await tick()
  expect(b.get().chat.text).toBe('continued')
  expect(needsDraftSave(d.store.get())).toBe(false)
})

it('does not resurrect a send after a lost write reply and a cold start', async () => {
  const b = bridge()
  const d = device(async (path, init) => {
    const result = await b.request(path, init)
    if (result.saved) throw new Error('offline')
    return result
  })
  await tick()
  d.store.write('chat', { text: 'sent' }, home)
  await tick()
  expect(b.get().chat.text).toBe('sent')
  d.store.remove('chat')
  d.store.write('chat', { text: 'second cleared draft' }, home)
  d.store.remove('chat')
  d.sync.wake(false)
  d.sync.stop()
  device(b.request, d.disk())
  await tick(1000)
  expect(b.get()).toEqual({})
})

it('keeps independent drafts from before sync and ignores a response after switching bridges', async () => {
  const b = bridge()
  const a = device(b.request)
  a.store.write('new:home', { text: 'web' }, home)
  await tick()
  const phone = device(b.request)
  phone.store.write('new:home', { text: 'phone' }, home)
  await tick()
  expect(Object.values(b.get()).map((d) => d.text).sort()).toEqual(['phone', 'web'])
  expect(phone.store.get().drafts[phone.store.keyAt(home.place)].text).toBe('phone')
  const changed = device(b.request)
  changed.sync.stop()
  const other = bridge()
  startDraftExchange(changed.store, other.request)
  await tick()
  expect(changed.store.get().drafts).toEqual({})
  expect(other.get()).toEqual({})
})

it('keeps independent replacements and never mixes their uploads after a shared draft was sent', async () => {
  const b = bridge()
  const a = device(b.request)
  const key = 'new:home'
  a.store.write(key, { text: 'old' }, home)
  await tick()
  const phone = device(b.request)
  await tick()
  a.store.remove(key)
  a.store.write(key, { text: 'new web', attachments: [file] }, home)
  await tick()
  phone.store.remove(key)
  phone.store.write(key, { text: 'new phone' }, home)
  await tick(4000)
  expect(Object.values(b.get())).toHaveLength(2)
  expect(Object.values(b.get())).toEqual(expect.arrayContaining([
    expect.objectContaining({ text: 'new phone', attachments: [] }), expect.objectContaining({ text: 'new web', attachments: [file] }),
  ]))
  expect(phone.store.get().drafts).toEqual(a.store.get().drafts)
})

it('preserves a concurrent attachment on send, and a concurrent text edit on move', async () => {
  const b = bridge()
  const a = device(b.request)
  const key = 'new:minted'
  a.store.write('chat', { text: 'sent' }, home)
  a.store.write(key, { text: 'original' }, home)
  await tick()
  const phone = device(b.request)
  await tick()
  a.store.write('chat', { attachments: [file] }, home)
  a.store.write(key, { text: 'edited' }, home)
  await tick()
  phone.store.write('chat', { text: 'sending this' }, home)
  phone.store.remove('chat')
  phone.store.move(key, { kind: 'project', id: 'p' })
  await tick(4000)
  expect(b.get().chat.attachments).toEqual([file])
  expect(b.get()[key]).toMatchObject({ text: 'edited', place: { kind: 'project', id: 'p' } })
})

it('does not bring back a draft cleared, replaced and sent between syncs', async () => {
  const b = bridge()
  const a = device(b.request)
  const key = 'new:home'
  a.store.write(key, { text: 'old' }, home)
  await tick()
  const phone = device(b.request)
  await tick()
  a.store.write('other', { text: 'other' }, home)
  await tick()
  phone.store.write(key, { text: '' }, home)
  phone.store.write(key, { text: 'new' }, home)
  phone.store.remove(key)
  await tick(4000)
  expect(Object.keys(b.get())).toEqual(['other'])
})

it('saves an upload that finishes after hiding, without background polling', async () => {
  const b = bridge()
  const a = device(b.request)
  await tick()
  a.sync.wake(false)
  a.store.write('chat', { attachments: [file] }, home)
  await tick(7000)
  expect(b.get().chat.attachments).toEqual([file])
  expect(b.request).toHaveBeenCalledTimes(2)
})

it('keeps an outbox-only follow-up local until its chat exists and retries after a failed read', async () => {
  const b = bridge()
  b.request.mockRejectedValueOnce(new Error('offline'))
  let unsent = true
  const store = createDraftStore(loadDrafts(null, null, 0), { now: Date.now, mint: () => 'key', save() {} })
  startDraftExchange(store, b.request, true, () => unsent)
  store.write('chat', { text: 'follow-up' }, home)
  await tick(2300)
  expect(b.get()).toEqual({})
  expect(store.get().drafts.chat.text).toBe('follow-up')
  unsent = false
  await tick(3100)
  expect(b.get().chat.text).toBe('follow-up')
})

it.each(['', 'local'])('keeps a pending upload with its own Home draft (%s) on a key collision', async (text) => {
  const b = bridge()
  const web = device(b.request)
  web.store.write('new:home', { text: 'phone' }, home)
  await tick()
  const a = device(b.request)
  const key = a.store.keyAt(home.place)
  if (text) a.store.write(key, { text }, home)
  a.store.uploading(key, home)
  await tick()
  const reserved = a.store.keyAt(home.place)
  expect(reserved).not.toBe(key)
  expect(a.store.isUploading(reserved)).toBe(true)
  a.store.uploading(null)
  a.store.write(reserved, { attachments: [file] }, home)
  await tick()
  expect(b.get()[reserved]).toMatchObject({ text, attachments: [file] })
  expect(b.get()[key]).toMatchObject({ text: 'phone', attachments: [] })
})
