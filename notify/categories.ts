// notify/categories.ts — the routing table.
//
// One row per kind of thing Totem interrupts for. This file is the product: it
// decides what is allowed to wake a phone at 11pm, what collapses into a digest,
// and what can never be learned into silence.
//
// `away` says what happens to a queued one on a day the owner is away (away/hold.ts):
// 'send' goes out as usual, 'hold' waits. Stated on every row rather than derived from
// the quiet-hours column, so each new category decides (away/hold.test.ts checks).
//
// `pinned` is the important column. A pinned category ignores learned weights
// entirely — no amount of feedback stops a birthday or an approval code, because
// a system that quietly learns to stop telling you things is indistinguishable
// from one that is broken.

const HOUR = 60

export interface CategoryDef {
  label: string
  away?: string
  quietHours: string
  defaultEnabled?: boolean
  pinned?: boolean
  dedupeWindowMinutes?: number
  slot?: string | null
  deferred?: boolean
  leadMinutes?: number
  passive?: boolean
  textDedupe?: boolean
  timeSensitive?: boolean
}

/** A routing table: this file's, or one a sibling app brings (Bushido's). */
export type CategoryTable = Record<string, CategoryDef>

export const CATEGORIES: CategoryTable = {
  'reminder.adhoc': {
    label: 'Reminders you set',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 0,
    slot: null, // has its own time
  },
  'reminder.task': {
    label: 'Task reminders',
    away: 'send',
    quietHours: 'defer',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 0,
    slot: null,
    // Deferred until the local task core lands; declared here so the queue, the
    // settings UI and the feedback log already know the shape.
    deferred: true,
  },
  'task.due': {
    label: 'Tasks due today',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 12 * HOUR,
    slot: 'morning',
    deferred: true,
  },
  'task.overdue': {
    label: 'Overdue tasks',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 24 * HOUR,
    slot: 'morning',
    deferred: true,
  },
  // The phone's two halves of a Shortcut request. Both override quiet hours and
  // are pinned, because he is standing there holding the phone: a receipt that
  // waits until 07:00 is not a receipt, and a learned weight that quietly stops
  // answering him is the exact failure this column exists to prevent.
  'shortcut.received': {
    label: 'Request received',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  'shortcut.answered': {
    label: 'Answers to your requests',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  'calendar.event': {
    label: 'Before an event',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    leadMinutes: 10,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  'digest.morning': {
    label: 'Morning digest',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 12 * HOUR,
    slot: 'morning',
  },
  'digest.evening': {
    label: 'Evening digest',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 12 * HOUR,
    slot: 'night',
  },
  'person.birthday': {
    label: 'Birthdays',
    away: 'send',
    quietHours: 'defer',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 24 * HOUR,
    slot: 'morning',
  },
  // Nothing raises this any more (habit nudges were retired 2026-10-14); kept so
  // past notifications and their feedback still have a label.
  'habit.slipping': {
    label: 'Habits slipping',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 24 * HOUR,
    slot: 'evening',
  },
  // A friend finished a habit the owner shares with them (habits/share-http.ts).
  // Sent as it happens, straight through notifier.deliver, so quiet hours do not hold
  // it (a night habit is ticked late); one per friend, habit and day.
  'habit.shared': {
    label: 'Shared habits',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    dedupeWindowMinutes: 36 * HOUR,
    slot: null,
  },
  'goal.nearcomplete': {
    label: 'Nearly there',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 24 * HOUR,
    slot: 'evening',
  },
  'goal.slipping': {
    label: 'Goals slipping',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 7 * 24 * HOUR,
    slot: 'night',
  },
  // ---- the outside world (notify/feed.ts) --------------------------------
  // Time-sensitive and not about him: a model release at 2pm is stale by the
  // evening digest, so these go out on the scan that finds them rather than
  // waiting for a plan.
  'news.release': {
    label: 'New releases',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  'news.model': {
    label: 'AI models',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  'news.creator': {
    label: 'People you follow',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  'news.big': {
    label: 'Big news',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  // The two bundled ones, which behave nothing like the four above. They are not
  // "something happened, here it is" — they are a fixed appointment with the
  // world, three headlines at 07:15 and 18:00 and two good stories at 12:30. The
  // whole point is that they are bounded and predictable, so they are the easiest
  // thing here to leave on.
  'news.world': {
    label: 'World news',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    // Bundles carry an explicit dedupe key (one per delivery hour), which always
    // replaces. A time window on top of that would collapse the morning bundle
    // into the evening one.
    dedupeWindowMinutes: 0,
    slot: 'morning',
  },
  // Deliberately unpinned and deliberately separate from the hard news: good news
  // that cannot be turned off is advertising, and good news stapled to the bottom
  // of a world bundle is a story nobody reads.
  'news.good': {
    label: 'Good news',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 0,
    slot: 'midday',
  },
  // Timex collaboration drops — daily scan, notify only on new headlines; Sunday rollup.
  'news.timex': {
    label: 'Timex collabs',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  // ---- what the subscriptions are doing (notify/usage.ts) ----------------
  // A quota is a number he can act on — stop, switch provider, or spend the rest
  // of it — but only while the window is still open, so none of these override
  // quiet hours: at 3am there is nothing to do about it.
  'usage.limit': {
    label: 'AI quota running low',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 12 * HOUR,
    slot: 'afternoon',
  },
  'usage.blocked': {
    label: 'AI quota spent',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 6 * HOUR,
    slot: 'midday',
  },
  // Deliberately not pinned and deliberately quiet: "you are not using what you
  // pay for" is the most reasonable thing here to get tired of hearing.
  'usage.idle': {
    label: 'AI quota going unused',
    away: 'hold',
    quietHours: 'suppress',
    defaultEnabled: true,
    dedupeWindowMinutes: 24 * HOUR,
    slot: 'evening',
  },
  'job.failed': {
    label: 'Something broke',
    away: 'send',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 60,
    // The one category whose repeats are recognised by their words alone: a job
    // that fails twice in the hour with the same message has said nothing new.
    // Opt-in, because elsewhere the same words can be new news ("stopped
    // reporting" again after "back"). See notify/dedupe.ts.
    textDedupe: true,
    slot: null,
  },
  // Production alerts from outside (POST /api/alerts/:source) and the Dev tab's
  // GitHub watcher (CI failing on main, a runner offline). Shaped like
  // `job.failed`, but quiet hours override rather than defer: an outage at 2am
  // is still an outage at 7am, and a deferred alert is one he learns about late.
  // dev/alerts.ts collapses repeats within the hour before anything gets here.
  'alert.external': {
    label: 'External alerts',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    dedupeWindowMinutes: 60,
    slot: null,
  },
  // An orchestrated run (POST /api/dev/runs/:slug) that reported a new incident.
  // Its own row so it can be muted apart from outages. dev/runs.ts pushes the same
  // item at most once an hour. A run waiting on the owner is `thread.needs-you`.
  'dev.run': {
    label: 'Orchestrated run incidents',
    away: 'send',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 60,
    slot: null,
  },
  // A T3 Code thread, or an ORCH's waitingOnEthan line, blocked on the owner: a
  // decision, a secret, an approval, a PR to merge (dev/thread-notify.ts, POST
  // /api/dev/notify). Pinned: "you are needed" is not something to learn into
  // silence. dev/thread-notify.ts says the same item at most once an hour.
  'thread.needs-you': {
    label: 'Threads that need you',
    away: 'send',
    quietHours: 'defer',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 60,
    slot: null,
  },
  // A T3 Code thread's milestone: a PR opened or merged, a long task finished or
  // failed. `passive` sends it without sound or a buzz (iOS's passive interruption
  // level, a silent Web Push), so it is there to read without calling him over.
  // dev/thread-notify.ts sends one per thread per 15 minutes.
  'thread.update': {
    label: 'Thread updates',
    away: 'send',
    quietHours: 'defer',
    defaultEnabled: true,
    passive: true,
    dedupeWindowMinutes: 15,
    slot: null,
  },
  // The Fleet tab: a machine that stopped reporting for five minutes, and its
  // return. Deferred through quiet hours: a box down at 2am is still down at 7am.
  'fleet.offline': {
    label: 'Machine offline',
    away: 'send',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 60,
    slot: null,
  },
  // A Home Assistant URL moved without a token, which clears the saved one
  // (home/settings.ts). Pinned and sent on an away day: if the owner did not
  // make the change, someone holding the bridge secret did, and he should know
  // before he pastes a token for the new address.
  'home.settings': {
    label: 'Home Assistant settings changed',
    away: 'send',
    quietHours: 'defer',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  // Alarms (home/alarms/). An alarm is the one thing allowed through quiet hours
  // (docs/home-design.md invariant 4), so both alarm rows override them, are pinned
  // and go out on away days; `timeSensitive` asks iOS to break through a Focus.
  'home.alarm': {
    label: 'Alarm ringing (per alarm, off by default)',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    pinned: true,
    timeSensitive: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  // Home Assistant did not ring an armed alarm and Totem's backup did (or could not).
  'home.alarm-missed': {
    label: 'Alarm missed by Home Assistant',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    pinned: true,
    timeSensitive: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  // What "skip tomorrow's alarm", said to the satellite, did (or that it did nothing). An
  // answer to a command just spoken, so not held for quiet hours or away days.
  'home.alarm-skip': {
    label: 'Alarm skipped by voice',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  // The bedtime check found something that could keep tomorrow's alarm from ringing.
  // Not an alarm, so never in quiet hours: the engine sends it only outside them, and
  // a copy held until morning would arrive after the alarm, so it is dropped instead.
  'home.bedtime': {
    label: "Tomorrow's alarm may not ring",
    away: 'send',
    quietHours: 'suppress',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 12 * HOUR,
    slot: null,
  },
  'approval.pending': {
    label: 'Approval codes',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  'inbox.proposal': {
    label: 'Queued proposals',
    away: 'hold',
    quietHours: 'suppress',
    defaultEnabled: true,
    dedupeWindowMinutes: 2 * HOUR,
    slot: null,
  },
  // The voice journal, a few minutes after he saved an entry: what the digest
  // filed and where. He is usually still holding the phone, so it is not deferred;
  // not pinned either, because a morning ritual he already knows happened is the
  // one thing here he might reasonably learn to silence.
  'journal.ingested': {
    label: 'Journal digested',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  'journal.failed': {
    label: 'Journal problems',
    away: 'send',
    quietHours: 'defer',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  // A chat that finished while nobody was watching it: a long task sent from the
  // phone, a computer-use run, a tab that was closed mid-answer. Only sent when no
  // viewer is attached, so an answer read as it streams never also buzzes.
  'chat.finished': {
    label: 'Chat answers you walked away from',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  // A chat whose agent stopped to ask the owner questions (chat/questions.ts)
  // while nobody was watching it. The reply waits on the answers.
  'chat.question': {
    label: 'Chats waiting on your answers',
    away: 'send',
    quietHours: 'override',
    defaultEnabled: true,
    pinned: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
  // A recommendation the owner deferred, back on its review day (recs/service.ts).
  // It waits in the ledger either way, so it can wait for the morning.
  'rec.review': {
    label: 'Recommendations to decide again',
    away: 'hold',
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 0,
    slot: null,
  },
}

export const CATEGORY_NAMES = Object.keys(CATEGORIES)

// Unknown categories resolve to the most conservative row rather than throwing.
// A notification raised by code this table has not caught up with should still be
// delivered, quietly and deferrably, not lost.
//
// `table` is a parameter because this module is shared with Bushido, which has its
// own categories (a logged workout, a morning readiness score) and none of
// Totem's. The default keeps every existing caller unchanged.
export function categoryDef(name, table: CategoryTable = CATEGORIES): CategoryDef {
  return table[name] || {
    label: name,
    quietHours: 'defer',
    defaultEnabled: true,
    dedupeWindowMinutes: 60,
    slot: null,
  }
}

export const isPinned = (name, table: CategoryTable = CATEGORIES) => Boolean(categoryDef(name, table).pinned)

export function defaultCategorySettings(table: CategoryTable = CATEGORIES) {
  const out: Record<string, any> = {}
  for (const [name, def] of Object.entries(table)) {
    out[name] = { enabled: def.defaultEnabled, ...(def.leadMinutes ? { leadMinutes: def.leadMinutes } : {}) }
  }
  return out
}
