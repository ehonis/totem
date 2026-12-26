// Run with: node --test mcp/registry/live-names.test.ts
//
// How old a list of an app's tools may be before an "Always allow" or a switch is read or
// saved by it, and who waits for a new one. names-bridge.test.ts has the same in a real bridge.
import test, { afterEach, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { Gateway } from '../../mcp-gateway.ts'
import { appsToTellApart, claudeToolRules, normalizeToolState } from '../../providers/claude-tools.ts'
import { createLiveNames } from './live-names.ts'
import { rulesForRun, ruleToSave } from './names.ts'

const PREFIX = 'mcp__totem-gateway__'
const MINUTE = 60_000
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate) }

/** Apps that list what `tools` says when asked, a second later: null is one that never answers. */
function apps(tools: Record<string, string[] | null>) {
  const asked: string[] = []
  const connect = async (ids: string[]) => {
    const servers = Object.fromEntries(ids.map((id) => [id, { client: { async start() {}, async listTools() { return tools[id].map((name) => ({ name })) }, close() {} } }]))
    const gateway = new Gateway({ servers }, { builtins: false })
    await gateway.connectAll()
    return gateway
  }
  const live = createLiveNames({ ask: async (app) => {
    asked.push(app)
    await new Promise((r) => { if (tools[app]) setTimeout(r, 1000) })
    return connect([app])
  } })
  return { live, tools, asked, learn: async (...ids: string[]) => live.learn(await connect(ids), Date.now()) }
}
/** Runs `wait` with the clock moving until it is done, and says how long it took. */
async function timed<T>(wait: Promise<T>): Promise<[T, number]> {
  const from = Date.now()
  let over = false
  wait.finally(() => { over = true })
  for (await flush(); !over; await flush()) mock.timers.tick(250)
  return [await wait, Date.now() - from]
}
beforeEach(() => mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 }))
afterEach(() => mock.timers.reset())

const allowed = async (a: ReturnType<typeof apps>, rules: string[], connected = new Set(['desk'])) => rulesForRun(rules.map((r) => PREFIX + r), await a.live.read(connected), connected).map((r) => r.slice(PREFIX.length))

test('an app that was down when the others were read is asked on its own, and its rules are back once it answers', async () => {
  const a = apps({ mail: ['send'], desk: null })
  await a.learn('mail')
  a.tools.desk = ['desk_close']
  assert.deepEqual(await timed(allowed(a, ['desk__desk_close'])), [['desk__close'], 1000])
  assert.deepEqual(a.asked, ['desk'], 'and only that one')
  assert.deepEqual(await timed(allowed(a, ['desk__desk_close'])), [['desk__close'], 0])
})

test('an app that does not answer holds up one turn, not the next, and not another app', async () => {
  const a = apps({ desk: null, mail: ['mail_read'] })
  const both = new Set(['desk', 'mail'])
  const rules = ['desk__desk_close', 'mail__mail_read']
  assert.deepEqual(await timed(allowed(a, rules, both)), [['mail__read'], 3000])
  for (let turn = 0; turn < 3; turn++) assert.deepEqual(await timed(allowed(a, rules, both)), [['mail__read'], 0])
  assert.deepEqual(a.asked, ['desk', 'mail'])
})

test('one that fails or is slow is asked again a minute later, and the slow one is not waited for twice', async () => {
  const fails: (() => void)[] = []
  const live = createLiveNames({ ask: () => new Promise((_, no) => { fails.push(() => no(new Error('down'))) }) })
  const read = () => timed(live.read(['desk'])).then(([, ms]) => ms)
  const first = live.read(['desk'])
  fails[0]()
  await first
  assert.equal(await read(), 0)
  assert.equal(fails.length, 1, 'not on every turn')
  mock.timers.tick(MINUTE)
  assert.equal(await read(), 3000)
  mock.timers.tick(5000)
  fails[1]()
  await flush()
  mock.timers.tick(MINUTE)
  assert.equal(await read(), 0, 'asked, but nobody waits: it was slow the last time')
  assert.equal(fails.length, 3)
})

test('an old list allows nothing by itself: the app is asked again after ten minutes', async () => {
  const a = apps({ desk: ['close'] })
  await a.learn('desk')
  assert.deepEqual(await allowed(a, ['desk__desk_close', 'desk__close']), ['desk__close'])
  // `close` goes and `desk_close` comes: the same listed name, another tool.
  a.tools.desk = ['desk_close']
  mock.timers.tick(10 * MINUTE)
  assert.deepEqual((await timed(allowed(a, ['desk__close'])))[0], [])
  assert.deepEqual(await allowed(a, ['desk__desk_close']), ['desk__close'])
  a.tools.desk = null
  mock.timers.tick(10 * MINUTE)
  assert.deepEqual((await timed(allowed(a, ['desk__desk_close'])))[0], [], 'and with no answer it asks him again')
})

test('a switch denies one of two near names only by today\'s list, and both by an old one', async () => {
  const state = normalizeToolState({ disabled: { servers: [], tools: [PREFIX + 'desk__desk_close'] } })
  const a = apps({ desk: ['desk_close', 'close'] })
  const denied = async () => claudeToolRules(state, (await timed(a.live.read(appsToTellApart(state, a.live.last))))[0]).deny.map((r) => r.slice(PREFIX.length)).filter((n) => n !== 'desk__desk-close').sort()
  assert.deepEqual(await denied(), ['desk__close', 'desk__desk_close'], 'nothing known')
  assert.deepEqual(a.asked, [], 'and nothing to tell apart, so nothing is asked')
  await a.learn('desk')
  assert.deepEqual(await denied(), ['desk__desk_close'])
  // Without `close`, the one he switched off is listed as `desk__close`.
  a.tools.desk = ['desk_close']
  mock.timers.tick(10 * MINUTE)
  assert.deepEqual(await denied(), ['desk__close', 'desk__desk_close'])
  // The accounts' own lists say there are two before anything was asked here.
  const pulled = normalizeToolState({ ...state, accounts: { claude: { servers: [{ name: 'totem-gateway', tools: ['desk__desk_close', 'desk__close'] }] } } })
  assert.deepEqual([...appsToTellApart(pulled)], ['desk'])
})

test('an "Always allow" is saved by a list made after it was asked, and not at all for a name that changed hands', async () => {
  const a = apps({ desk: ['desk_close'] })
  await a.learn('desk')
  const connected = new Set(['desk'])
  /** A run starts, asks to use `tool` a second later, and he says always. */
  const always = async (tool: string, meanwhile = () => {}) => {
    mock.timers.tick(1000)
    const runFrom = Date.now()
    mock.timers.tick(1000)
    meanwhile()
    const [names] = await timed(a.live.asOf(['desk'], { since: Date.now(), runFrom }))
    return ruleToSave(PREFIX + tool, names, connected)?.slice(PREFIX.length) ?? null
  }
  assert.equal(await always('desk__close'), 'desk__desk_close')
  // Before the run or during it, nobody here can tell: the run may have either tool under this name.
  assert.equal(await always('desk__close', () => { a.tools.desk = ['desk_close', 'close'] }), null)
  assert.equal(await always('desk__close'), 'desk__close', 'the next reply knows')
  assert.equal(await always('desk__gone'), null)
  a.tools.desk = null
  assert.equal(await always('desk__close'), null)
})

test('the first list of an app does not say which of two near names a reply already running was asked about', async () => {
  const connected = new Set(['desk'])
  const a = apps({ desk: ['desk_close', 'close', 'desk_open'] })
  const always = async (tool: string, runFrom: number) =>
    ruleToSave(PREFIX + tool, (await timed(a.live.asOf(['desk'], { since: Date.now(), runFrom })))[0], connected)?.slice(PREFIX.length) ?? null
  // No list from before the reply, which may have had `desk_close` as `desk__close`.
  const before = Date.now()
  mock.timers.tick(MINUTE)
  assert.equal(await always('desk__close', before), null)
  assert.equal(await always('desk__close', before), null, 'nor when he is asked again in that reply')
  assert.equal(await always('desk__desk_close', before), 'desk__desk_close', 'a name only one tool can have')
  assert.equal(await always('desk__open', before), 'desk__desk_open', 'and one with no other beside it')
  mock.timers.tick(1000)
  assert.equal(await always('desk__close', Date.now()), 'desk__close', 'a later reply has the list as it is')
})

test('a changed connection forgets its list, and one still on its way in says nothing', async () => {
  const a = apps({ desk: ['desk_close'] })
  await a.learn('desk')
  const late = a.live.asOf(['desk'], { since: Date.now() + 1, runFrom: 0 })
  mock.timers.tick(500)
  a.live.forget()
  await timed(late)
  assert.equal(a.live.last.ownName('desk__close'), null)
  assert.deepEqual((await timed(allowed(a, ['desk__desk_close'])))[0], ['desk__close'])
})
