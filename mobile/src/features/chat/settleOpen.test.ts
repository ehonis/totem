// Settling the chat on the chat screen opens the next chat in the drawer's order
// (threadOps.ts settleThread over the drawer's published list); settling another chat,
// or one with the chat screen not showing, moves nothing; the drawer's Undo line un-settles it
// and brings him back while he is still where it put him. The app's
// store runs for real; React, the bridge calls and the toasts are stand-ins (loader hooks
// below, the same as lib/chat/storeDrafts.test.ts).
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { readFileSync } from 'node:fs'

const SOURCES = {
  react: 'export const useSyncExternalStore = () => undefined, useEffect = () => {}, useState = (v) => [typeof v === "function" ? v() : v, () => {}]',
  'react-native': "export const AppState = { currentState: 'active', addEventListener: () => ({ remove() {} }) }",
  toast: `
    export const pushError = (m) => { globalThis.__fake.toasts.push(String(m?.message || m)) }
    export const pushToast = (m, _kind, opts) => { globalThis.__fake.toasts.push(String(m?.message || m)); globalThis.__fake.lastToast = opts }`,
  api: `
    const f = (name, fallback) => (...a) => (globalThis.__fake[name] || fallback)(...a)
    export class AuthError extends Error {}
    export const getThreadSummaries = f('getThreadSummaries', async () => ({ threads: [] }))
    export const getThreadPage = f('getThreadPage', async () => { throw new Error('offline') })
    export const peekThreadPage = () => undefined
    export const forgetCached = () => {}
    export const isAccountChanged = () => false
    export const onCurrentBridge = () => () => !globalThis.__fake.switched
    export const putThread = f('putThread', async (t) => { (globalThis.__fake.puts ||= []).push(t); return {} })
    export const deleteThread = async () => ({})
    export const getChatModels = async () => ({ models: [] })
    export const setProviderConfig = async () => ({})
    export const api = async () => ({})
    export const onTaskStatus = () => () => {}`,
  chatApi: `
    const f = (name, fallback) => (...a) => (globalThis.__fake[name] || fallback)(...a)
    const none = async () => ({})
    export const sendChat = f('sendChat', () => ({ done: new Promise(() => {}), detach() {} }))
    export const attachRun = () => ({ done: new Promise(() => {}), detach() {} })
    export const getRuns = async () => ({ runs: [] })
    export const listProjects = async () => ({ projects: [] })
    export const peekProjects = () => undefined
    export const stopChat = none, steerChat = none, decideApproval = none, changeQueue = f('changeQueue', none), getCapabilities = none, probeCapabilities = none,
      getProject = none, createProjectApi = none, patchProjectApi = none, archiveProjectApi = none, restoreProjectApi = none, putProjectMemory = none,
      addProjectFilesApi = none, removeProjectFilesApi = none, moveProjectMemoryApi = none, moveProjectFilesApi = none`,
}
const hooks = `
const SOURCES = ${JSON.stringify(SOURCES)}
const BY_PATH = [['/lib/chat/api.ts', 'chatApi'], ['/lib/api.ts', 'api'], ['/lib/toast.ts', 'toast']]
export async function resolve(specifier, context, next) {
  if (specifier === 'react' || specifier === 'react-native') return { url: 'stub:' + specifier, shortCircuit: true }
  let r
  if (specifier.startsWith('.') && !/\\.[cm]?[jt]sx?$/.test(specifier)) {
    try { r = await next(specifier + '.ts', context) } catch { r = await next(specifier + '.tsx', context) }
  } else r = await next(specifier, context)
  for (const [suffix, name] of BY_PATH) if (r.url.endsWith(suffix)) return { url: 'stub:' + name, shortCircuit: true }
  return r
}
export async function load(url, context, next) {
  if (url.startsWith('stub:')) return { format: 'module', source: SOURCES[url.slice(5)], shortCircuit: true }
  return next(url, context)
}`
register(`data:text/javascript,${encodeURIComponent(hooks)}`, import.meta.url)

const items = new Map()
globalThis.localStorage = {
  getItem: (k) => (items.has(k) ? items.get(k) : null),
  setItem: (k, v) => { items.set(k, String(v)) },
  removeItem: (k) => { items.delete(k) },
  clear: () => items.clear(),
}
globalThis.__fake = { toasts: [] }
const store = await import('../../lib/chat/store.ts')
const ops = await import('./threadOps.ts')
const { drawnOrder, sidebarLists } = await import('../../lib/chat/sidebar.ts')
const dock = await import('../work/undoDockState.ts')

const HOUR = 3_600_000
const now = Date.now()
const chat = (id, ago, extra = {}) => ({
  id, kind: 'regular', title: id, createdAt: now - 10 * HOUR, updatedAt: now - ago * HOUR, messageCount: 2,
  messages: [{ id: `${id}-u`, role: 'user', content: 'hi', createdAt: now - ago * HOUR }],
  ...extra,
})

/** The drawer as ChatsNav publishes it, read from the store as it draws it (Recent). */
function drawer(scope = 'all', showing = true, drawerOpen = true) {
  const s = store.getState()
  const lists = sidebarLists(s.threads, { now: Date.now(), autoDays: 3, live: (id) => !!s.runs[id], openId: showing ? s.activeId : null, activeId: s.activeId, scope, projects: s.projects })
  ops.publishDrawn({ order: drawnOrder(lists), scope, showing })
  dock.setDrawerOpen(drawerOpen)
}
function open(id, scope, showing, drawerOpen) { store.setActive(id); drawer(scope, showing, drawerOpen) }
const active = () => store.getState().activeId

beforeEach(() => {
  globalThis.__fake = { toasts: [] }
  items.clear()
  const s = store.getState()
  s.threads = [chat('a', 1), chat('b', 2), chat('c', 3), chat('d', 4, { projectId: 'acme' })]
  s.projects = [{ id: 'acme', name: 'Acme', instructions: '', createdAt: 0, updatedAt: 0 }]
  s.runs = {}
  s.activeId = null
  s.projectId = null
  ops.publishDrawn(null)
  dock.showUndo(null)
})

test('settling the open chat opens the row below it, and the last one the row above', () => {
  open('b')
  assert.equal(ops.settleThread('b'), true)
  assert.equal(active(), 'c')
  assert.equal(store.getState().threads.find((t) => t.id === 'b').settledOverride, 'settled')
  open('d')
  ops.settleThread('d')
  assert.equal(active(), 'c')
})

test('the only chat in the scope goes to the scope’s new chat', () => {
  open('d', 'acme')
  ops.settleThread('d')
  assert.equal(active(), null)
  assert.equal(store.getState().projectId, 'acme')
})

const undoLine = () => dock.currentUndo()

test('the drawer’s Undo line says what settled, un-settles it and brings him back', () => {
  open('a')
  ops.settleThread('a')
  assert.equal(active(), 'b')
  assert.equal(undoLine().text, 'Settled “a”')
  assert.equal(undoLine().where, 'drawer', 'settled from the open drawer: its Undo is in the drawer')
  assert.equal(globalThis.__fake.lastToast, undefined, 'no toast, which the app would drop')
  undoLine().action.run()
  assert.equal(active(), 'a')
  assert.equal(store.getState().threads.find((t) => t.id === 'a').settledOverride, undefined)
})

test('Undo keeps a finished chat in play when the page still says settled', async () => {
  open('a')
  await store.loadThread('a')
  const current = () => store.getState().threads.find(t => t.id === 'a')
  current().doneAt = now
  ops.settleThread('a')
  const stale = current()
  globalThis.__fake.getThreadPage = async () => ({ ...stale, history: { hasMore: false, before: null } })
  undoLine().action.run()
  await store.loadThread('a')
  assert.equal(active(), 'a')
  assert.equal(current().settledOverride, 'active')
})

for (const after of ['send', 'stop', 'switch account']) {
  test(`a reply while Undo is saving — ${after}`, async () => {
    const first = Promise.withResolvers()
    const order = []
    globalThis.__fake.putThread = t => { order.push(t.settledOverride); return first.promise }
    globalThis.__fake.sendChat = () => { order.push('reply'); return { done: new Promise(() => {}), detach() {} } }
    open('a')
    const original = store.getState().threads.find(t => t.id === 'a')
    original.doneAt = now
    ops.settleThread('a')
    undoLine().action.run()
    store.send({ threadId: 'a', text: 'Follow up' })
    if (after === 'send') {
      globalThis.__fake.changeQueue = async () => { order.push('queue'); return { queue: [] } }
      await store.queueMessage('a', 'Second')
    }
    if (after === 'stop') store.stop('a')
    if (after === 'switch account') globalThis.__fake.switched = true
    first.resolve({})
    await new Promise(resolve => setImmediate(resolve))
    if (after === 'send') assert.deepEqual(order, ['settled', 'active', 'reply'])
    if (after === 'stop') {
      assert.deepEqual(order, ['settled', 'active'])
      assert.equal(store.hasUnsent('a'), true)
      globalThis.__fake.getThreadSummaries = async () => ({ threads: [{ ...original, summary: true }] })
      await store.retryUnsent('a')
      assert.deepEqual(order, ['settled', 'active', 'reply'])
    }
    if (after === 'switch account') assert.deepEqual(order, ['settled'])
    store.discardUnsent('a')
  })
}

test('Retry sends repeated text when the summary still contains the previous message', async () => {
  const original = store.getState().threads.find(t => t.id === 'a')
  original.messages[0].createdAt = Date.now() - 1000
  let sends = 0
  globalThis.__fake.sendChat = (_, _event, onError) => {
    if (++sends === 1) queueMicrotask(() => onError(new Error('Lost connection')))
    return { done: new Promise(() => {}), detach() {} }
  }
  store.send({ threadId: 'a', text: original.messages[0].content })
  await Promise.resolve()
  globalThis.__fake.getThreadSummaries = async () => ({ threads: [{ ...original, summary: true }] })
  await store.retryUnsent('a')
  assert.equal(sends, 2)
  store.discardUnsent('a')
})

test('Retry recognises an accepted reply even before the page refreshes', async () => {
  let sends = 0
  let disconnect
  globalThis.__fake.sendChat = (_, _event, onError) => {
    sends++
    disconnect = onError
    return { done: new Promise(() => {}), detach() {} }
  }
  open('a')
  const original = store.getState().threads.find(t => t.id === 'a')
  store.send({ threadId: 'a', text: 'Follow up' })
  disconnect(new Error('Lost connection'))
  assert.equal(store.hasUnsent('a'), true)
  const received = { id: 'server-id', role: 'user', content: 'Follow up', createdAt: Date.now() }
  globalThis.__fake.getThreadSummaries = async () => ({ threads: [{ ...original, summary: true, messages: [received] }] })
  await store.retryUnsent('a')
  assert.equal(sends, 1)
  assert.equal(store.hasUnsent('a'), false)
  const last = store.getState().threads.find(t => t.id === 'a').messages.at(-1)
  assert.equal(last.id, 'server-id')
  assert.ok(!last.unsent)
})

test('Undo from the scope’s new chat brings him back too', () => {
  open('d', 'acme')
  ops.settleThread('d')
  assert.equal(active(), null)
  undoLine().action.run()
  assert.equal(active(), 'd')
})

test('Undo after he has moved on un-settles the chat but leaves him where he is', () => {
  open('b')
  ops.settleThread('b')
  assert.equal(active(), 'c')
  open('a')
  undoLine().action.run()
  assert.equal(active(), 'a')
  assert.equal(store.getState().threads.find((t) => t.id === 'b').settledOverride, undefined)
  // Or onto another screen, still on the chat it moved him to.
  open('b')
  ops.settleThread('b')
  drawer('all', false)
  undoLine().action.run()
  assert.equal(active(), 'c')
})

test('settling another chat, or the open one with the chat screen not showing, moves nothing', () => {
  open('a')
  ops.settleThread('c')
  assert.equal(active(), 'a')
  open('b', 'all', false)
  ops.settleThread('b')
  assert.equal(active(), 'b')
  assert.equal(store.getState().threads.find((t) => t.id === 'b').settledOverride, 'settled')
})

test('settled with the drawer closed (the chat’s title menu), its Undo docks on the chat screen it lands on', () => {
  open('b', 'all', true, false)
  ops.settleThread('b')
  assert.equal(active(), 'c')
  assert.equal(undoLine().where, 'chat', 'never in the closed drawer, where it would run out unseen')
  undoLine().action.run()
  assert.equal(active(), 'b')
  // The scope's new chat is a chat screen too.
  open('d', 'acme', true, false)
  ops.settleThread('d')
  assert.equal(active(), null)
  assert.equal(undoLine().where, 'chat')
})

test('the line is drawn where he can see it: a chat line moves into the drawer while it is open, and back', () => {
  open('b', 'all', true, false)
  ops.settleThread('b')
  const line = undoLine()
  assert.equal(dock.dockOf(line, false), 'chat')
  assert.equal(dock.dockOf(line, true), 'drawer', 'drawer swiped open over the chat: the line follows')
  assert.equal(dock.dockOf({ id: 1, text: 'Draft discarded' }, false), 'drawer', 'a drawer line stays in the drawer')
  dock.setDrawerOpen(true)
  assert.equal(dock.dockOf(undoLine(), dock.isDrawerOpen()), 'drawer')
  assert.equal(undoLine(), line, 'one line, not a copy per dock')
})

test('the chat screen mounts a chat dock, and a dock draws only the lines dockOf gives it', () => {
  const here = new URL('.', import.meta.url)
  const screen = readFileSync(new URL('ChatScreen.tsx', here), 'utf8')
  assert.match(screen, /<DockedUndo where="chat" \/>/, 'ChatScreen draws the chat dock')
  const docked = readFileSync(new URL('../work/undoDock.tsx', here), 'utf8')
  assert.match(docked, /if \(!undo \|\| dockOf\(undo, open\) !== where\) return null/, 'DockedUndo filters by dockOf')
})
