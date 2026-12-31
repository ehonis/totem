// Settled and snoozed chats, the way T3 Code parks threads.
//
// Settled: done with for now. The chat drops to a dimmed "Settled" shelf at the
// bottom of its list (Home, a project, or a folder: every list has its own), and
// comes back the moment the owner writes in it. A chat also settles on its own
// after `autoSettleDays` without activity, unless it is pinned, running, or the
// owner took it off the shelf by hand (settledOverride 'active'). Auto-settling
// is worked out here on read, never written, so changing the setting re-sorts
// every list at once and nothing is lost by turning it off.
//
// Snoozed: out of the way until a time. Waking is also worked out on read: a
// chat whose `snoozedUntil` has passed is back in the list, marked "Woke" until
// it is opened (opening clears the fields). A reply that finishes while the chat
// is snoozed wakes it early (the bridge sets `snoozedUntil` to that moment).
//
// A ghost chat (kind 'temporary': not kept, gone at midnight) never sits on the
// Settled shelf: settled, it is off every list (`ghostGone`), and Settle by hand
// deletes it once its Undo has passed (settleThread in store.ts).
//
// The bridge stores the fields (chat/store.ts) and clears them whenever he
// writes in the chat (wakeOnOwnerMessage there, ownerMessageChange here);
// everything else about them lives in this file.
import type { ChatThread } from './types'

export const HOUR_MS = 3_600_000
export const DAY_MS = 24 * HOUR_MS

export type Shelf = 'active' | 'snoozed' | 'settled'

export const isSnoozed = (t: ChatThread, now: number) => !!t.snoozedUntil && t.snoozedUntil > now

/**
 * Its agent waits for something and Totem wakes it when it happens (`waits`, chat/waits.ts on the
 * bridge). As in T3 Code, a waiting chat counts as working: under Working, never settled on its own.
 */
export const isWaiting = (t: Pick<ChatThread, 'waits'>) => !!t.waits?.length

/** When a snooze ran out (or a reply woke it), while the chat hasn't been opened since; 0 otherwise. */
export const wokeAt = (t: ChatThread, now: number) => (t.snoozedUntil && t.snoozedUntil <= now ? t.snoozedUntil : 0)

/** The chat's last activity: a message, coming off the shelf, or waking up. */
export const activeAt = (t: ChatThread, now: number) => Math.max(t.updatedAt || 0, t.unsettledAt || 0, wokeAt(t, now))

/**
 * When he last wrote in the chat, took it off the shelf, or started it: what a finished task is
 * measured against. A summary's or window's messages can be cut short of his latest, so the
 * bridge's `lastOwnerAt` counts too; a `/compact` the bridge ran is not him writing.
 */
export function ownerAt(t: ChatThread): number {
  let at = Math.max(t.createdAt || 0, t.unsettledAt || 0, t.lastOwnerAt || 0)
  for (const m of t.messages || []) if (m.role === 'user' && m.command !== 'compact' && m.createdAt > at) at = m.createdAt
  return at
}

/**
 * When the chat's linked task was finished (`taskDoneAt`, which the bridge adds from the task
 * list), if that came after he last wrote in it; 0 otherwise. T3 Code settles a thread when its
 * pull request merges after the thread's latest message; a linked task is Totem's pull request.
 * A task finished before his latest message doesn't count: he came back to the chat for
 * something else.
 */
/**
 * Where a chat stands in the lists: when he last wrote in it (or started it, took it off the
 * shelf, or it woke from a snooze). Never the agent's activity: `updatedAt` moves with every
 * streamed reply, so sorting by it made chats running side by side swap places on each update.
 * A chat keeps its place until he does something with it.
 */
export const placedAt = (t: ChatThread, now: number) => Math.max(ownerAt(t), wokeAt(t, now))

export const taskDoneSince = (t: ChatThread) => (t.taskDoneAt && t.taskDoneAt >= ownerAt(t) ? t.taskDoneAt : 0)

/** The chat's work is done: its agent said so (mark_chat_done) or its task was finished since he last wrote. */
const finishedAt = (t: ChatThread) => Math.max(t.doneAt || 0, taskDoneSince(t))

/**
 * When the chat settled (by hand, or the activity it auto-settled after); 0 if it isn't settled.
 * A chat its agent marked done (`doneAt`, chat/done.ts on the bridge), or whose linked task was
 * finished (taskDoneSince), settles as soon as the owner has read the reply and moved off it
 * (`open`: it is the chat on screen, which stays put under him); turning auto-settle off
 * ("Never") turns that off too. Reopening the task brings it back, since nothing is written.
 * `waiting`: the chat waits on him (a question, an approval, the browser, a proposal:
 * attention.ts), so nothing but his own Settle shelves it.
 */
export function settledAt(t: ChatThread, now: number, autoDays: number, live = false, open = false, waiting = false): number {
  if (t.settledOverride === 'settled') return t.settledAt || t.updatedAt || 1
  if (waiting || t.settledOverride === 'active' || t.pinned || live || isWaiting(t) || !autoDays || isSnoozed(t, now)) return 0
  const at = activeAt(t, now)
  const finished = finishedAt(t)
  if (finished && !t.needsReply) return open ? 0 : Math.max(at, finished)
  return now - at >= autoDays * DAY_MS ? at : 0
}

/**
 * The agent marked this chat done, or its task was finished, and it hasn't settled yet (the reply
 * is still unread, or auto-settle is off): its row offers Settle in plain sight rather than
 * behind a hover or swipe.
 */
export const offersSettle = (t: ChatThread, shelf: Shelf, live = false) =>
  shelf === 'active' && !!finishedAt(t) && !live && !t.pinned && t.settledOverride !== 'active'

/**
 * The open chat that keeps its place while it's on screen (settledAt's `open`): any open chat but
 * one he opened from the Settled shelf (`openedSettled`, recorded by setActive), which stays there.
 */
export const keptOpenId = (activeId: string | null, openedSettled: string | null) => (activeId && activeId !== openedSettled ? activeId : null)

/** A ghost chat that has settled: listed nowhere, and deleted at midnight if not before. */
export const ghostGone = (t: ChatThread, settled: number) => t.kind === 'temporary' && settled > 0

/** Snoozed wins over settled, as in T3. `waiting` as for settledAt. */
export function shelfOf(t: ChatThread, now: number, autoDays: number, live = false, open = false, waiting = false): Shelf {
  if (isSnoozed(t, now)) return 'snoozed'
  return settledAt(t, now, autoDays, live, open, waiting) ? 'settled' : 'active'
}

/** A list split into its three shelves: active by where each stands (placedAt), snoozed soonest first, settled most recent first. `openId`: the chat on screen. */
export function shelve(threads: ChatThread[], now: number, autoDays: number, live: (id: string) => boolean = () => false, openId: string | null = null, waiting: (t: ChatThread) => boolean = () => false) {
  const active: ChatThread[] = []
  const snoozed: ChatThread[] = []
  const settled: { t: ChatThread; at: number }[] = []
  for (const t of threads) {
    if (isSnoozed(t, now)) { snoozed.push(t); continue }
    const at = settledAt(t, now, autoDays, live(t.id), t.id === openId, waiting(t))
    if (ghostGone(t, at)) continue
    if (at) settled.push({ t, at })
    else active.push(t)
  }
  active.sort((a, b) => placedAt(b, now) - placedAt(a, now) || a.id.localeCompare(b.id))
  snoozed.sort((a, b) => (a.snoozedUntil || 0) - (b.snoozedUntil || 0))
  settled.sort((a, b) => b.at - a.at || a.t.id.localeCompare(b.t.id))
  return { active, snoozed, settled: settled.map((s) => s.t) }
}

/** The earliest snooze still to run out, so a list can re-sort exactly then. */
export function nextWake(threads: ChatThread[], now: number) {
  let next = 0
  for (const t of threads) if (isSnoozed(t, now) && (!next || t.snoozedUntil! < next)) next = t.snoozedUntil!
  return next
}

// --- what a change writes -------------------------------------------------------
// Every field a change touches, so the bridge stores exactly this and an undo can
// send the old values back.

export type SettleFields = Pick<ChatThread, 'settledOverride' | 'settledAt' | 'unsettledAt' | 'snoozedUntil' | 'snoozedAt' | 'pinned' | 'needsReply' | 'keepUnread'>
const FIELDS = ['settledOverride', 'settledAt', 'unsettledAt', 'snoozedUntil', 'snoozedAt', 'pinned', 'needsReply', 'keepUnread'] as const

export const settleFieldsOf = (t: ChatThread): SettleFields => Object.fromEntries(FIELDS.map((k) => [k, t[k]])) as SettleFields

// The bridge cancels waits on Settle. Without the wait or the open view,
// an already finished chat would immediately settle itself again.
export function beforeSettle(t: ChatThread, now: number, autoDays: number, waiting: boolean, openedSettled: string | null) {
  const before = settleFieldsOf(t)
  if (openedSettled !== t.id && !before.settledOverride && settledAt({ ...t, waits: undefined }, now, autoDays, false, false, waiting)) {
    before.settledOverride = 'active'
  }
  return before
}

/** A page opened by Undo, or an older list, can still say "settled" after Undo saves.
 * Keep only the fields written during that read. Later reads take the bridge's values. */
export function createShelfSync() {
  type Changes = Map<string, SettleFields>
  const pending = new Map<string, { done: Promise<unknown>; fields: SettleFields }>()
  const reads = new Set<Changes>()

  function read() {
    const changed: Changes = new Map()
    for (const [id, write] of pending) changed.set(id, write.fields)
    reads.add(changed)
    return {
      merge<T extends ChatThread>(local: ChatThread | undefined, remote: T): T {
        const fields = changed.get(remote.id)
        if (!fields || !local) return remote
        const keep = Object.keys(fields).map(k => [k, local[k as keyof SettleFields]])
        return { ...remote, ...Object.fromEntries(keep) }
      },
      finish: () => reads.delete(changed),
    }
  }

  function save(id: string, change: SettleFields, send: () => Promise<unknown>, report: (error: unknown) => void) {
    for (const changed of reads) changed.set(id, { ...changed.get(id), ...change })
    const prior = pending.get(id)
    const done = (prior ? prior.done.then(send) : send()).catch(report).finally(() => {
      if (pending.get(id)?.done === done) pending.delete(id)
    })
    pending.set(id, { done, fields: { ...prior?.fields, ...change } })
  }

  return { read, save, pending: (id: string) => pending.get(id)?.done }
}

/** Settling unpins, ends any snooze, and clears "waiting on you": it's done with. */
export const settleChange = (now: number): SettleFields => ({ settledOverride: 'settled', settledAt: now, unsettledAt: undefined, snoozedUntil: undefined, snoozedAt: undefined, pinned: false, needsReply: undefined, keepUnread: undefined })

/** Off the shelf, to the top of the list, and kept there until he next writes in it. */
export const unsettleChange = (now: number): SettleFields => ({ settledOverride: 'active', settledAt: undefined, unsettledAt: now })

export const snoozeChange = (until: number, now: number): SettleFields => ({ snoozedUntil: until, snoozedAt: now })

/**
 * He wrote in it, by any way in: a settled chat comes back, a snoozed one wakes with its timer gone,
 * either at the top; auto-settle can have it again later, and the agent's "done" no longer stands.
 * The bridge's copy is wakeOnOwnerMessage in chat/store.ts, which lists the ways in.
 */
export const ownerMessageChange = (t: ChatThread, now: number): SettleFields & Pick<ChatThread, 'doneAt'> => ({
  settledOverride: undefined, settledAt: undefined, snoozedUntil: undefined, snoozedAt: undefined, doneAt: undefined,
  ...(t.settledOverride === 'settled' || isSnoozed(t, now) ? { unsettledAt: now } : {}),
})

/** Wake now (or acknowledge a wake): back in the list, at the top if it was still asleep. */
export const wakeChange = (t: ChatThread, now: number): SettleFields => ({ snoozedUntil: undefined, snoozedAt: undefined, ...(isSnoozed(t, now) ? { unsettledAt: now } : {}) })

// --- snooze presets -----------------------------------------------------------------
// The menus' presets are Settings → Chat › Snooze options, resolved by snooze/presets.ts
// (resolveSnoozePresets); what is left here is the custom form and the labels.

// Calendar days, not 24-hour steps, so a DST change doesn't land at 8:00 or 10:00.
const addDays = (base: Date, days: number) => { const d = new Date(base); d.setDate(d.getDate() + days); return d }
export const timeLabel = (d: Date) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

/**
 * The custom snooze form: a date and time ("2026-10-07", "14:30"), or a duration.
 * Returns the wake time, or an error to show under the form.
 */
export function customSnooze(
  input: { mode: 'date'; date: string; time: string } | { mode: 'duration'; amount: number; unit: 'minutes' | 'hours' | 'days' },
  now: number,
): { until: number } | { error: string } {
  if (input.mode === 'duration') {
    if (!Number.isFinite(input.amount) || input.amount <= 0) return { error: 'Enter a positive duration.' }
    if (input.unit === 'days') return { until: addDays(new Date(now), input.amount).getTime() }
    return { until: now + input.amount * (input.unit === 'hours' ? HOUR_MS : 60_000) }
  }
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.date)
  const t = /^(\d{1,2}):(\d{2})$/.exec(input.time)
  const bad = { error: 'Choose a valid date and time in the future.' }
  if (!d || !t) return bad
  const [y, mo, da, h, mi] = [+d[1], +d[2] - 1, +d[3], +t[1], +t[2]]
  const at = new Date(y, mo, da, h, mi, 0, 0)
  // A date that rolled over (Feb 30) or a local time a DST jump skipped.
  if (at.getFullYear() !== y || at.getMonth() !== mo || at.getDate() !== da || at.getHours() !== h || at.getMinutes() !== mi) return bad
  return at.getTime() > now ? { until: at.getTime() } : bad
}

// --- labels --------------------------------------------------------------------------

/** Time left on a snooze, rounded up: 45m, 3h, 2d. */
export function countdown(until: number, now: number) {
  const left = until - now
  if (left <= 0) return 'now'
  if (left < HOUR_MS) return `${Math.max(1, Math.ceil(left / 60_000))}m`
  if (left < DAY_MS) return `${Math.ceil(left / HOUR_MS)}h`
  return `${Math.ceil(left / DAY_MS)}d`
}

/** How long ago, compactly: now, 12m, 5h, 3d, 2w, 4mo, 1y. */
export function ago(ts: number, now: number) {
  const d = Math.max(0, now - ts)
  if (d < 60_000) return 'now'
  if (d < HOUR_MS) return `${Math.floor(d / 60_000)}m`
  if (d < DAY_MS) return `${Math.floor(d / HOUR_MS)}h`
  if (d < 14 * DAY_MS) return `${Math.floor(d / DAY_MS)}d`
  if (d < 60 * DAY_MS) return `${Math.floor(d / (7 * DAY_MS))}w`
  if (d < 365 * DAY_MS) return `${Math.floor(d / (30 * DAY_MS))}mo`
  return `${Math.floor(d / (365 * DAY_MS))}y`
}

/** A wake time for a toast or tooltip: "5:30 PM", "tomorrow 9:00 AM", "Mon 9:00 AM", "Oct 20, 9:00 AM". */
export function wakeDescription(until: number, now: number) {
  const wake = new Date(until)
  const time = timeLabel(wake)
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  const days = Math.floor((until - today.getTime()) / DAY_MS)
  if (days <= 0) return time
  if (days === 1) return `tomorrow ${time}`
  if (days < 7) return `${wake.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
  return `${wake.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time}`
}
