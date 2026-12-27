// When the Inbox reads its list, and which answer it keeps. The real screen runs here: its JSX is compiled with the repo's TypeScript, and React,
// the router and the bridge are the small stand-ins below (CI's bridge job has no app packages).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import * as card from './card.ts'
import * as refresh from './refresh.ts'

const source = readFileSync(new URL('./InboxScreen.tsx', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText

const settle = () => new Promise((done) => setImmediate(done))

function openInbox() {
  const phone: any = { focus: undefined, reads: 0, waiting: [], read: async () => ({ items: phone.waiting }), toasts: [] }
  const slots: any[] = []
  const appListeners = new Set<(state: string) => void>()
  let at = 0
  let shown = false
  let dirty = false
  let effects: (() => void)[] = []
  let tree: any

  const changed = (was: any[] | undefined, now: any[] | undefined) => !was || !now || was.length !== now.length || now.some((v, i) => !Object.is(v, was[i]))
  const slot = (make: () => any) => (slots[at++] ??= make())
  const effect = (run: () => any, deps?: any[], onFocus = false) => {
    const s = slot(() => ({ onFocus }))
    if (changed(s.deps, deps)) effects.push(() => { s.stop?.(); s.run = run; s.stop = !onFocus || shown ? run() : undefined })
    s.deps = deps
  }
  const react = {
    useState: (first: any) => {
      const s = slot(() => ({ value: typeof first === 'function' ? first() : first }))
      s.set ??= (next: any) => { s.value = typeof next === 'function' ? next(s.value) : next; dirty = true }
      return [s.value, s.set]
    },
    useRef: (current: any) => slot(() => ({ current })),
    useCallback: (fn: any, deps: any[]) => {
      const s = slot(() => ({}))
      if (changed(s.deps, deps)) Object.assign(s, { fn, deps })
      return s.fn
    },
    useEffect: effect,
  }
  const element = (type: any, props: any, key?: any) => ({ type, props, key })
  const modules: Record<string, any> = {
    react,
    'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'Fragment' },
    'react-native': {
      StyleSheet: { create: (s: any) => s }, View: 'View', ScrollView: 'ScrollView', RefreshControl: 'RefreshControl',
      AppState: { addEventListener: (_: string, fn: any) => { appListeners.add(fn); return { remove: () => appListeners.delete(fn) } } },
    },
    'expo-router': { useLocalSearchParams: () => ({ focus: phone.focus }), useFocusEffect: (fn: any) => effect(fn, [fn], true), router: {} },
    '../../lib/api': {
      ApiError: class extends Error {}, AuthError: class extends Error {},
      getInbox: () => { phone.reads++; return phone.read() },
      getApprovalCodeStatus: async () => null,
      resolveInboxItem: async () => ({}),
      releaseInboxItem: async () => ({}),
    },
    '../../lib/toast': { pushError: (message: string) => phone.toasts.push(message) },
    '../../lib/approvalCode': { approvalBanner: () => null, useHasApprovalCode: () => true, APPROVAL_REFUSALS: new Set() },
    './card': card,
    './refresh': refresh,
  }
  // The rest does nothing here, the badge and confirms included.
  const inert: any = new Proxy(function () {}, { get: (_, key) => (key === '__esModule' ? true : key === Symbol.toPrimitive ? () => '' : inert), apply: () => inert })
  const exports: any = {}
  new Function('require', 'exports', compiled)((name: string) => modules[name] ?? inert, exports)

  const draw = () => {
    do {
      dirty = false
      at = 0
      tree = exports.default()
      const due = effects
      effects = []
      due.forEach((run) => run())
    } while (dirty)
  }
  const update = async (change = () => {}) => { change(); draw(); await settle(); draw() }
  const cards = (node: any): any[] => (Array.isArray(node) ? node.flatMap((n) => cards(n))
    : typeof node !== 'object' || !node?.props ? [] : node.props.item ? [node.props] : cards(node.props.children))
  const onFocusChange = (now: boolean) => {
    shown = now
    for (const s of slots) if (s?.onFocus) { s.stop?.(); s.stop = now ? s.run() : undefined }
  }

  return {
    phone,
    update,
    show: () => update(() => onFocusChange(true)),
    leave: () => update(() => onFocusChange(false)),
    text: () => JSON.stringify(tree, (_, v) => (typeof v === 'function' ? undefined : v)),
    app: (state: string) => update(() => appListeners.forEach((fn) => fn(state))),
    listed: () => cards(tree).map((c) => c.item.id),
    card: (id: string) => cards(tree).find((c) => c.item.id === id),
  }
}

const proposal = (id: string) => ({ id, title: id, kind: 'todo', destination: 'Tasks' })

test('a proposal staged after the Inbox was first opened is listed when he comes back to it', async () => {
  const inbox = openInbox()
  inbox.phone.waiting = [proposal('P1')]
  await inbox.show()
  assert.deepEqual([inbox.listed(), inbox.phone.reads], [['P1'], 1])

  await inbox.leave()
  inbox.phone.waiting = [proposal('P1'), proposal('P2')]
  await inbox.app('active')
  assert.equal(inbox.phone.reads, 1, 'nothing is read while another page is in front')
  await inbox.show()
  assert.deepEqual([inbox.listed(), inbox.phone.reads], [['P1', 'P2'], 2])
})

test('with the Inbox in view, a new proposal shows when the app comes back or its notification is tapped', async () => {
  const inbox = openInbox()
  await inbox.show()
  assert.deepEqual(inbox.listed(), [])

  inbox.phone.waiting = [proposal('P1')]
  await inbox.app('background')
  assert.equal(inbox.phone.reads, 1)
  await inbox.app('active')
  assert.deepEqual(inbox.listed(), ['P1'])

  inbox.phone.waiting = [proposal('P1'), proposal('P2')]
  await inbox.update(() => { inbox.phone.focus = 'P2' })
  assert.deepEqual([inbox.listed(), inbox.card('P2')?.focused], [['P1', 'P2'], true])
})

// Each read waits until the test answers it, in whatever order.
function slowReads(inbox: ReturnType<typeof openInbox>) {
  const reads: { answer: (items: any[]) => Promise<void>; fail: (message: string) => Promise<void> }[] = []
  inbox.phone.read = () => new Promise((done, failed) => {
    reads.push({
      answer: (items) => inbox.update(() => done({ items })),
      fail: (message) => inbox.update(() => failed(new Error(message))),
    })
  })
  return reads
}

test('a slow read that answers or fails after a newer one changes nothing', async () => {
  const inbox = openInbox()
  const reads = slowReads(inbox)
  await inbox.show()
  await inbox.leave()
  await inbox.show()
  await inbox.app('active')
  assert.equal(reads.length, 3)
  await reads[0].answer([])
  assert.match(inbox.text(), /Loading your inbox/, 'still loading until the newest answers')
  await reads[2].answer([proposal('P1')])
  await reads[1].fail('timed out')
  assert.deepEqual([inbox.listed(), inbox.phone.toasts], [['P1'], []])
})

test('what he decides or releases while a read is on its way is not undone by it', async () => {
  const p1 = proposal('P1')
  const held = { ...proposal('P2'), held: { id: 'P0', deniedAt: 0 } }
  const inbox = openInbox()
  inbox.phone.waiting = [p1, held]
  await inbox.show()
  await inbox.leave()

  const reads = slowReads(inbox)
  await inbox.show()
  await inbox.card('P1').onResolve(p1, 'deny')
  await reads[0].answer([p1, held])
  assert.deepEqual(inbox.listed(), ['P2'])
  await inbox.card('P2').onRelease(held)
  await reads[1].answer([held])
  assert.equal(inbox.card('P2').item.held, null)
  await reads[2].answer([proposal('P2'), proposal('P3')])
  assert.deepEqual(inbox.listed(), ['P2', 'P3'])
})

test('coming back to an empty Inbox says it is loading until the new read answers', async () => {
  const inbox = openInbox()
  await inbox.show()
  assert.match(inbox.text(), /Nothing is waiting on you/)
  await inbox.leave()
  slowReads(inbox)
  await inbox.show()
  assert.match(inbox.text(), /Loading your inbox/)
})

test('deciding the last proposal after a failed re-read does not say the Inbox could not load', async () => {
  const inbox = openInbox()
  inbox.phone.waiting = [proposal('P1')]
  await inbox.show()
  const reads = slowReads(inbox)
  await inbox.app('active')
  await reads[0].fail('Network request failed')
  await inbox.card('P1').onResolve(proposal('P1'), 'deny')
  await inbox.update()
  assert.match(inbox.text(), /Nothing is waiting on you/)
})
