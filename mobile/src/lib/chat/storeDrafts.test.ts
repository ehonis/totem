// The app's chat store, as the saved drafts rely on it: `onRefused` only for a
// refusal before the run starts, the same restore from `retryUnsent`, and
// `listAnswered` moving only on a list the bridge answered; and, for the composer's
// `$` (#378), a new chat's `$pin` and `$snooze` sent with its first message and a
// folder made from `$` that leaves the screen alone; and a run's events told to the
// screen once a frame. The store runs for
// real; React, React Native, the bridge calls and the toasts are stand-ins
// (loader hooks below), driven from `globalThis.__fake`.
import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

const SOURCES = {
  react: 'export const useSyncExternalStore = () => undefined',
  'react-native': "export const AppState = { currentState: 'active', addEventListener: () => ({ remove() {} }) }",
  toast: `
    export const pushError = (m) => { globalThis.__fake.toasts.push(String(m?.message || m)) }
    export const pushToast = (m) => { globalThis.__fake.toasts.push(String(m?.message || m)) }`,
  api: `
    const f = (name, fallback) => (...a) => (globalThis.__fake[name] || fallback)(...a)
    export class AuthError extends Error {}
    export const getThreadSummaries = f('getThreadSummaries', async () => ({ threads: [] }))
    export const getThreadPage = f('getThreadPage', async () => { throw new Error('offline') })
    export const peekThreadPage = () => undefined
    export const forgetCached = () => {}
    export const isAccountChanged = () => false
    export const onCurrentBridge = () => () => true
    export const putThread = async () => ({})
    export const deleteThread = async () => ({})
    export const getChatModels = async () => ({ models: [] })
    export const setProviderConfig = async () => ({})
    export const api = async () => ({})
    export const onTaskStatus = () => () => {}`,
  chatApi: `
    const f = (name, fallback) => (...a) => (globalThis.__fake[name] || fallback)(...a)
    const none = async () => ({})
    export const sendChat = f('sendChat', () => ({ done: new Promise(() => {}), detach() {} }))
    export const createProjectApi = f('createProjectApi', none)
    export const attachRun = () => ({ done: new Promise(() => {}), detach() {} })
    export const getRuns = async () => ({ runs: [] })
    export const listProjects = async () => ({ projects: [] })
    export const peekProjects = () => undefined
    export const stopChat = none, steerChat = none, decideApproval = none, changeQueue = none, getCapabilities = none, probeCapabilities = none,
      getProject = none, patchProjectApi = none, archiveProjectApi = none, restoreProjectApi = none, putProjectMemory = none,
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
const store = await import('./store.ts')

/** A send that answers through the returned controls: `event(e)` or `error(err)`. */
function bridgeRun() {
  const run = {}
  globalThis.__fake.sendChat = (_args, onEvent, onError) => {
    run.event = onEvent
    run.error = onError
    return { done: new Promise((r) => { run.end = r }), detach() {} }
  }
  return run
}
const refusal = (status, message = 'Busy') => Object.assign(new Error(message), { status })

beforeEach(() => {
  globalThis.__fake = { toasts: [] }
  items.clear()
})

test('onRefused: the bridge refusing before the run starts puts the draft back', () => {
  const run = bridgeRun()
  let refused = 0
  store.send({ threadId: 'r1', text: 'hello', kind: 'regular', onRefused: () => { refused++ } })
  run.error(refusal(400, 'Bad input'))
  assert.equal(refused, 1)
})

test('onRefused: not once the run has started, nor for a message that never reached the bridge', () => {
  let refused = 0
  const started = bridgeRun()
  store.send({ threadId: 'r2', text: 'hello', kind: 'regular', onRefused: () => { refused++ } })
  started.event({
    type: 'start', threadId: 'r2', seq: 1, provider: 'claude', mode: 'chat',
    userMessage: { id: 'u-r2', role: 'user', content: 'hello', createdAt: 1 },
    assistantMessage: { id: 'a-r2', role: 'assistant', content: '', parts: [], status: 'streaming', createdAt: 1 },
  })
  started.error(refusal(400, 'Failed later'))
  const lost = bridgeRun()
  store.send({ threadId: 'r3', text: 'hello', kind: 'regular', onRefused: () => { refused++ } })
  lost.error(new TypeError('Network request failed'))
  assert.equal(refused, 0)
  const unsent = store.getState().threads.find((t) => t.id === 'r3').messages.find((m) => m.role === 'user')
  assert.equal(unsent.unsent, true, 'it stays in the chat as Not sent')
})

test('retryUnsent: a retry the bridge refuses runs the same restore', async () => {
  const lost = bridgeRun()
  store.send({ threadId: 'r4', text: 'try again', kind: 'regular' })
  lost.error(new TypeError('Network request failed'))
  const retry = bridgeRun()
  let refused = 0
  await store.retryUnsent('r4', () => { refused++ })
  retry.error(refusal(409, 'Busy'))
  assert.equal(refused, 1)
})

test('listAnswered moves only when the bridge answers with a list', async () => {
  const before = store.listAnswered()
  globalThis.__fake.getThreadSummaries = async () => { throw new TypeError('Network request failed') }
  await store.syncThreads()
  assert.equal(store.listAnswered(), before, 'a failed pull is no answer')
  globalThis.__fake.getThreadSummaries = async () => ({ threads: '<html>Sign in</html>' })
  await store.syncThreads()
  assert.equal(store.listAnswered(), before, 'a captive page is no answer')
  globalThis.__fake.getThreadSummaries = async () => ({ threads: [] })
  await store.syncThreads()
  assert.equal(store.listAnswered(), before + 1)
})

test('`$pin` and `$snooze` go with a new chat’s first message, and only a new chat’s', () => {
  const sent = []
  globalThis.__fake.sendChat = (args) => { sent.push(args); return { done: new Promise(() => {}), detach() {} } }
  const until = Date.now() + 3_600_000
  store.send({ threadId: 'p1', text: 'later', kind: 'regular', pinned: true, snoozeUntil: until })
  assert.equal(sent[0].pinned, true)
  assert.equal(sent[0].snoozeUntil, until)
  const t = store.getState().threads.find((x) => x.id === 'p1')
  assert.deepEqual([t.pinned, t.snoozedUntil, t.snoozeHeld], [true, until, true], 'it shows pinned and snoozed at once')
  // A time already past snoozes nothing.
  store.send({ threadId: 'p2', text: 'now', kind: 'regular', snoozeUntil: Date.now() - 1000 })
  assert.equal(sent[1].snoozeUntil, undefined)
})

test('a `$snooze` first message says "Sent" only once the bridge starts it', () => {
  const run = bridgeRun()
  let started = 0
  store.send({ threadId: 's1', text: 'pay the invoice', kind: 'regular', snoozeUntil: Date.now() + 86_400_000, onStarted: () => { started++ } })
  assert.equal(started, 0)
  run.event({
    type: 'start', threadId: 's1', seq: 1, provider: 'claude', mode: 'chat',
    userMessage: { id: 'u-s1', role: 'user', content: 'pay the invoice', createdAt: 1 },
    assistantMessage: { id: 'a-s1', role: 'assistant', content: '', parts: [], status: 'streaming', createdAt: 1 },
  })
  assert.equal(started, 1)
})

test('a `$snooze` first message that never reaches the bridge is Not sent, not snoozed, and says so', async () => {
  const run = bridgeRun()
  let started = 0
  store.send({ threadId: 's2', text: 'pay the invoice', kind: 'regular', snoozeUntil: Date.now() + 86_400_000, onStarted: () => { started++ } })
  run.error(new TypeError('Network request failed'))
  const t = store.getState().threads.find((x) => x.id === 's2')
  assert.deepEqual([t.snoozedUntil, t.snoozeHeld], [undefined, undefined], 'out of Snoozed, where its Retry shows')
  assert.equal(t.messages.find((m) => m.role === 'user').unsent, true)
  assert.equal(started, 0)
  assert.match(globalThis.__fake.toasts.join('\n'), /Not sent, so not snoozed: “pay the invoice”/)
  // A retry sends a plain message.
  const sent = []
  globalThis.__fake.sendChat = (args) => { sent.push(args); return { done: new Promise(() => {}), detach() {} } }
  await store.retryUnsent('s2')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].snoozeUntil, undefined)
})

test('a `$snooze` first message the bridge refuses is not snoozed either, and its error is said', () => {
  for (const err of [refusal(400, 'Bad input'), refusal(409, 'Busy')]) {
    globalThis.__fake.toasts = []
    const run = bridgeRun()
    const id = `r-${err.status}`
    store.send({ threadId: id, text: 'pay the invoice', kind: 'regular', snoozeUntil: Date.now() + 86_400_000 })
    run.error(err)
    const t = store.getState().threads.find((x) => x.id === id)
    assert.deepEqual([t.snoozedUntil, t.snoozeHeld], [undefined, undefined], `${err.status}: out of Snoozed`)
    assert.match(globalThis.__fake.toasts.join('\n'), new RegExp(`“pay the invoice” wasn’t sent, so it isn’t snoozed: ${err.message}`), `${err.status}: said, not only on the reply`)
  }
})

test('a folder made from `$` leaves the screen where it is; New project still opens it', async () => {
  let n = 0
  globalThis.__fake.createProjectApi = async (body) => ({ project: { id: `f${++n}`, name: body.name, instructions: '', createdAt: 1, updatedAt: 1, ...(body.parentId ? { parentId: body.parentId } : {}) } })
  store.openProject(null)
  const made = await store.createProject({ name: 'Taxx' }, { open: false })
  assert.equal(made.id, 'f1')
  assert.equal(store.getState().projectId, null, 'the draft moves into it, not the screen')
  assert.ok(store.getState().projects.some((p) => p.id === 'f1'), 'it is listed at once')
  await store.createProject({ name: 'Opened' })
  assert.equal(store.getState().projectId, 'f2')
})

// A run's events change the state at once and tell the screen later (the store's
// notifySoon): told per word, the whole app redrew for each and the reply's text, let out
// by animation frame, never showed until the run ended.
function framed(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  let frames = []
  globalThis.requestAnimationFrame = (f) => { frames.push(f); return frames.length }
  globalThis.cancelAnimationFrame = () => { frames = [] }
  t.after(() => { delete globalThis.requestAnimationFrame; delete globalThis.cancelAnimationFrame })
  return { pending: () => frames.length, run: () => { const due = frames; frames = []; due.forEach((f) => f(0)) } }
}
function streaming(id) {
  const run = bridgeRun()
  store.send({ threadId: id, text: 'go', kind: 'regular' })
  run.event({
    type: 'start', threadId: id, seq: 1, provider: 'claude', mode: 'chat',
    userMessage: { id: `u-${id}`, role: 'user', content: 'go', createdAt: 1 },
    assistantMessage: { id: `a-${id}`, role: 'assistant', content: '', parts: [], status: 'streaming', createdAt: 1 },
  })
  return run
}
const reply = (id) => store.getState().threads.find((t) => t.id === id).messages.at(-1)

test('the open chat’s words are applied at once and told once a frame', (t) => {
  const frames = framed(t)
  const run = streaming('f1')
  store.setActive('f1')
  let told = 0
  t.after(store.subscribe(() => { told++ }))
  const runs = store.getState().runs
  for (let i = 2; i <= 41; i++) run.event({ type: 'delta', seq: i, text: `w${i} ` })
  assert.match(reply('f1').content, /^w2 .*w41 $/)
  assert.equal(told, 0)
  assert.equal(frames.pending(), 1)
  frames.run()
  assert.equal(told, 1)
  assert.equal(store.getState().runs, runs, 'where the stream has got to is no news')
  assert.equal(runs.f1.seq, 41, 'but it is kept, to attach again from')
  // A frame that never comes (the app in the background) is covered by a timer.
  run.event({ type: 'delta', seq: 42, text: 'x' })
  t.mock.timers.tick(100)
  assert.equal(told, 2)
})

test('another chat’s words are told at most every OTHER_RUN_MS; what waits on the owner at once', (t) => {
  const frames = framed(t)
  const run = streaming('f2')
  store.setActive('f1')
  frames.run()
  let told = 0
  t.after(store.subscribe(() => { told++ }))
  for (let i = 2; i <= 20; i++) run.event({ type: 'delta', seq: i, text: 'w ' })
  assert.equal(frames.pending(), 0)
  t.mock.timers.tick(store.OTHER_RUN_MS - 1)
  assert.equal(told, 0)
  t.mock.timers.tick(1)
  assert.equal(told, 1)
  run.event({ type: 'questions', seq: 21, part: { type: 'questions', id: 'q', status: 'pending', questions: [{ id: 'q1', question: 'Which?' }] } })
  assert.equal(told, 2)
})
