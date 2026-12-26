import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createDayEdit, createDayEditors, dayChanges, STORED, type DaySave } from './dayEdit.ts'

const read = (file: string) => readFileSync(join(import.meta.dirname, '../../../..', file), 'utf8')
const metric = { label: 'Minutes', parts: [{ key: 'audio' }, { key: 'text' }] }
const opening = { count: 2, note: 'kept', value: 22, parts: { audio: 12, text: 10 } }
const draft = { count: 2, note: 'kept', value: '22', parts: { audio: '12', text: '10' } }

test('web and mobile keep an edit ID through retries and give an independent edit its own ID', () => {
  assert.equal(read('web/src/habits/dayEdit.ts'), read('mobile/src/lib/habits/dayEdit.ts'))
  for (const delta of [-1, 1]) {
    const serialize = createDayEdit(opening)
    const changed = { ...draft, count: opening.count + delta }
    const first = serialize(changed, metric)
    assert.ok(first.editId)
    assert.deepEqual(serialize(changed, metric), { editId: first.editId, delta })
    assert.equal(serialize({ ...changed, note: 'later' }, metric).editId, first.editId)
    assert.notEqual(createDayEdit(opening)(changed, metric).editId, first.editId)
  }
})

test('an untouched number or blank is omitted when only the note or count changed', () => {
  assert.deepEqual(dayChanges(opening, draft, metric), {})
  assert.deepEqual(dayChanges(opening, { ...draft, note: ' new ', value: '22.0' }, metric), { note: 'new' })
  assert.deepEqual(dayChanges(opening, { ...draft, count: 1 }, metric), { delta: -1 })
  assert.deepEqual(dayChanges(undefined, { count: 1, note: '', value: '', parts: {} }, metric), { delta: 1 })
})

test('explicit corrections and clears affect only edited readings', () => {
  assert.deepEqual(dayChanges(opening, { ...draft, value: '0' }, metric), { value: 0 })
  assert.deepEqual(dayChanges(opening, { ...draft, value: '27' }, metric), { value: 27 })
  assert.deepEqual(dayChanges(opening, { ...draft, value: ' ', note: '', parts: { audio: '', text: '10' } }, metric),
    { value: null, note: '', parts: { audio: null } })
  assert.throws(() => dayChanges(opening, { ...draft, value: 'bad' }, metric), /Minutes must be a number/)
  assert.throws(() => dayChanges(opening, { ...draft, parts: { audio: 'bad' } }, metric), /Breakdown/)
})

const date = '2026-03-08'
const snapshot = (count: number) => ({
  today: date,
  dayEdits: 1,
  entries: { [date]: { spanish: { ...opening, count, value: 27, note: 'later' } } },
})
const noop = () => {}

test('close before settlement, a failed refresh and an independent identical step keep the original intent', async () => {
  for (const delta of [-1, 1]) {
    const posts: DaySave[] = []
    const lost = Promise.withResolvers<ReturnType<typeof snapshot>>()
    const editors = createDayEditors(async fields => {
      posts.push(fields)
      if (posts.length === 1) return lost.promise
      return snapshot(2 + 2 * delta)
    }, async () => { throw new Error('offline') })
    // Every screen reads the habits before a sheet opens; that read says the bridge keeps receipts.
    await editors.read(async () => ({ today: date, dayEdits: 1, entries: { [date]: { spanish: opening } } }), 371)
    const first = editors.open('spanish', date, opening)
    const changed = { ...draft, count: 2 + delta }
    const saving = first.save(changed, metric, noop)
    const reopened = editors.open('spanish', date, opening)
    assert.deepEqual(reopened.draft, changed)
    await assert.rejects(within(reopened.save(changed, metric, noop)), /still saving/)
    lost.reject(new Error('lost'))
    await assert.rejects(saving, /lost/)
    // The same step on another device says nothing about delivery of ours.
    const other = snapshot(2 + delta)
    await editors.read(Promise.resolve(other), 40)
    const retry = editors.open('spanish', date, other.entries[date].spanish)
    await retry.save(retry.draft, metric, noop)
    assert.deepEqual(posts[1], posts[0])
    assert.equal(posts[1].delta, delta)
    const next = editors.open('spanish', date, opening)
    assert.equal(next.draft.count, 2 + 2 * delta)
    await next.save({ ...next.draft, count: next.draft.count + 1 }, metric, noop)
    assert.notEqual(posts[2].editId, posts[0].editId)
    assert.equal(posts[2].delta, 1)
  }
})

// A bridge with day-edit receipts: the same ID and body replays, writes commit in arrival order.
type Year = { today: string; dayEdits?: number; habits: { id: string; createdAt: string }[]; entries: Record<string, Record<string, any>> }
// `old` is a bridge from before receipts: it commits and ignores the ID. Set it
// false to restart the bridge on a version that keeps them (with none for before).
// `checks`: the bridge compares a sheet's habitCreatedAt, as this PR's bridge does. Off by
// default, so the other tests pin what the client itself refuses before posting.
// The bridge reads a blank creation time as the epoch.
const EPOCH = new Date(0).toISOString()
const epochOf = (createdAt: unknown) => typeof createdAt === 'string' && createdAt.trim() ? createdAt : EPOCH
function bridge(counts: Record<string, number>, { old = false, checks = false } = {}) {
  const days: Record<string, any> = Object.fromEntries(Object.entries(counts).map(([id, count]) => [id, { count }]))
  const receipts = new Map<string, string>()
  const habits = Object.keys(counts).map(id => ({ id, createdAt: 'a' }))
  const self = {
    old, days, habits, posts: [] as any[],
    year(): Year {
      return {
        today: date, ...(self.old ? {} : { dayEdits: 1 }), habits: habits.map(h => ({ ...h })), entries: { [date]: structuredClone(days) },
      }
    },
    commit(fields: any): Year {
      self.posts.push(fields)
      const { editId: sentId, id, date: _, ...rest } = fields
      const editId = self.old ? undefined : sentId
      if (!habits.some(h => h.id === id)) throw Object.assign(new Error('unknown habit'), { status: 404 })
      if (editId && receipts.has(editId)) {
        if (receipts.get(editId) !== JSON.stringify(rest)) throw Object.assign(new Error('HTTP 409'), { status: 409 })
        return self.year()
      }
      if (checks && !self.old && rest.habitCreatedAt !== undefined && epochOf(habits.find(h => h.id === id)!.createdAt) !== epochOf(rest.habitCreatedAt)) {
        throw Object.assign(new Error('HTTP 409'), { status: 409 })
      }
      const day = days[id] ??= { count: 0 }
      day.count = Math.max(0, day.count + (fields.delta ?? 0))
      if (fields.note !== undefined) day.note = fields.note
      if (editId) receipts.set(editId, JSON.stringify(rest))
      return self.year()
    },
  }
  return self
}
const plain = (count: number, note = '') => ({ count, note, value: '', parts: {} })
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
// `deadlineMs` also applies to the requests these tests expect to answer, so it is long
// enough for a busy machine: at 20 ms one of those was given up on.
const lost = () => Object.assign(new Error('Response lost'))
// Settles as `work` does, or rejects with "still waiting" after `ms`, so a hang fails an assertion.
function within<T>(work: Promise<T>, ms = 2000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('still waiting')), ms) })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

test('a lost save is resent byte for byte, and later changes go under a new ID', async () => {
  const b = bridge({ spanish: 2 })
  let mode: 'lose' | 'offline' | 'ok' = 'lose'
  const editors = createDayEditors(async (fields: any) => {
    if (mode === 'offline') throw lost()
    const year = b.commit(fields)
    if (mode === 'lose') throw lost()
    return year
  }, async () => { if (mode === 'offline') throw lost(); return b.year() })
  await editors.read(async () => b.year(), 371)
  const first = editors.open('spanish', date, b.year().entries[date].spanish)
  await assert.rejects(first.save(plain(3), null, noop), /lost/)
  mode = 'offline'
  const again = editors.open('spanish', date, { count: 2 })
  assert.deepEqual(again.draft, plain(3), 'reopens on the submitted draft')
  await assert.rejects(again.save(plain(3, 'my note'), null, noop), /lost/)
  assert.equal(editors.open('spanish', date, { count: 3 }).draft.note, 'my note', 'an offline retry keeps the note')
  mode = 'ok'
  const last = editors.open('spanish', date, { count: 3 })
  await last.save(last.draft, null, noop)
  assert.equal(b.days.spanish.count, 3, 'the step landed once')
  assert.equal(b.days.spanish.note, 'my note')
  assert.deepEqual(b.posts[1], b.posts[0])
  assert.deepEqual(b.posts[2], { id: 'spanish', date, habitCreatedAt: 'a', editId: b.posts[2].editId, note: 'my note' })
  assert.notEqual(b.posts[2].editId, b.posts[0].editId)
})

test('writes leave one at a time, so an earlier save is never overtaken by a later write', async () => {
  for (const first of ['sheet', 'quick log']) {
    const b = bridge({ spanish: 2, walk: 0 })
    const gate = Promise.withResolvers<void>()
    const sent: string[] = []
    const editors = createDayEditors(async (fields: any) => {
      sent.push(fields.id)
      await gate.promise
      return b.commit(fields)
    }, async () => b.year())
    const quickLog = () => editors.write(async () => { sent.push('walk'); await gate.promise; return b.commit({ id: 'walk', date, delta: 1 }) })
    const sheet = editors.open('spanish', date, { count: 2 })
    let shown: Year | undefined
    const early = first === 'quick log' ? quickLog() : undefined
    const saving = sheet.save(plain(1), null, year => { shown = year })
    const quick = early ?? quickLog()
    await tick()
    assert.equal(sent.length, 1, `${first} first: nothing else leaves until it is answered`)
    gate.resolve()
    const replies = await Promise.all([quick, saving])
    assert.deepEqual(sent, first === 'sheet' ? ['spanish', 'walk'] : ['walk', 'spanish'])
    assert.equal(b.days.spanish.count, 1)
    assert.equal(shown!.entries[date].spanish.count, 1)
    if (first === 'sheet') assert.equal(replies[0].entries[date].spanish.count, 1, 'the later reply carries the earlier save')
    const again = editors.open('spanish', date, { count: 2 })
    assert.equal(again.draft.count, 1, 'reopens on the newest reply, not the stale parent')
    await again.save(plain(1), null, noop)
    assert.equal(b.days.spanish.count, 1)
  }
})

test('a read overtaken by a write that fails gives way to a fresh read', async () => {
  const b = bridge({ spanish: 2 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year())
  await editors.read(async () => b.year(), 371)
  const out = Promise.withResolvers<Year>()
  const reading = editors.read(() => out.promise, 371)
  const before = b.year()
  await assert.rejects(editors.write(async () => { b.commit({ id: 'spanish', date, delta: 1 }); throw lost() }))
  await tick()
  out.resolve(before)
  assert.equal((await reading).entries[date].spanish.count, 3, 'answers the read made after the failure, not its own older copy')
  const sheet = editors.open('spanish', date, before.entries[date].spanish)
  assert.equal(sheet.draft.count, 3, 'the read after the failure is the baseline')
  await sheet.save(plain(3), null, noop)
  assert.equal(b.days.spanish.count, 3)
})

test('a read that overlaps a write, or a stored copy, never becomes the baseline', async () => {
  const b = bridge({ spanish: 2 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year())
  const stored = b.year()
  const before = Promise.withResolvers<Year>()
  const early = editors.read(() => before.promise, 371)
  await editors.write(async () => b.commit({ id: 'spanish', date, delta: 1 }))
  before.resolve(stored)
  assert.equal((await early).entries[date].spanish.count, 3, 'an overtaken read answers the newer write')
  const during = Promise.withResolvers<Year>()
  const writing = editors.write(async () => { const year = b.commit({ id: 'spanish', date, delta: 1 }); await during.promise; return year })
  const crossing = editors.read(async () => stored, 40)
  during.resolve(b.year())
  await writing
  assert.equal((await crossing).entries[date].spanish.count, 3, 'a read crossing a write answers the newest settled reply')
  const sheet = editors.open('spanish', date, stored.entries[date].spanish)
  assert.equal(sheet.draft.count, 4)
  await sheet.save(plain(4), null, noop)
  assert.equal(b.days.spanish.count, 4)
})

test('an unconfirmed save left closed is resent before the next write, so the next sheet opens on the bridge', async () => {
  const b = bridge({ spanish: 2 })
  let lose = true
  const editors = createDayEditors(async (fields: any) => {
    const year = b.commit(fields)
    if (lose) throw lost()
    return year
  }, async () => b.year())
  await editors.read(async () => b.year(), 371)
  const sheet = editors.open('spanish', date, { count: 2 })
  await assert.rejects(sheet.save(plain(3, 'typed'), null, noop))
  lose = false
  await editors.write(async () => b.commit({ id: 'spanish', date, delta: 1 }))
  assert.deepEqual(b.posts[1], b.posts[0], 'the lost save went first, with its own body')
  const next = editors.open('spanish', date, { count: 3 })
  assert.equal(next.draft.count, 4)
  await next.save(plain(4, 'typed'), null, noop)
  assert.equal(b.days.spanish.count, 4)
})

test('after a quick log with no answer, a sheet sends only if its day still reads as it did', async () => {
  const b = bridge({ spanish: 2 })
  let offline = true
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => { if (offline) throw lost(); return b.year() })
  const year = await editors.read(async () => b.year(), 371)
  await assert.rejects(editors.write(async () => {
    b.commit({ id: 'spanish', date, delta: 1 })
    throw lost()
  }), /lost/)
  await tick()
  offline = false
  const sheet = editors.open('spanish', date, year.entries[date].spanish)
  const shown: number[] = []
  await assert.rejects(sheet.save(plain(3, 'kept'), null, y => shown.push(y.entries[date].spanish.count)), /changed/)
  assert.deepEqual(shown, [3])
  assert.equal(b.days.spanish.count, 3, 'the quick log is not repeated')
  const reopened = editors.open('spanish', date, { count: 3 })
  assert.deepEqual(reopened.draft, plain(3, 'kept'), 'the note survives, on the fresh count')
  await reopened.save(reopened.draft, null, noop)
  assert.equal(b.days.spanish.count, 3)
  assert.equal(b.days.spanish.note, 'kept')
})

test('a sheet that another save overtook is refused, not applied twice', async () => {
  const b = bridge({ spanish: 2, walk: 0 })
  const gate = Promise.withResolvers<void>()
  const editors = createDayEditors(async (fields: any) => { await gate.promise; return b.commit(fields) }, async () => b.year())
  const a = editors.open('spanish', date, { count: 2 })
  const c = editors.open('spanish', date, { count: 2 })
  const slow = a.save(plain(3), null, noop)
  await assert.rejects(c.save(plain(3), null, noop), /reopen/)
  gate.resolve()
  await slow
  const late = editors.open('walk', date, undefined)
  const d = editors.open('spanish', date, { count: 3 })
  await late.save(plain(1), null, noop)
  await assert.rejects(c.save(plain(3), null, noop), /changed|reopen/)
  await d.save(plain(3, 'n'), null, noop)
  assert.equal(b.days.spanish.count, 3)
})

test('another writer\'s minutes between open and save are kept', async () => {
  const b = bridge({ spanish: 2 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year())
  const sheet = editors.open('spanish', date, { count: 2 })
  b.days.spanish.count += 5
  await sheet.save(plain(3), null, noop)
  assert.equal(b.days.spanish.count, 8)
})

test('deleting or recreating a habit drops its unconfirmed edit', async () => {
  for (const how of ['delete here', 'recreated elsewhere']) {
    const b = bridge({ spanish: 2 })
    let fail = true
    const editors = createDayEditors(async (fields: any) => {
      if (fail) throw lost()
      return b.commit(fields)
    }, async () => { if (fail) throw lost(); return b.year() })
    const sheet = editors.open('spanish', date, { count: 2 }, 'a')
    await assert.rejects(sheet.save(plain(1), null, noop))
    fail = false
    b.habits[0].createdAt = 'b'
    b.days.spanish.count = 1
    if (how === 'delete here') await editors.write(async () => b.year())
    const reopened = editors.open('spanish', date, { count: 1 }, 'b')
    assert.equal(reopened.draft.count, 1, how)
    await reopened.save(reopened.draft, null, noop)
    assert.equal(b.days.spanish.count, 1, how)
  }
})

test('pending drafts belong only to their habit, date and account', async () => {
  const b = bridge({ spanish: 2, read: 1 })
  const editors = createDayEditors(async () => { throw lost() }, async () => b.year())
  const old = editors.open('spanish', date, { count: 2 })
  await assert.rejects(old.save(plain(2, 'pending'), null, noop), /lost/)
  await tick()
  assert.equal(editors.open('spanish', date, { count: 2 }).draft.note, 'pending')
  assert.equal(editors.open('read', date, { count: 1 }).draft.note, '')
  assert.equal(editors.open('spanish', '2026-03-07', undefined).draft.note, '')
  const reply = Promise.withResolvers<Year>()
  const late = createDayEditors(async () => reply.promise, async () => b.year())
  const saving = late.open('spanish', date, { count: 2 }).save(plain(1), null, assert.fail)
  late.reset()
  reply.resolve(b.year())
  await assert.rejects(saving, /Session expired/)
  editors.reset()
  assert.equal(editors.open('spanish', date, { count: 2 }).draft.note, '')
})

const failed = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status })

test('switching account during a day check, a resend or a queued write sends nothing to the new account', async () => {
  for (const when of ['check', 'resend', 'queued']) {
    const A = bridge({ spanish: 2 })
    const B = bridge({ spanish: 5 })
    let current = A
    let held: PromiseWithResolvers<void> | undefined
    let loseNext = false
    let unread = false
    // Like the real api, a request goes to whichever account is current when it is made.
    const editors = createDayEditors(async (fields: any) => {
      const to = current
      if (held) await held.promise
      const year = to.commit(fields)
      if (loseNext) { loseNext = false; throw lost() }
      return year
    }, async () => { const to = current; if (unread) throw lost(); if (held) await held.promise; return to.year() })
    await editors.read(async () => A.year(), 371)
    let saving: Promise<unknown>
    if (when === 'check') {
      // A quick log with no answer and no read after it: the next sheet reads its day
      // first, and that read is held.
      unread = true
      await assert.rejects(editors.write(async () => { throw lost() }))
      await tick()
      unread = false
      held = Promise.withResolvers()
      saving = editors.open('spanish', date, { count: 2 }, 'a').save(plain(3), null, assert.fail)
    } else if (when === 'resend') {
      // A save lost after it committed, then a quick log whose resend of it is held.
      loseNext = true
      await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(3), null, noop), /lost/)
      held = Promise.withResolvers()
      saving = editors.write(async () => current.commit({ id: 'spanish', date, delta: 1 }))
    } else {
      // A quick log held on the wire, and a sheet save queued behind it.
      held = Promise.withResolvers()
      void editors.write(async () => { const to = current; await held!.promise; return to.commit({ id: 'spanish', date, delta: 1 }) }).catch(() => {})
      saving = editors.open('spanish', date, { count: 2 }, 'a').save(plain(1), null, assert.fail)
    }
    await tick()
    editors.reset()
    current = B
    held.resolve()
    await assert.rejects(saving, /Session expired/, when)
    await tick()
    assert.deepEqual(B.posts, [], `${when}: nothing reached account B`)
    assert.equal(A.days.spanish.count, when === 'check' ? 2 : 3, when)
    const next = editors.open('spanish', date, B.year().entries[date].spanish, 'a')
    assert.equal(next.draft.count, 5, `${when}: B opens on its own day`)
    await next.save(plain(6), null, noop)
    assert.equal(B.days.spanish.count, 6)
    assert.equal(B.posts.length, 1)
  }
})

test('a save lost after it committed goes before a quick log queued behind it; reopening never adds it twice', async () => {
  for (const how of ['queued while sending', 'reopened while sending', 'after settlement', 'later changes', 'unchanged draft']) {
    const b = bridge({ spanish: 2 })
    const reply = Promise.withResolvers<void>()
    let lose = 1
    const editors = createDayEditors(async (fields: any) => {
      const year = b.commit(fields)
      if (lose > 0) { lose--; await reply.promise; throw lost() }
      return year
    }, async () => b.year())
    await editors.read(async () => b.year(), 371)
    const saving = editors.open('spanish', date, { count: 2 }, 'a').save(plain(3, 'first'), null, noop)
    await tick()
    if (how === 'reopened while sending') {
      const again = editors.open('spanish', date, { count: 2 }, 'a')
      assert.deepEqual(again.draft, plain(3, 'first'))
      await assert.rejects(again.save(plain(3, 'first'), null, noop), /still saving/)
    }
    const quick = how === 'queued while sending' || how === 'reopened while sending'
      ? editors.write(async () => b.commit({ id: 'spanish', date, delta: 1 }))
      : undefined
    reply.resolve()
    await assert.rejects(saving, /lost/)
    if (quick) {
      assert.equal((await quick).entries[date].spanish.count, 4)
      assert.deepEqual(b.posts[1], b.posts[0], `${how}: the lost save was resent before the quick log`)
      assert.equal(b.posts[2].editId, undefined)
      const reopened = editors.open('spanish', date, { count: 3 }, 'a')
      assert.deepEqual(reopened.draft, plain(4, 'first'), `${how}: opens on the bridge`)
      await reopened.save(plain(4, 'first'), null, noop)
      assert.equal(b.posts.length, 3, `${how}: a sheet that says what the row says sends nothing`)
      assert.equal(b.days.spanish.count, 4, how)
      continue
    }
    const again = editors.open('spanish', date, { count: 2 }, 'a')
    assert.deepEqual(again.draft, plain(3, 'first'), `${how}: reopens on the submitted draft`)
    if (how === 'after settlement') {
      await editors.write(async () => b.commit({ id: 'spanish', date, delta: 1 }))
      assert.deepEqual(b.posts[1], b.posts[0])
      const fresh = editors.open('spanish', date, { count: 3 }, 'a')
      assert.deepEqual(fresh.draft, plain(4, 'first'))
      await fresh.save(plain(4, 'first'), null, noop)
      assert.equal(b.days.spanish.count, 4)
      assert.equal(b.posts.length, 3)
    } else if (how === 'later changes') {
      await again.save(plain(3, 'second'), null, noop)
      assert.deepEqual(b.posts[1], b.posts[0])
      assert.deepEqual(b.posts[2], { id: 'spanish', date, habitCreatedAt: 'a', editId: b.posts[2].editId, note: 'second' })
      assert.notEqual(b.posts[2].editId, b.posts[0].editId)
      assert.equal(b.days.spanish.count, 3)
      assert.equal(b.days.spanish.note, 'second')
    } else {
      await again.save(again.draft, null, noop)
      assert.equal(b.posts.length, 2, 'an unchanged draft resends only the lost save')
      assert.deepEqual(b.posts[1], b.posts[0])
      assert.equal(b.days.spanish.count, 3)
    }
  }
})

test('a resend answered with a 5xx, 401, 408, 429, a timeout or no connection is kept and lands once', async () => {
  for (const answer of [503, 500, 401, 408, 429, 'timeout', 'offline'] as const) {
    for (const committed of [false, true]) {
      const b = bridge({ spanish: 2, walk: 0 })
      let mode: 'lose' | 'fail' | 'ok' = 'lose'
      const editors = createDayEditors(async (fields: any) => {
        if (mode === 'lose') { if (committed) b.commit(fields); throw lost() }
        if (mode === 'fail') {
          mode = 'ok'
          // Never answers; the timer only keeps the test's event loop alive past the deadline.
          if (answer === 'timeout') return new Promise<never>(() => { setTimeout(noop, 500) })
          throw answer === 'offline' ? lost() : failed(answer)
        }
        return b.commit(fields)
      }, async () => b.year(), undefined, { deadlineMs: 250 })
      await editors.read(async () => b.year(), 371)
      await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(3, 'felt good'), null, noop))
      mode = 'fail'
      // The quick log waits behind the lost save, whose resend fails again.
      await assert.rejects(editors.write(async () => b.commit({ id: 'walk', date, delta: 1 })))
      assert.equal(b.days.walk.count, 0, `${answer}: nothing overtook the lost save`)
      const again = editors.open('spanish', date, b.year().entries[date].spanish, 'a')
      assert.deepEqual(again.draft, plain(3, 'felt good'), `${answer} ${committed}: the save is kept`)
      await again.save(again.draft, null, noop)
      await editors.write(async () => b.commit({ id: 'walk', date, delta: 1 }))
      assert.equal(b.days.spanish.count, 3, `${answer} ${committed}: once`)
      assert.equal(b.days.spanish.note, 'felt good')
      assert.equal(b.days.walk.count, 1)
    }
  }
})

test('a resend refused for good is dropped, later writes go on and the next sheet opens on the bridge', async () => {
  for (const status of [400, 404, 409]) {
    const b = bridge({ spanish: 2, walk: 0 })
    let mode: 'lose' | 'refuse' | 'ok' = 'lose'
    let sends = 0
    const editors = createDayEditors(async (fields: any) => {
      if (fields.id === 'spanish') sends++
      if (mode === 'lose') { b.commit(fields); throw lost() }
      if (mode === 'refuse') { mode = 'ok'; throw failed(status) }
      return b.commit(fields)
    }, async () => b.year())
    await editors.read(async () => b.year(), 371)
    await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(3), null, noop))
    mode = 'refuse'
    await editors.write(async () => b.commit({ id: 'walk', date, delta: 1 }))
    assert.equal(b.days.walk.count, 1, `${status}: the next write went`)
    const fresh = editors.open('spanish', date, { count: 2 }, 'a')
    assert.equal(fresh.draft.count, 3, `${status}: opens on the bridge`)
    await fresh.save(plain(4), null, noop)
    assert.equal(b.days.spanish.count, 4, `${status}: a later edit counts once`)
    assert.equal(sends, 3, `${status}: the refused resend is never sent again`)
  }
})

test('a save whose day check could not read keeps its baseline: a changed day loses only the count step', async () => {
  for (const changed of [true, false]) {
    const b = bridge({ spanish: 2 })
    let offline = false
    const editors = createDayEditors(async (fields: any) => { if (offline) throw lost(); return b.commit(fields) },
      async () => { if (offline) throw lost(); return b.year() })
    await editors.read(async () => b.year(), 371)
    // A quick +1 with no answer (it landed only when the day changed), and the read after it fails.
    await assert.rejects(editors.write(async () => {
      if (changed) b.commit({ id: 'spanish', date, delta: 1 })
      offline = true
      throw lost()
    }))
    await tick()
    const sheet = editors.open('spanish', date, { count: 2 }, 'a')
    assert.equal(sheet.draft.count, 2)
    await assert.rejects(sheet.save(plain(3, 'note'), null, noop), /lost/)
    offline = false
    await editors.read(async () => b.year(), 371)
    const again = editors.open('spanish', date, b.year().entries[date].spanish, 'a')
    assert.deepEqual(again.draft, plain(3, 'note'), `${changed}: the note is kept; the count is the bridge's or the original draft`)
    await again.save(again.draft, null, noop)
    assert.equal(b.days.spanish.count, 3, `${changed}: the step is not compounded`)
    assert.equal(b.days.spanish.note, 'note')
    const later = editors.open('spanish', date, { count: 3 }, 'a')
    await later.save(plain(4, 'note'), null, noop)
    assert.equal(b.days.spanish.count, 4, `${changed}: a genuine later edit counts`)
  }
})

test('every read window checks habit identity, keeps other habits\' edits, and moves today on', async () => {
  for (const how of ['recreated', 'deleted']) {
    for (const days of [40, 371]) {
      const b = bridge({ spanish: 2, read: 1, walk: 0 })
      let fail = true
      const editors = createDayEditors(async (fields: any) => { if (fail) throw lost(); return b.commit(fields) },
        async () => { if (fail) throw lost(); return b.year() })
      await editors.read(async () => b.year(), 371)
      await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(1), null, noop))
      await assert.rejects(editors.open('read', date, { count: 1 }, 'a').save(plain(1, 'kept'), null, noop))
      await tick()
      fail = false
      if (how === 'recreated') { b.habits[0].createdAt = 'b'; b.days.spanish = { count: 1 } } else { b.habits.splice(0, 1); delete b.days.spanish }
      await editors.read(async () => b.year(), days)
      await editors.write(async () => b.commit({ id: 'walk', date, delta: 1 }))
      assert.equal(b.days.spanish?.count, how === 'recreated' ? 1 : undefined, `${how} ${days}: the old decrement never lands`)
      // The other habit's save never went (the resend ahead of it failed), so it waits as a draft.
      const other = editors.open('read', date, b.year().entries[date].read, 'a')
      assert.equal(other.draft.note, 'kept', `${how} ${days}: another habit's draft is kept`)
      await other.save(other.draft, null, noop)
      assert.equal(b.days.read.note, 'kept')
      assert.equal(b.days.read.count, 1)
      assert.equal(b.posts.filter((p: any) => p.id === 'spanish').length, 0)
    }
  }
  // At midnight a 40-day read moves today on, and an overlapping read answers with it.
  const b = bridge({ spanish: 2 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year())
  await editors.read(async () => b.year(), 371)
  await editors.read(async () => ({ ...b.year(), today: '2026-03-09' }), 40)
  const held = Promise.withResolvers<void>()
  const writing = editors.write(async () => { await held.promise; return { ...b.year(), today: '2026-03-09' } })
  const crossing = await editors.read(async () => b.year(), 40)
  assert.equal(crossing.today, '2026-03-09')
  held.resolve()
  await writing
})

test('an Overview read of a recreated habit drops the year it had, so a sheet opens on the new habit', async () => {
  const b = bridge({ spanish: 2 })
  let reads = 0
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => { reads++; return b.year() })
  // The year also holds a day older than the 40-day read reaches.
  const longAgo = '2026-01-05'
  const year = b.year()
  await editors.read(async () => ({ ...year, entries: { ...year.entries, [longAgo]: { spanish: { count: 4, note: 'old habit' } } } }), 371)
  b.habits[0].createdAt = 'b'
  b.days.spanish = { count: 0 }
  await editors.read(async () => b.year(), 40)
  assert.deepEqual(editors.open('spanish', longAgo, undefined, 'b').draft, plain(0), 'a day the short read did not cover keeps nothing of the old habit')
  const sheet = editors.open('spanish', date, { count: 0 }, 'b')
  assert.equal(sheet.draft.count, 0, 'opens on the parent, not the old habit\'s day')
  await sheet.save(plain(1), null, noop)
  assert.equal(b.days.spanish.count, 1)
  assert.deepEqual(b.posts.map((p: any) => p.delta), [1])
  assert.equal(reads, 0)
})

test('a save sent to a bridge without receipts is never resent: the next save checks its day', async () => {
  for (const landed of [true, false]) {
    const b = bridge({ spanish: 2 }, { old: true })
    let lose = true
    const editors = createDayEditors(async (fields: any) => {
      if (lose) { lose = false; if (landed) b.commit(fields); throw lost() }
      return b.commit(fields)
    }, async () => b.year())
    await editors.read(async () => b.year(), 371)
    await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(3, 'n'), null, noop), /lost/)
    // The bridge restarts on the new version, which has no receipt for that ID, and
    // says so before anything else is sent.
    b.old = false
    await editors.read(async () => b.year(), 40)
    await editors.write(async () => b.commit({ id: 'walk', date, delta: 0, note: '' }), { doubt: false }).catch(() => {})
    const again = editors.open('spanish', date, { count: 2 }, 'a')
    assert.deepEqual(again.draft, plain(3, 'n'))
    await again.save(again.draft, null, noop)
    assert.equal(b.days.spanish.count, 3, `${landed}: counted once`)
    assert.equal(b.days.spanish.note, 'n')
    const sheets = b.posts.filter((p: any) => p.id === 'spanish')
    assert.equal(new Set(sheets.map((p: any) => p.editId)).size, sheets.length, 'never the same ID twice')
  }
})

test('a write that never answers is given up after the deadline, and later writes go on', async () => {
  const b = bridge({ spanish: 2, walk: 0 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year(), undefined, { deadlineMs: 250 })
  await editors.read(async () => b.year(), 371)
  await assert.rejects(within(editors.write(() => new Promise(() => { setTimeout(noop, 500) }))), /did not answer/)
  const sheet = editors.open('spanish', date, { count: 2 }, 'a')
  await sheet.save(plain(3), null, noop)
  await editors.write(async () => b.commit({ id: 'walk', date, delta: 1 }))
  assert.equal(b.days.spanish.count, 3)
  assert.equal(b.days.walk.count, 1)
})

test('deleting a habit drops its unconfirmed edit only once the delete is answered', async () => {
  // With receipts the lost save is resent ahead of the delete; without, it waits as a draft
  // and the failed delete itself is what must leave it alone.
  for (const old of [false, true]) {
    const b = bridge({ spanish: 2 }, { old })
    let offline = true
    let deletes = 0
    const editors = createDayEditors(async (fields: any) => { if (offline) throw lost(); return b.commit(fields) },
      async () => { if (offline) throw lost(); return b.year() })
    offline = false
    await editors.read(async () => b.year(), 371)
    offline = true
    await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(3, 'n'), null, noop))
    await tick()
    await assert.rejects(editors.write(async () => { deletes++; throw lost() }))
    assert.deepEqual(editors.open('spanish', date, { count: 2 }, 'a').draft, plain(3, 'n'), `old ${old}: a failed delete keeps it`)
    assert.equal(deletes, old ? 1 : 0, `old ${old}: the delete itself was tried only when nothing was waiting to be resent`)
    offline = false
    await editors.write(async () => { b.habits.splice(0, 1); delete b.days.spanish; return b.year() })
    assert.equal(editors.open('spanish', date, undefined, 'a').draft.count, 0)
    assert.equal(b.posts.filter((p: any) => p.id === 'spanish').length, old ? 0 : 1, `old ${old}: resent once before the delete, never after`)
  }
})

test('a stored copy is shown but never becomes a baseline', async () => {
  const b = bridge({ spanish: 2 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year())
  const older = b.year()
  await editors.read(async () => b.year(), 371)
  await editors.write(async () => b.commit({ id: 'spanish', date, delta: 1 }))
  const shown = await editors.read(async () => Object.assign(older, { [STORED]: true }), 40)
  assert.equal(shown.entries[date].spanish.count, 3, 'answers with the newest reply')
  assert.equal(editors.open('spanish', date, { count: 2 }, 'a').draft.count, 3)
})

test('a handled write reply is released at once, while a reset still ends hung and queued work', async () => {
  const v8 = await import('node:v8')
  const vm = await import('node:vm')
  v8.setFlagsFromString('--expose-gc')
  const gc = vm.runInNewContext('gc') as () => void
  const collect = async () => { for (let i = 0; i < 4; i++) { await tick(); gc() } }
  const b = bridge({ spanish: 2 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year(), undefined, { deadlineMs: 250 })
  const replies: WeakRef<object>[] = []
  for (let i = 0; i < 20; i++) replies.push(new WeakRef(await editors.write(async () => ({ ...b.year(), pad: 'x'.repeat(10_000) }))))
  // Once a read replaces the snapshot, the newest write's reply goes too.
  await editors.read(async () => b.year(), 371)
  await collect()
  assert.equal(replies.at(-1)!.deref(), undefined, 'no queued work keeps the last reply')
  // Writes refused, or given up on at the deadline, release theirs too.
  await assert.rejects(editors.write(async () => { throw failed(400) }))
  await assert.rejects(editors.write(() => new Promise(() => { setTimeout(noop, 500) })), /did not answer/)
  await collect()
  assert.ok(replies.filter(r => r.deref()).length <= 1, 'only the newest reply, the editors\' snapshot, is kept')
  const hung = editors.write(() => new Promise(() => {}))
  const queued = editors.write(async () => b.year())
  await tick()
  editors.reset()
  await assert.rejects(hung, /Session expired/)
  await assert.rejects(queued, /Session expired/)
})

test('a reset at any point between a reply and its recording leaves the next account on its own day, receipts and bridge', async () => {
  for (const path of ['write', 'save', 'resend', 'check'] as const) {
    for (let depth = 0; depth <= 24; depth++) {
      const A = bridge({ spanish: 2 })
      const B = bridge({ spanish: 5 }, { old: true })
      // B's own habit, which its sheet names.
      B.habits[0].createdAt = 'b'
      let current = A
      let release: (() => void) | undefined
      let loseNext = false
      let hold = false
      const editors = createDayEditors(async (fields: any) => {
        const to = current
        if (hold && to === A) await new Promise<void>(resolve => { release = resolve })
        const year = to.commit(fields)
        if (loseNext) { loseNext = false; throw lost() }
        return year
      }, async () => {
        const to = current
        if (hold && to === A) await new Promise<void>(resolve => { release = resolve })
        return to.year()
      })
      await editors.read(async () => A.year(), 371)
      let work: Promise<unknown>
      if (path === 'write') {
        hold = true
        work = editors.write(async () => { await new Promise<void>(resolve => { release = resolve }); return A.commit({ id: 'spanish', date, delta: 1, note: 'A' }) })
      } else if (path === 'save') {
        hold = true
        work = editors.open('spanish', date, { count: 2 }, 'a').save(plain(3, 'A'), null, noop)
      } else if (path === 'resend') {
        loseNext = true
        await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(3, 'A'), null, noop), /lost/)
        hold = true
        work = editors.write(async () => A.commit({ id: 'spanish', date, delta: 1 }))
      } else {
        await assert.rejects(editors.write(async () => { A.commit({ id: 'spanish', date, note: 'A' }); throw failed(503) }))
        await tick()
        hold = true
        work = editors.open('spanish', date, { count: 2 }, 'a').save(plain(3, 'A'), null, noop)
      }
      const settled = work.then(() => 'done', (error: Error) => error.message)
      while (!release) await tick()
      release()
      for (let i = 0; i < depth; i++) await Promise.resolve()
      editors.reset()
      current = B
      await settled
      await tick()
      const label = `${path} at depth ${depth}`
      const sheet = editors.open('spanish', date, B.year().entries[date].spanish, 'b')
      assert.deepEqual(sheet.draft, plain(5), `${label}: B's sheet opens on B's day`)
      assert.deepEqual(B.posts, [], `${label}: nothing of A's reached B`)
      // B keeps no receipts: a save to it whose reply is lost is never resent.
      loseNext = true
      await assert.rejects(sheet.save(plain(6, 'B'), null, noop), /lost/, label)
      await editors.write(async () => B.commit({ id: 'spanish', date, note: 'B' }))
      assert.equal(B.days.spanish.count, 6, `${label}: B counted its step once`)
      assert.equal(B.days.spanish.note, 'B', label)
    }
  }
})

test('a clean sheet never saves onto a habit deleted or recreated since it opened, whichever read saw it', async () => {
  for (const how of ['recreated', 'deleted'] as const) {
    for (const days of [40, 371]) {
      const b = bridge({ spanish: 1, walk: 0 })
      b.days.spanish.note = 'old'
      const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year())
      const year = await editors.read(async () => b.year(), 371)
      const sheet = editors.open('spanish', date, year.entries[date].spanish, 'a')
      if (how === 'recreated') { b.habits[0].createdAt = 'b'; b.days.spanish = { count: 0 } } else { b.habits.splice(0, 1); delete b.days.spanish }
      await editors.read(async () => b.year(), days)
      await assert.rejects(sheet.save(plain(0, 'old, edited'), null, noop), /Refresh and reopen/, `${how} ${days}`)
      assert.deepEqual(b.posts, [], `${how} ${days}: nothing was sent`)
      // Another habit's edit is unaffected.
      const walk = editors.open('walk', date, { count: 0 }, 'a')
      await walk.save(plain(1), null, noop)
      assert.equal(b.days.walk.count, 1, `${how} ${days}`)
    }
  }
  // A sheet opened again on the same habit, or one from a bridge that gives no
  // creation time, still saves; so does a sheet after another habit was recreated.
  const b = bridge({ spanish: 1, walk: 0 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year())
  await editors.read(async () => b.year(), 371)
  const reopened = editors.open('spanish', date, { count: 1 })
  b.habits[1].createdAt = 'b'
  await editors.read(async () => b.year(), 40)
  await reopened.save(plain(2), null, noop)
  assert.equal(b.days.spanish.count, 2)
  const legacy = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year())
  await legacy.read(async () => ({ ...b.year(), habits: b.habits.map(h => ({ id: h.id })) as any }), 371)
  await legacy.read(async () => ({ ...b.year(), habits: b.habits.map(h => ({ id: h.id })) as any }), 40)
  await legacy.open('spanish', date, { count: 2 }).save(plain(3), null, noop)
  assert.equal(b.days.spanish.count, 3)
})

test('a habit made again before this client read it: the bridge refuses the old sheet, and a replayed resend sends no more', async () => {
  // Never sent: the client has not read the new habit, so only the bridge can tell.
  for (const checks of [true, false]) {
    const b = bridge({ spanish: 2, walk: 0 }, { checks })
    let offline = false
    const editors = createDayEditors(async (fields: any) => { if (offline) throw lost(); return b.commit(fields) }, async () => b.year())
    await editors.read(async () => b.year(), 371)
    offline = true
    await assert.rejects(editors.open('spanish', date, { count: 2 }).save(plain(1, 'old'), null, noop), /lost/)
    offline = false
    b.habits[0].createdAt = 'b'
    b.days.spanish = { count: 1, note: 'new' }
    await editors.write(async () => b.commit({ id: 'walk', date, delta: 1 })).catch(() => {})
    assert.equal(b.posts[0].habitCreatedAt, 'a', 'the sheet names the habit it opened on')
    if (checks) {
      assert.deepEqual(b.days.spanish, { count: 1, note: 'new' }, 'the replacement is untouched')
      assert.equal(b.days.walk.count, 1, 'the refused resend lets the next write go')
      const fresh = editors.open('spanish', date, { count: 1, note: 'new' }, 'b')
      await fresh.save(plain(2, 'new'), null, noop)
      assert.deepEqual(b.days.spanish, { count: 2, note: 'new' }, 'a sheet on the new habit saves')
    } else {
      // An older bridge ignores the field: the resend lands on the replacement.
      assert.deepEqual(b.days.spanish, { count: 0, note: 'old' })
    }
  }
  // Committed, answer lost: the resend replays and its answer shows the new habit.
  const b = bridge({ spanish: 2 })
  let lose = true
  const editors = createDayEditors(async (fields: any) => { const year = b.commit(fields); if (lose) throw lost(); return year }, async () => b.year())
  await editors.read(async () => b.year(), 371)
  const sheet = editors.open('spanish', date, { count: 2 }, 'a')
  await assert.rejects(sheet.save(plain(3, 'old'), null, noop), /lost/)
  lose = false
  b.habits[0].createdAt = 'b'
  b.days.spanish = { count: 1, note: 'new' }
  await assert.rejects(sheet.save(plain(3, 'revised'), null, noop), /Refresh and reopen/)
  assert.equal(b.posts.length, 2, 'the replay, and nothing after it')
  assert.deepEqual(b.days.spanish, { count: 1, note: 'new' })
})

test('a lost save is resent only while the newest answer from the bridge says it keeps receipts', async () => {
  for (const landed of [true, false]) {
    for (const via of ['quick log', 'reopened sheet'] as const) {
      // Rollback: a read from the old bridge says it keeps none, so the save checks its day.
      const b = bridge({ spanish: 2, walk: 0 })
      let lose = true
      const editors = createDayEditors(async (fields: any) => {
        if (lose) { lose = false; if (landed) b.commit(fields); throw lost() }
        return b.commit(fields)
      }, async () => b.year())
      await editors.read(async () => b.year(), 371)
      await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(3, 'n'), null, noop), /lost/)
      b.old = true
      await editors.read(async () => b.year(), 40)
      const label = `landed ${landed}, ${via}`
      if (via === 'quick log') {
        await editors.write(async () => b.commit({ id: 'walk', date, delta: 1 }))
        assert.equal(b.posts.filter((p: any) => p.id === 'spanish').length, landed ? 1 : 0, `${label}: not resent`)
      }
      const again = editors.open('spanish', date, b.year().entries[date].spanish, 'a')
      const saved = await again.save(again.draft, null, noop).then(() => 'saved', (e: Error) => e.message)
      if (landed && via === 'reopened sheet') {
        assert.match(saved, /This day changed/, label)
        const fresh = editors.open('spanish', date, b.year().entries[date].spanish, 'a')
        assert.deepEqual(fresh.draft, plain(3, 'n'), `${label}: opens on the bridge, the note kept`)
        await fresh.save(fresh.draft, null, noop)
      }
      assert.equal(b.days.spanish.count, 3, `${label}: counted once`)
      assert.equal(b.days.spanish.note, 'n', label)
    }
  }
  // Same version: a lost save is still resent byte for byte.
  const b = bridge({ spanish: 2, walk: 0 })
  let lose = true
  const editors = createDayEditors(async (fields: any) => { const year = b.commit(fields); if (lose) { lose = false; throw lost() } return year }, async () => b.year())
  await editors.read(async () => b.year(), 371)
  await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(3), null, noop))
  await editors.read(async () => b.year(), 40)
  await editors.write(async () => b.commit({ id: 'walk', date, delta: 1 }))
  assert.deepEqual(b.posts[1], b.posts[0])
  assert.equal(b.days.spanish.count, 3)
})

test('a read that overlapped a write, or that a newer read overtook, never decides receipts or the baseline', async () => {
  for (const direction of ['rollback', 'upgrade'] as const) {
    const b = bridge({ spanish: 2, walk: 0 }, { old: direction === 'upgrade' })
    let lose = false
    const editors = createDayEditors(async (fields: any) => { const year = b.commit(fields); if (lose) { lose = false; throw lost() } return year }, async () => b.year())
    await editors.read(async () => b.year(), 371)
    const before = b.year()
    const slow = Promise.withResolvers<Year>()
    const reading = editors.read(slow.promise, 371)
    b.old = direction === 'rollback'
    await editors.write(async () => b.commit({ id: 'walk', date, delta: 1 }))
    slow.resolve(before)
    await reading
    lose = true
    await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(3, 'kept'), null, noop), /lost/)
    await editors.write(async () => b.commit({ id: 'walk', date, delta: 1 }))
    const sheets = b.posts.filter((p: any) => p.id === 'spanish')
    if (direction === 'rollback') {
      assert.equal(sheets.length, 1, 'never resent to the rolled-back bridge')
      assert.equal(b.days.spanish.count, 3)
    } else {
      assert.equal(sheets.length, 2, 'resent to the upgraded bridge')
      assert.deepEqual(sheets[1], sheets[0])
      assert.equal(b.days.spanish.count, 3)
    }
  }
  // A year read answered after a newer 40-day read keeps the newer day.
  const b = bridge({ spanish: 2 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year())
  await editors.read(async () => b.year(), 371)
  const old = b.year()
  const slow = Promise.withResolvers<Year>()
  const reading = editors.read(slow.promise, 371)
  b.days.spanish.count = 3
  await editors.read(async () => b.year(), 40)
  slow.resolve(old)
  assert.equal((await reading).entries[date].spanish.count, 3, 'an older read answers with the newer day')
  assert.equal(editors.open('spanish', date, undefined, 'a').draft.count, 3)
})

test('a quick log given up on at the deadline that commits late: the next sheet checks its day, other habits still add', async t => {
  // The editors' timers do not hold the event loop open; an app's does.
  const keep = setInterval(noop, 1000)
  t.after(() => clearInterval(keep))
  const b = bridge({ spanish: 2, walk: 0 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year(), undefined, { deadlineMs: 250, lateMs: 2000 })
  await editors.read(async () => b.year(), 371)
  const late = Promise.withResolvers<void>()
  await assert.rejects(editors.write(async () => { await late.promise; return b.commit({ id: 'spanish', date, delta: 1 }) }), /did not answer/)
  await new Promise(resolve => setTimeout(resolve, 30))
  // A read while it may still land is shown, never taken as the bridge's day.
  await editors.read(async () => b.year(), 371)
  // Another habit's step is still added.
  await editors.open('walk', date, { count: 0 }, 'a').save(plain(1), null, noop)
  assert.equal(b.days.walk.count, 1)
  late.resolve()
  await tick()
  assert.equal(b.days.spanish.count, 3)
  // The owner, who saw the +1 fail, makes the day say 3.
  const sheet = editors.open('spanish', date, { count: 2 }, 'a')
  await assert.rejects(sheet.save(plain(3), null, noop), /This day changed/)
  const fresh = editors.open('spanish', date, b.year().entries[date].spanish, 'a')
  assert.equal(fresh.draft.count, 3)
  await fresh.save(fresh.draft, null, noop)
  assert.equal(b.days.spanish.count, 3, 'counted once')
  // A request that never settles is watched only for `lateMs`; reads count again after it.
  const quiet = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year(), undefined, { deadlineMs: 100, lateMs: 30 })
  await quiet.read(async () => b.year(), 371)
  await assert.rejects(quiet.write(() => new Promise(() => { setTimeout(noop, 500) })), /did not answer/)
  await new Promise(resolve => setTimeout(resolve, 60))
  b.days.spanish.count = 7
  await quiet.read(async () => b.year(), 371)
  assert.equal(quiet.open('spanish', date, undefined, 'a').draft.count, 7, 'reads count again after lateMs')
})

test('while a write given up on may still land, a refresh shows what the bridge holds, and the next sheet still checks its day', async t => {
  const keep = setInterval(noop, 1000)
  t.after(() => clearInterval(keep))
  const b = bridge({ spanish: 2 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year(), undefined, { deadlineMs: 250, lateMs: 2000 })
  await editors.read(async () => b.year(), 371)
  const late = Promise.withResolvers<void>()
  await assert.rejects(editors.write(async () => { await late.promise; return b.commit({ id: 'spanish', date, delta: 1 }) }), /did not answer/)
  // Another device changes the day while the +1 may still land.
  b.days.spanish.count = 5
  for (const days of [371, 40]) {
    const shown = await editors.read(async () => b.year(), days)
    assert.equal(shown.entries[date].spanish.count, 5, `a refresh of ${days} days shows the bridge, not the day before the timeout`)
  }
  // It is not the baseline: a sheet opened now checks its day before it sends.
  await assert.rejects(editors.open('spanish', date, { count: 5 }, 'a').save(plain(6), null, noop), /This day changed/)
  assert.equal(b.posts.length, 0)
  late.resolve()
  await tick()
  assert.equal(b.days.spanish.count, 6)
  // Once it lands, the next save checks its day again, and the sheet after that opens on it.
  await assert.rejects(editors.open('spanish', date, { count: 6 }, 'a').save(plain(7), null, noop), /This day changed/)
  assert.equal(editors.open('spanish', date, b.year().entries[date].spanish, 'a').draft.count, 6)
  assert.equal(b.posts.length, 1, 'only the late +1 reached the bridge')
})

test('a rollback read while a lost save may still land stops its resend', async t => {
  const keep = setInterval(noop, 1000)
  t.after(() => clearInterval(keep))
  const b = bridge({ spanish: 2, walk: 0 })
  const late = Promise.withResolvers<void>()
  let hold = true
  const editors = createDayEditors(async (fields: any) => {
    if (hold) { hold = false; await late.promise }
    return b.commit(fields)
  }, async () => b.year(), undefined, { deadlineMs: 250, lateMs: 2000 })
  await editors.read(async () => b.year(), 371)
  await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(3), null, noop), /did not answer/)
  // The bridge is rolled back to a version without receipts, and a refresh says so.
  b.old = true
  await editors.read(async () => b.year(), 371)
  await editors.write(async () => b.commit({ id: 'walk', date, delta: 1 }))
  assert.equal(b.posts.filter(p => p.id === 'spanish').length, 0, 'the lost save is not resent to a bridge without receipts')
  late.resolve()
  await tick()
  assert.equal(b.days.spanish.count, 3, 'counted once')
})

test('a sheet saved before any live read asks the bridge first, so a lost save keeps its ID and counts once', async t => {
  const keep = setInterval(noop, 1000)
  t.after(() => clearInterval(keep))
  for (const old of [false, true]) {
    const b = bridge({ spanish: 2 }, { old })
    const late = Promise.withResolvers<void>()
    let hold = true
    const editors = createDayEditors(async (fields: any) => {
      if (hold) { hold = false; await late.promise }
      return b.commit(fields)
    }, async () => b.year(), undefined, { deadlineMs: 250, lateMs: 2000 })
    // The iPhone paints its stored copy at launch: nothing live has answered yet.
    const stored = Object.assign(b.year(), { [STORED]: true })
    await editors.read(Promise.resolve(stored), 371)
    const opened = stored.entries[date].spanish
    await assert.rejects(editors.open('spanish', date, opened, 'a').save(plain(3), null, noop), /did not answer/)
    const again = editors.open('spanish', date, opened, 'a')
    if (old) {
      // A bridge without receipts: the retry checks the day, which the late save may still change.
      late.resolve()
      await tick()
      await assert.rejects(again.save(plain(3), null, noop), /This day changed/)
      assert.equal(b.days.spanish.count, 3, 'counted once')
      continue
    }
    assert.equal(again.draft.count, 3, 'the retry shows what was submitted')
    await again.save(again.draft, null, noop)
    late.resolve()
    await tick()
    assert.deepEqual(b.posts[1], b.posts[0], 'resent under its ID')
    assert.equal(b.days.spanish.count, 3, 'counted once')
  }
  // Offline at launch: the first read fails, nothing is sent and the draft waits.
  const b = bridge({ spanish: 2 })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => { throw new Error('offline') })
  const stored = Object.assign(b.year(), { [STORED]: true })
  await editors.read(Promise.resolve(stored), 371)
  await assert.rejects(editors.open('spanish', date, stored.entries[date].spanish, 'a').save(plain(3, 'n'), null, noop), /offline/)
  assert.equal(b.posts.length, 0)
  assert.deepEqual(editors.open('spanish', date, stored.entries[date].spanish, 'a').draft, plain(3, 'n'))
})

test('a save the bridge refuses for a habit made again reads the parent again, and nothing is retried', async () => {
  const b = bridge({ spanish: 2 }, { checks: true })
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year())
  await editors.read(async () => b.year(), 371)
  b.habits[0].createdAt = 'z'
  b.days.spanish = { count: 0 }
  const applied: any[] = []
  await assert.rejects(editors.open('spanish', date, { count: 2 }, 'a').save(plain(3), null, data => applied.push(data)), /409/)
  await tick()
  assert.equal(applied.at(-1)?.habits[0].createdAt, 'z', 'the parent is read again and gets the replacement')
  assert.equal(b.posts.length, 1, 'nothing retried')
  assert.deepEqual(b.days.spanish, { count: 0 })
  await editors.open('spanish', date, applied.at(-1).entries[date].spanish, 'z').save(plain(1), null, noop)
  assert.equal(b.days.spanish.count, 1)
})

test('a blank creation time reads as the epoch, so a habit made again over one is still told apart', async () => {
  const b = bridge({ spanish: 2 }, { checks: true })
  b.habits[0].createdAt = ''
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => b.year())
  await editors.read(async () => b.year(), 371)
  const results: string[] = []
  for (const born of ['', ' ', undefined]) {
    const save = editors.open('spanish', date, b.year().entries[date].spanish, born).save(plain(b.days.spanish.count + 1), null, noop)
    results.push(await save.then(() => 'saved', (error: Error) => error.message))
  }
  assert.deepEqual(results, ['saved', 'saved', 'saved'], 'a blank or missing time saves as the epoch')
  assert.deepEqual(b.posts.map(p => p.habitCreatedAt), [EPOCH, EPOCH, EPOCH], 'names the epoch')
  assert.equal(b.days.spanish.count, 5)
  // Made again with a real time: an old sheet is refused by the bridge, then by the client once it has read it.
  b.habits[0].createdAt = '2026-03-08T10:00:00.000Z'
  b.days.spanish = { count: 1, note: 'new' }
  await assert.rejects(editors.open('spanish', date, { count: 5 }, '').save(plain(6, 'old'), null, noop), /409/)
  await editors.read(async () => b.year(), 371)
  await assert.rejects(editors.open('spanish', date, { count: 5 }, '').save(plain(6, 'old'), null, noop), /Refresh and reopen/)
  assert.deepEqual(b.days.spanish, { count: 1, note: 'new' }, 'the replacement is untouched')
})

test('a sheet opened on an older habit leaves the replacement\'s pending edit alone', async () => {
  const b = bridge({ spanish: 2 })
  b.habits[0].createdAt = 'z'
  let loseNext = true
  const sent: any[] = []
  // The first save never reaches the bridge: only the kept pending edit can bring it back.
  const editors = createDayEditors(async (fields: any) => {
    sent.push(fields)
    if (loseNext) { loseNext = false; throw lost() }
    return b.commit(fields)
  }, async () => b.year())
  await editors.read(async () => b.year(), 371)
  await assert.rejects(editors.open('spanish', date, { count: 2 }, 'z').save(plain(3, 'new'), null, noop), /lost/)
  // A parent still holding the habit before it was made again opens the day.
  const applied: any[] = []
  const stale = editors.open('spanish', date, { count: 7 }, 'a')
  await assert.rejects(stale.save(plain(8), null, data => applied.push(data)), /Refresh and reopen/)
  await tick()
  assert.equal(applied.at(-1)?.habits[0].createdAt, 'z', 'its parent is read again')
  const current = editors.open('spanish', date, { count: 3 }, 'z')
  assert.deepEqual(current.draft, plain(3, 'new'), 'the replacement keeps its pending edit')
  await current.save(current.draft, null, noop)
  assert.deepEqual(sent[1], sent[0], 'resent under its ID')
  assert.deepEqual(b.days.spanish, { count: 3, note: 'new' }, 'counted once')
})

test('a day check already out when a write given up on lands reads again, so the next sheet opens on what it left', async t => {
  const keep = setInterval(noop, 1000)
  t.after(() => clearInterval(keep))
  const b = bridge({ spanish: 2, walk: 0 })
  let holdRead = false
  let reading = false
  const gate = Promise.withResolvers<void>()
  const editors = createDayEditors(async (fields: any) => b.commit(fields), async () => {
    const year = b.year()
    if (holdRead) { reading = true; await gate.promise }
    return year
  }, undefined, { deadlineMs: 250, lateMs: 2000 })
  await editors.read(async () => b.year(), 371)
  const late = Promise.withResolvers<void>()
  await assert.rejects(editors.write(async () => { await late.promise; return b.commit({ id: 'spanish', date, delta: 1 }) }), /did not answer/)
  // The owner saw the +1 fail and sets the day to 3 by hand. That save checks its
  // day, and the late +1 lands while the check's read is out.
  holdRead = true
  const correcting = editors.open('spanish', date, { count: 2 }, 'a').save(plain(3), null, noop)
  while (!reading) await tick()
  late.resolve()
  await tick()
  assert.equal(b.days.spanish.count, 3)
  holdRead = false
  gate.resolve()
  const outcome = await correcting.then(() => 'saved', (error: Error) => error.message)
  assert.equal(b.days.spanish.count, 3, 'not counted twice')
  assert.match(outcome, /This day changed/, 'the check reads again and sees the late write')
  // The sheet opens on the day the late write left, and other habits still save.
  const sheet = editors.open('spanish', date, { count: 2 }, 'a')
  assert.equal(sheet.draft.count, 3, 'opens on the day after the late write')
  await editors.open('walk', date, { count: 0 }, 'a').save(plain(1), null, noop)
  assert.equal(b.days.walk.count, 1)
})

test('a write that ends after a reset leaves the next account\'s cache alone', async () => {
  let invalidations = 0
  const hold = Promise.withResolvers<any>()
  const editors = createDayEditors(async () => snapshot(2), async () => snapshot(2), () => { invalidations++ })
  const work = editors.write(() => hold.promise)
  await tick()
  const before = invalidations
  editors.reset()
  await assert.rejects(work, /Session expired/)
  hold.resolve(snapshot(3))
  await tick()
  assert.equal(invalidations, before, 'nothing invalidated for the next account')
})
