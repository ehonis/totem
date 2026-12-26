// Mirrored in mobile/src/lib/habits/dayEdit.ts. Compare with the entry the
// editor opened on, even if a refresh replaces it while the sheet is open.
interface Entry {
  count: number
  note?: string
  value?: number | null
  parts?: Record<string, number>
}

interface Changes {
  delta?: number
  note?: string
  value?: number | null
  parts?: Record<string, number | null>
}

type Draft = { count: number; note: string; value: string; parts: Record<string, string> }
type Metric = { label: string; parts: { key: string }[] }

export type DaySave = Changes & { editId: string }

// An intent has one identity and baseline until the bridge confirms delivery.
export function createDayEdit(opening: Entry | undefined) {
  const editId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return (draft: Draft, metric?: Metric | null): DaySave => ({
    editId, ...dayChanges(opening, draft, metric),
  })
}

function reading(text: string, error: string) {
  if (!text.trim()) return null
  const n = Number(text)
  if (!Number.isFinite(n)) throw new Error(error)
  return n
}

export function dayChanges(opening: Entry | undefined, draft: Draft, metric?: Metric | null): Changes {
  const changes: Changes = {}
  const delta = draft.count - (opening?.count ?? 0)
  if (delta) changes.delta = delta
  const note = draft.note.trim()
  if (note !== (opening?.note ?? '')) changes.note = note
  if (metric) {
    const value = reading(draft.value, `${metric.label} must be a number.`)
    if (value !== (opening?.value ?? null)) changes.value = value
    for (const { key } of metric.parts) {
      const part = reading(draft.parts[key] ?? '', 'Breakdown values must be numbers.')
      if (part !== (opening?.parts?.[key] ?? null)) {
        changes.parts ??= {}
        changes.parts[key] = part
      }
    }
  }
  return changes
}

type Snapshot = {
  today: string
  entries: Record<string, Record<string, Entry>>
  habits?: { id: string; createdAt?: string }[]
  // 1 when the bridge keeps day-edit receipts, so a repeated editId cannot count twice.
  dayEdits?: number
}

// Marks a habits answer the iPhone app took from its stored copy, not from the bridge.
export const STORED = Symbol.for('totem.habits.stored')

type Sent = { fields: DaySave & { id: string; date: string }; after: Entry }
type Intent = {
  id: string
  date: string
  born?: string
  // What the draft is relative to: the entry shown when the sheet first opened,
  // or what a confirmed submission left.
  opening: Entry | undefined
  draft: Draft
  metric?: Metric | null
  // Writes this client had issued, and whether every one had settled with a
  // known outcome, when the sheet opened.
  seen: number
  clean: boolean
  // A submission whose reply never came, sent to a bridge that keeps receipts:
  // resent byte for byte before anything else.
  sent?: Sent
  // A queued task owns this intent: nothing else sends or settles it.
  busy?: boolean
  // No sheet may save this intent object again.
  settled?: boolean
}

function draftOf(entry?: Entry): Draft {
  return {
    count: entry?.count ?? 0,
    note: entry?.note ?? '',
    value: String(entry?.value ?? ''),
    parts: Object.fromEntries(Object.entries(entry?.parts ?? {}).map(([key, n]) => [key, String(n)])),
  }
}

function submitted(draft: Draft): Entry {
  return {
    count: draft.count,
    note: draft.note.trim(),
    value: draft.value.trim() ? Number(draft.value) : null,
    parts: Object.fromEntries(Object.entries(draft.parts).filter(([, v]) => v.trim()).map(([key, v]) => [key, Number(v)])),
  }
}

// The note and readings of unsent changes on a day that has changed since: the
// count step is dropped, because the new count may already include it.
function rebased(current: Entry | undefined, changes: Changes) {
  const draft = draftOf(current)
  if (changes.note !== undefined) draft.note = changes.note
  if (changes.value !== undefined) draft.value = String(changes.value ?? '')
  for (const [key, value] of Object.entries(changes.parts ?? {})) draft.parts[key] = String(value ?? '')
  return draft
}

const shape = (e?: Entry) => JSON.stringify([
  e?.count ?? 0, e?.note ?? '', e?.value ?? null, Object.entries(e?.parts ?? {}).sort(([a], [b]) => a.localeCompare(b)),
])
const empty = (changes: Changes) => Object.keys(changes).length === 0
const statusOf = (error: unknown) => (error as { status?: number })?.status
// Answers that say nothing about whether a write landed, or that a later try can pass.
const RETRY = new Set([401, 403, 408, 425, 429])
// The bridge answered and refused for good: nothing from that request was
// recorded (or, for 409, its ID already holds another body). Anything else,
// a 5xx, a timeout or a lost connection included, may have landed.
const refused = (error: unknown) => {
  const status = statusOf(error)
  return typeof status === 'number' && status >= 400 && status < 500 && !RETRY.has(status)
}

function changesOf(intent: Intent) {
  try {
    return dayChanges(intent.opening, intent.draft, intent.metric)
  } catch {
    return {}
  }
}

// The bridge reads a missing or blank creation time as the epoch, and so does this.
const EPOCH = new Date(0).toISOString()
const stamp = (createdAt: unknown) => typeof createdAt === 'string' && createdAt.trim() ? createdAt : EPOCH

function sameHabit(intent: Intent, habits: Snapshot['habits']) {
  if (!Array.isArray(habits)) return true
  const habit = habits.find(h => h?.id === intent.id)
  return !!habit && (!intent.born || stamp(habit.createdAt) === intent.born)
}

const identity = (habits: Snapshot['habits']) => JSON.stringify((habits ?? []).map(h => [h?.id, stamp(h?.createdAt)]).sort())

function shiftDay(key: string, days: number) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

// One owner per client. Habits and Overview may have different cached parents,
// and a sheet can go away while its POST is still on the wire.
//
// Every habit write from this client goes out one at a time, so the bridge
// commits them in the order they were sent and each reply is newer than the
// last. A sheet opens on the newest snapshot this client has. A stored copy
// or a read that overlapped a write, a request given up on, or a newer read
// is shown but never becomes that snapshot. A parent that has only a stored
// copy can still open a sheet on it: its step is added to whatever the bridge
// holds, like any other writer's, after one read that says whether the bridge
// keeps receipts.
//
// Only a submission whose reply never came keeps its old baseline: it is
// resent with the same ID and body before any later write, and whatever the
// owner changed after it goes under a new ID. It is resent only while the
// bridge's newest answer says it keeps receipts; once one says it does not,
// the next save of that day checks the day instead. A bridge rolled back
// before this client hears from it again cannot be told apart from the one
// that answered last.
//
// Whether to send, resend or check the day is decided inside the queue, after
// every earlier write has settled, and each answer counts only for the account
// that asked: signing out or switching bridge drops every later step, and the
// account is checked again right before anything is recorded.
export function createDayEditors<T extends Snapshot>(
  post: (fields: DaySave & { id: string; date: string }) => Promise<T>,
  refresh: () => Promise<T>,
  invalidate?: () => void,
  { deadlineMs = 60_000, lateMs = 5 * deadlineMs }: { deadlineMs?: number; lateMs?: number } = {},
) {
  const pending = new Map<string, Intent>()
  let account = 0
  let queue: Promise<unknown> = Promise.resolve()
  let issued = 0
  let unsettled = 0
  // Writes given up on at the deadline that may still land, watched for at most `lateMs`.
  let wild = 0
  // Counts those that settled (or stopped being watched), so a read can tell one landed while it was out.
  let landed = 0
  // A write may have landed without its outcome known: check a day before sending.
  let doubtful = false
  // Whether the bridge's newest answer said it keeps day-edit receipts;
  // undefined until one has answered.
  let receipts: boolean | undefined
  let latest: T | undefined
  // The habits (ids and creation times) of the newest answer from the bridge.
  // Kept when a short read finds a habit recreated and `latest` is dropped.
  let known: Snapshot['habits']
  // Reads in the order they were made; an older one never replaces a newer one.
  let reads = 0
  let newest = 0

  const expired = () => new Error('Session expired')
  const reopen = () => new Error('Refresh and reopen this day to make another change.')
  const changedDay = () => Object.assign(new Error('This day changed. Reopen it to see the latest.'), { changed: true })
  // Throws unless the account that asked is still the current one. Called right
  // before anything is recorded, since a reset can land between two awaits.
  const alive = (owner: number) => { if (owner !== account) throw expired() }

  // Each request or queued task still waiting registers how to end it, so a
  // reset rejects it at once. A registration is removed as soon as its work
  // settles, so nothing keeps a reply alive after it is handled.
  const waiting = new Set<() => void>()
  function guard<R>(work: Promise<R>): Promise<R> {
    let stop!: () => void
    const stopped = new Promise<never>((_, reject) => { stop = () => reject(expired()) })
    stopped.catch(() => {})
    waiting.add(stop)
    const done = () => { waiting.delete(stop) }
    const out = Promise.race([work, stopped])
    out.then(done, done)
    return out
  }

  function reset() {
    for (const stop of [...waiting]) stop()
    waiting.clear()
    account++
    issued++
    unsettled = 0
    wild = 0
    doubtful = false
    receipts = undefined
    queue = Promise.resolve()
    for (const intent of pending.values()) intent.settled = true
    pending.clear()
    latest = undefined
    known = undefined
  }

  function forget(key: string, intent: Intent) {
    if (pending.get(key) === intent) pending.delete(key)
    intent.settled = true
    if (intent.sent) doubtful = true
  }

  // A deleted or recreated habit takes its unconfirmed edits with it.
  function prune(habits: Snapshot['habits']) {
    if (!Array.isArray(habits)) return
    for (const [key, intent] of pending) if (!intent.busy && !sameHabit(intent, habits)) forget(key, intent)
  }

  function accept(owner: number, data: T) {
    alive(owner)
    latest = data
    if (Array.isArray(data.habits)) known = data.habits
    prune(data.habits)
  }

  // A write given up on at the deadline may still land. Until it settles, or
  // `lateMs` passes, no read is taken as the bridge's state and every sheet
  // checks its day; once it settles, the next save checks its day again.
  function watch(owner: number, work: Promise<unknown>) {
    wild++
    let timer: ReturnType<typeof setTimeout> | undefined
    let watching = true
    // A reset stops watching at once.
    const stop = () => { watching = false; clearTimeout(timer) }
    waiting.add(stop)
    const done = () => {
      if (!watching) return
      stop()
      waiting.delete(stop)
      if (owner !== account) return
      wild--
      landed++
      doubtful = true
    }
    timer = setTimeout(done, lateMs)
    ;(timer as { unref?: () => void })?.unref?.()
    work.then(done, done)
  }

  // One request for this account, given up after the deadline as a lost reply.
  // Its answer, or its error, counts only while the account is the same.
  async function call<R>(owner: number, request: () => Promise<R>, late?: (work: Promise<R>) => void): Promise<R> {
    alive(owner)
    let timer: ReturnType<typeof setTimeout> | undefined
    let gaveUp = false
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { gaveUp = true; reject(new Error('The bridge did not answer.')) }, deadlineMs)
      // Node only: a request left waiting must not keep a test process alive.
      ;(timer as { unref?: () => void })?.unref?.()
    })
    deadline.catch(() => {})
    let work: Promise<R> | undefined
    let result: R
    try {
      work = request()
      result = await guard(Promise.race([work, deadline]))
    } catch (error) {
      if (gaveUp && work && owner === account) late?.(work)
      alive(owner)
      throw error
    } finally {
      clearTimeout(timer)
    }
    alive(owner)
    return result
  }

  async function send(owner: number, request: () => Promise<T>, doubt = true) {
    alive(owner)
    invalidate?.()
    try {
      const data = await call(owner, request, doubt ? work => watch(owner, work) : undefined)
      alive(owner)
      if (!data?.entries) throw new Error('Missing habit save response')
      receipts = data.dayEdits === 1
      return data
    } finally {
      // Not for an account that has gone: its cache belongs to the next one.
      if (owner === account) invalidate?.()
    }
  }

  // Resend an unanswered submission under its ID and body. Settles only this intent.
  // Answers undefined, sending nothing, when the bridge's newest answer says it
  // keeps no receipts: the save is then checked against its day like any other.
  async function deliver(owner: number, key: string, intent: Intent): Promise<T | undefined> {
    alive(owner)
    const sent = intent.sent!
    if (!sameHabit(intent, known)) {
      forget(key, intent)
      throw reopen()
    }
    if (!receipts) {
      intent.sent = undefined
      intent.clean = false
      doubtful = true
      return undefined
    }
    let data: T
    try {
      data = await send(owner, () => post(sent.fields))
    } catch (error) {
      if (owner === account && refused(error)) forget(key, intent)
      throw error
    }
    accept(owner, data)
    if (intent.sent === sent) {
      intent.sent = undefined
      intent.opening = sent.after
    }
    return data
  }

  // Earlier unconfirmed submissions go first, so nothing lands ahead of them.
  async function flush(owner: number, except?: Intent) {
    for (const [key, intent] of [...pending]) {
      alive(owner)
      if (intent === except || !intent.sent || intent.busy || pending.get(key) !== intent) continue
      intent.busy = true
      try {
        const data = await deliver(owner, key, intent)
        alive(owner)
        // Nothing typed after it, or its habit was replaced since: the intent is done.
        if (data && pending.get(key) === intent && (empty(changesOf(intent)) || !sameHabit(intent, known))) {
          pending.delete(key)
          intent.settled = true
        }
      } catch (error) {
        alive(owner)
        // Refused for good: it is forgotten, and later writes may go.
        if (!refused(error) && !intent.settled) throw error
      } finally {
        intent.busy = false
      }
    }
  }

  type Step = { refresh?: (data: T) => void }
  function enqueue<R>(owner: number, step: (ctx: Step) => Promise<R>, own?: Intent): Promise<R> {
    issued++
    unsettled++
    const ctx: Step = {}
    const task = guard(queue.then(async () => {
      try {
        alive(owner)
        await flush(owner, own)
        alive(owner)
        return await step(ctx)
      } finally {
        // Released before the next task looks at it.
        if (own) own.busy = false
      }
    }))
    // The tail keeps no result alive.
    queue = task.then(() => {}, () => {})
    const settle = () => {
      if (owner !== account) return
      unsettled--
      const apply = ctx.refresh
      if (apply) void read(refresh, 371).then(data => { if (owner === account && data?.entries) apply(data) }, () => {})
    }
    return task.then(value => { settle(); return value }, error => { settle(); throw error })
  }

  // A read is the bridge's state only if no write of ours was out while it was,
  // no newer read has already answered, and it came from the bridge, not from a
  // stored copy. Only then does it say whether the bridge keeps receipts. While a
  // write given up on may still land, such a read is shown as it is, but it never
  // becomes the baseline or clears the doubt.
  async function read(request: Promise<T> | (() => Promise<T>), days: number) {
    const owner = account
    const quiet = unsettled === 0
    const calm = wild === 0
    const before = issued
    const order = ++reads
    const data = await (typeof request === 'function' ? request() : request)
    alive(owner)
    if (!data?.entries) return data
    const stored = !!(data as unknown as Record<symbol, unknown>)[STORED]
    if (stored || !quiet || before !== issued || order < newest) return latest ?? data
    newest = order
    receipts = data.dayEdits === 1
    if (Array.isArray(data.habits)) known = data.habits
    if (!calm) {
      prune(data.habits)
      return data
    }
    if (days >= 371) {
      accept(owner, data)
      doubtful = false
    } else {
      prune(data.habits)
      if (latest && Array.isArray(data.habits) && identity(latest.habits) !== identity(data.habits)) {
        // A habit came, went or was recreated: the next send reads the whole year again.
        latest = undefined
      } else if (latest) {
        // The bridge sends the days from `days` before today through today.
        const floor = shiftDay(data.today, -days)
        const entries = Object.fromEntries(Object.entries(latest.entries).filter(([day]) => day < floor || day > data.today))
        for (const [day, habits] of Object.entries(data.entries)) if (day >= floor) entries[day] = habits
        latest = { ...latest, today: data.today, entries }
      }
    }
    return data
  }

  // Habit writes from outside the day sheet. `doubt` is false for writes that
  // never touch a day.
  function write(request: () => Promise<T>, { doubt = true }: { doubt?: boolean } = {}) {
    const owner = account
    return enqueue(owner, async ctx => {
      try {
        const data = await send(owner, request, doubt)
        accept(owner, data)
        return data
      } catch (error) {
        alive(owner)
        if (doubt && !refused(error)) {
          doubtful = true
          ctx.refresh = () => {}
        }
        throw error
      }
    })
  }

  // A sheet that opened while a write's outcome was unknown, that another write
  // overtook, or that carries work from an earlier sheet sends only if its day
  // still reads as it did.
  async function check(owner: number, key: string, intent: Intent, apply: (data: T) => void) {
    if (doubtful || !latest) {
      // A write given up on that settles while the read is out may have landed
      // on either side of it: read again once it has.
      for (let seen = -1; seen !== landed;) {
        seen = landed
        const data = await call(owner, refresh)
        alive(owner)
        if (!data?.entries) throw new Error('Missing habit data')
        receipts = data.dayEdits === 1
        accept(owner, data)
      }
      // One still out may land after this read.
      doubtful = wild > 0
    }
    if (!sameHabit(intent, latest!.habits)) {
      forget(key, intent)
      // The parent gets the replacement, so a reopened sheet opens on it.
      apply(latest!)
      throw reopen()
    }
    if (shape(latest!.entries[intent.date]?.[intent.id]) === shape(intent.opening)) return
    apply(latest!)
    throw changedDay()
  }

  function open(id: string, date: string, entry?: Entry, born?: string) {
    const owner = account
    const key = JSON.stringify([id, date])
    if (born !== undefined) born = stamp(born)
    let prior = pending.get(key)
    if (prior && born && prior.born && prior.born !== born) {
      if (Array.isArray(known) && sameHabit(prior, known)) {
        // The pending edit is on the habit the bridge has now: this sheet opened
        // on an older one. It saves nothing, and its parent is read again.
        const save = async (_draft: Draft, _metric: Metric | null | undefined, apply: (data: T) => void): Promise<DaySave> => {
          void read(refresh, 371).then(data => { if (owner === account && data?.entries) apply(data) }, () => {})
          throw reopen()
        }
        return { draft: draftOf(entry), save }
      }
      forget(key, prior)
      prior = undefined
    }
    let intent: Intent
    if (prior && !prior.settled && (prior.sent || prior.busy)) {
      // Still on its way: the sheet shows what was submitted.
      intent = prior
    } else {
      const current = latest ? latest.entries[date]?.[id] : entry
      const listed = Array.isArray(known) ? known.find(h => h?.id === id) : undefined
      intent = {
        id, date, born: born ?? prior?.born ?? (listed ? stamp(listed.createdAt) : undefined),
        opening: current, draft: draftOf(current), metric: prior?.metric,
        seen: issued,
        clean: !doubtful && unsettled === 0 && wild === 0,
      }
      if (prior) {
        // Work that never reached the bridge. On an unchanged day it opens as it
        // was; on a changed one only its note and readings are kept.
        if (shape(current) === shape(prior.opening)) {
          intent.opening = prior.opening
          intent.draft = prior.draft
        } else {
          intent.draft = rebased(current, changesOf(prior))
        }
        // Checked against the bridge before it is sent.
        intent.clean = false
        prior.settled = true
        pending.set(key, intent)
      }
    }

    async function save(draft: Draft, metric: Metric | null | undefined, apply: (data: T) => void) {
      const holder = pending.get(key)
      if (account !== owner || intent.settled || (holder && holder !== intent)) throw reopen()
      if (intent.busy) throw new Error('This day is still saving.')
      dayChanges(intent.sent ? intent.sent.after : intent.opening, draft, metric)
      const before = issued
      intent.draft = draft
      intent.metric = metric
      intent.busy = true
      pending.set(key, intent)
      let delta = 0
      let fields: DaySave | undefined
      try {
        const data = await enqueue(owner, async ctx => {
          let data: T | undefined
          // Until the bridge has said whether it keeps receipts (a sheet opened on
          // the iPhone's stored copy before any live read), ask it first: a save
          // whose reply is lost is resent under its ID only to one that does.
          if (receipts === undefined) {
            const live = await call(owner, refresh)
            alive(owner)
            if (!live?.entries) throw new Error('Missing habit data')
            receipts = live.dayEdits === 1
            if (Array.isArray(live.habits)) known = live.habits
            prune(live.habits)
          }
          // The habit this sheet opened on may have been deleted or recreated
          // since, even if a short read dropped the year that showed it.
          if (!sameHabit(intent, known)) {
            forget(key, intent)
            ctx.refresh = apply
            throw reopen()
          }
          if (intent.sent) {
            const sent = intent.sent
            try {
              data = await deliver(owner, key, intent)
            } catch (error) {
              if (owner === account && (!refused(error) || statusOf(error) === 409)) ctx.refresh = apply
              throw error
            }
            alive(owner)
            if (data) {
              delta += sent.fields.delta ?? 0
              fields = sent.fields
              // Its answer may show the habit replaced since: the rest stays unsent.
              if (!sameHabit(intent, known)) {
                forget(key, intent)
                ctx.refresh = apply
                throw reopen()
              }
            }
          }
          if (!data && (!intent.clean || before !== intent.seen || doubtful)) {
            await check(owner, key, intent, apply)
          }
          if (empty(dayChanges(intent.opening, draft, metric))) return data ?? latest
          // The bridge refuses it (409) if the habit was deleted or made again
          // since the sheet opened, even before this client has read that.
          const next = { id, date, ...(intent.born ? { habitCreatedAt: intent.born } : {}), ...createDayEdit(intent.opening)(draft, metric) }
          const kept = receipts === true
          try {
            data = await send(owner, () => post(next))
          } catch (error) {
            if (owner === account && !refused(error)) {
              // An older bridge keeps no receipt, so resending could count it
              // twice: the next save checks the day instead.
              if (kept) intent.sent = { fields: next, after: submitted(draft) }
              else doubtful = true
              ctx.refresh = apply
            } else if (owner === account && statusOf(error) === 409) {
              // The habit was made again (or the ID holds another body): the
              // parent is read again, and nothing is retried.
              ctx.refresh = apply
            }
            throw error
          }
          accept(owner, data)
          delta += next.delta ?? 0
          fields = next
          return data
        }, intent)
        alive(owner)
        if (pending.get(key) === intent) pending.delete(key)
        intent.settled = true
        if (data) apply(data)
        const { delta: _, ...rest } = fields ?? createDayEdit(intent.opening)(draft, metric)
        return (delta ? { ...rest, delta } : rest) as DaySave
      } catch (error) {
        alive(owner)
        if (pending.get(key) === intent && !intent.sent) {
          if ((error as { changed?: boolean })?.changed) {
            // Kept for the next open, which drops the count step.
            intent.settled = true
            const { delta: _, ...rest } = changesOf(intent)
            if (empty(rest)) pending.delete(key)
          } else if (refused(error) || empty(changesOf(intent))) {
            // The bridge refused it: the sheet can correct it and save again.
            pending.delete(key)
          }
        }
        throw error
      } finally {
        intent.busy = false
      }
    }
    return { draft: intent.draft, save }
  }

  // Changes on every reset, so a parent can drop an answer that reached it for
  // the account before.
  const generation = () => account

  return { open, read, write, reset, generation }
}
