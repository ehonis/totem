import { errorText, MISSING, resultJson } from './t3-lookup.ts';
import { t3SnoozeOf } from './t3-threads.ts';

// Keeping a linked T3 Code thread's snooze the same in Totem and in T3 Code
// (docs/task-t3-threads.md → Snoozing one). Both ways go through T3 Code's own tools on the
// `t3code` connection (todos/t3-lookup.ts):
//   Totem → T3 Code   a snooze set here is sent at once with t3_thread_organize, and a link
//                     whose send failed (`snoozePending`) is sent again on the next sync.
//   T3 Code → Totem   one t3_thread_list { snoozed: true } per machine the linked threads are
//                     on; a thread in it is snoozed until its `snoozedUntil`, a thread missing
//                     from a complete list is not snoozed. Run when a client reads the task
//                     board, at most once a minute and never holding the answer up, so a
//                     snooze set or lifted in T3 Code shows in Totem within a minute or two.
// Totem's copy stands while T3 Code cannot be asked: the chats panel never waits on it.

/** How long a snooze waits for T3 Code before answering; the send carries on after. */
export const SEND_WAIT_MS = 8_000;
/** At most one sync from T3 Code this often. */
export const SYNC_EVERY_MS = 60_000;
/** Deadlines: one send, one page of a machine's list, and a whole sync. */
export const SEND_TIMEOUT_MS = 20_000;
export const PAGE_TIMEOUT_MS = 15_000;
export const SYNC_TIMEOUT_MS = 45_000;
const PAGE = 100;
const MAX_PAGES = 10;
const LOG_EVERY_MS = 3_600_000;

export const NOT_CONNECTED = 'T3 Code is not connected (Settings → Connections), so only Totem has the snooze.';
/** The answer when there is no T3 Code to tell. */
export const notConnected = () => ({ ok: false, connected: false, error: NOT_CONNECTED });

function within(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, pending: true, error: 'T3 Code is taking a while; it will be told when it answers.' }), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * `service`: the todo service (snoozeT3Thread's helpers); `call(tool, args, { deadline })`: one
 * of T3 Code's tools, unnamespaced (gatewayT3Call), or null when Totem has no T3 Code connection.
 */
export function createT3SnoozeSync({ service, call = null, now = Date.now, syncEveryMs = SYNC_EVERY_MS, sendWaitMs = SEND_WAIT_MS, log = (_message) => {} }: {
  service: any; call?: any; now?: () => number; syncEveryMs?: number; sendWaitMs?: number; log?: (message: string) => void;
}) {
  // One line per machine or thread an hour: a machine left off for a week is not a log flood.
  const logged = new Map();
  function logHourly(key, message) {
    const at = Date.now();
    if (at - (logged.get(key) ?? -Infinity) < LOG_EVERY_MS) return;
    logged.set(key, at);
    log(message);
  }

  async function sendNow(thread, source: 'Tasks' | 'Automation') {
    if (typeof call !== 'function') return notConnected();
    const wake = t3SnoozeOf(thread);
    // A snooze that ran out before it reached T3 Code is dropped: an unsnooze now could lift a
    // newer snooze set there. The cost: a longer snooze T3 Code already had stands
    // (docs/task-t3-threads.md → Not covered).
    if (wake && Date.parse(wake) <= now()) {
      service.markT3SnoozeSent(thread);
      return { ok: true };
    }
    const args = wake
      ? { action: 'snooze', threadId: thread.threadId, environmentId: thread.environmentId, snoozedUntil: wake }
      : { action: 'unsnooze', threadId: thread.threadId, environmentId: thread.environmentId };
    let result;
    try { result = await call('t3_thread_organize', args, { deadline: Date.now() + SEND_TIMEOUT_MS, source }); } catch (error) {
      if (error?.code === 'T3_LOOKUP_UNAVAILABLE') return notConnected();
      const message = error?.message || String(error);
      if (!MISSING.test(message)) return { ok: false, error: message };
      result = null;
    }
    if (result?.isError && !MISSING.test(errorText(result))) {
      const message = errorText(result) || 'T3 Code refused the snooze.';
      logHourly(`send:${thread.environmentId}/${thread.threadId}`, `T3 Code snooze: ${thread.threadId}: ${message}`);
      return { ok: false, error: message };
    }
    // Done, or the thread is gone from T3 Code: either way there is nothing left to send.
    service.markT3SnoozeSent(thread);
    return { ok: true };
  }

  // One thread's sends go out in the order they were made, so an older snooze never lands
  // after the Wake or Undo that replaced it.
  const chains = new Map();
  /** Tell T3 Code one thread's snooze: `{ ok }`, or `{ ok: false, error }` (it is sent again on the next sync). */
  function send(thread, source: 'Tasks' | 'Automation' = 'Tasks') {
    const key = `${thread.environmentId}\n${thread.threadId}`;
    const next = (chains.get(key) ?? Promise.resolve())
      .then(() => sendNow(thread, source))
      .catch((error) => ({ ok: false, error: error?.message || String(error) }));
    chains.set(key, next);
    next.finally(() => { if (chains.get(key) === next) chains.delete(key); });
    return next;
  }

  /** Send now, answering within `sendWaitMs`; a slow send finishes on its own. */
  function sendSoon(thread) {
    return within(send(thread), sendWaitMs);
  }

  /** One machine's snoozed threads, `{ until: Map<threadId, iso>, complete }`, or null when it could not be read. */
  async function snoozedOn(environmentId, deadline) {
    const until = new Map();
    let cursor = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      let result;
      try {
        result = await call(
          't3_thread_list',
          { environmentId, allProjects: true, includeSubagents: true, snoozed: true, limit: PAGE, ...(cursor ? { cursor } : {}) },
          { deadline: Math.min(Date.now() + PAGE_TIMEOUT_MS, deadline) },
        );
      } catch (error) {
        // No connection at all ends the whole sync, quietly (sync below).
        if (error?.code === 'T3_LOOKUP_UNAVAILABLE') throw error;
        logHourly(`list:${environmentId}`, `T3 Code snooze sync: ${environmentId}: ${error?.message || error}`);
        return null;
      }
      const body = result?.isError ? null : resultJson(result);
      if (!body || !Array.isArray(body.threads)) {
        logHourly(`list:${environmentId}`, `T3 Code snooze sync: ${environmentId}: ${errorText(result) || 'no thread list'}`);
        return null;
      }
      for (const thread of body.threads) {
        const wake = thread?.snoozed ? t3SnoozeOf(thread) : null;
        if (typeof thread?.threadId === 'string' && wake) until.set(thread.threadId, wake);
      }
      // Only an explicit end is the whole list; a cursor that is missing or goes nowhere is not.
      if (body.nextCursor === null) return { until, complete: true };
      if (typeof body.nextCursor !== 'number' || body.nextCursor <= cursor) return { until, complete: false };
      cursor = body.nextCursor;
    }
    return { until, complete: false };
  }

  const liveWake = (until) => (until && Date.parse(until) > now() ? until : null);

  async function syncOnce() {
    const deadline = Date.now() + SYNC_TIMEOUT_MS;
    // What Totem has not managed to tell T3 Code goes first, and is Totem's to decide.
    const pending = service.t3SnoozeTargets().targets.filter((t) => t.snoozePending);
    await Promise.all(pending.map((t) => send(t, 'Automation')));
    // Then read again: what was just sent is asked about too. Only threads on a task still
    // in play are asked about.
    const { at, targets } = service.t3SnoozeTargets();
    const asked = targets.filter((t) => t.live && !t.snoozePending);
    const machines = [...new Set(asked.map((t) => t.environmentId))];
    const lists = new Map(await Promise.all(machines.map(async (env) => [env, await snoozedOn(env, deadline)] as const)));
    const updates = [];
    for (const t of asked) {
      const list = lists.get(t.environmentId);
      if (!list) continue;
      const wake = list.until.get(t.threadId) ?? null;
      // A list cut short says nothing about a thread missing from it.
      if (!wake && !list.complete) continue;
      // Already so here: nothing to write (most syncs change nothing).
      if (liveWake(wake) === liveWake(t.snoozedUntil)) continue;
      updates.push({ environmentId: t.environmentId, threadId: t.threadId, snoozedUntil: wake });
    }
    return updates.length ? service.syncT3Snoozes(updates, at) : 0;
  }

  let running = null;
  let lastAt = -Infinity;
  /**
   * Bring T3 Code's snoozes into Totem (and send what is still to be sent), at most once per
   * `syncEveryMs` unless `force`; one at a time. Never throws: answers how many links changed.
   */
  function sync({ force = false } = {}) {
    if (typeof call !== 'function') return Promise.resolve(0);
    if (running) return running;
    if (!force && now() - lastAt < syncEveryMs) return Promise.resolve(0);
    lastAt = now();
    running = syncOnce()
      .catch((error) => {
        // No connection (or it needs signing in) is the normal state on many installs: quiet.
        if (error?.code !== 'T3_LOOKUP_UNAVAILABLE') logHourly('sync', `T3 Code snooze sync failed: ${error?.message || error}`);
        return 0;
      })
      .finally(() => { running = null; });
    return running;
  }

  return { send, sendSoon, sync };
}
