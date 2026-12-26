import { TodoDomainError } from './errors.ts';
import { PASTE_HINT, parseT3ThreadInput, resolveT3ThreadInput, t3SnoozeOf, t3ThreadIdOnly } from './t3-threads.ts';

// Finding a T3 Code thread from its id. T3 Code's thread menu copies the bare id
// (Copy → Thread ID), and an id names no machine: its ids belong to one environment.
// So Totem asks T3 Code itself, through the `t3code` connection in the MCP manifest
// (docs/t3code.md): the thread on that machine first, then on each machine it links.
// The same read gives the thread's title, which also fills in a link pasted without one.

/** The manifest server Totem asks (docs/t3code.md names it so). */
export const T3_SERVER = 't3code';
/** How long finding a thread from its id may take; the first call may start the connections. */
export const FIND_TIMEOUT_MS = 25_000;
/** How long a link without a title waits for one before it is linked without. */
export const TITLE_TIMEOUT_MS = 4_000;
/** The picker's search: its deadline, how many threads per machine, and in all. */
export const LIST_TIMEOUT_MS = 10_000;
const LIST_PER_MACHINE = 30;
const LIST_LIMIT = 40;

/** The T3 Code connection is not there (or not signed in) to ask. */
export function t3LookupUnavailable(reason = '') {
  return new TodoDomainError(
    'T3_LOOKUP_UNAVAILABLE',
    'Paste the thread\'s link instead (Copy → Thread). Looking up an ID needs the T3 Code connection, '
      + 'in Settings → Connections.',
    { status: 503, details: reason ? { reason: String(reason).slice(0, 300) } : {} },
  );
}

/** Machines by label, two with one label both named: "desk (2 machines)". */
function machineNames(labels) {
  const count = new Map();
  for (const label of labels) count.set(label, (count.get(label) || 0) + 1);
  return [...count].map(([label, n]) => (n > 1 ? `${label} (${n} machines)` : label));
}

const expiredLinks = (machines) => (machines.length > 1 || machines.some((m) => m.endsWith(' machines)')) ? 'their links to T3 Code have expired' : 'its link to T3 Code has expired');

/** `expired`: machines whose link to T3 Code has expired, so they could not be asked. */
function notFound(threadId, expired = []) {
  const unasked = expired.length ? `; ${expired.join(', ')} could not be asked (${expiredLinks(expired)})` : '';
  return new TodoDomainError(
    'T3_THREAD_NOT_FOUND',
    `No T3 Code thread ${threadId} on the machines T3 Code reached${unasked}. ${PASTE_HINT}`,
    { status: 404, details: { threadId } },
  );
}

/**
 * `machines`: the ones that did not answer; `answered`: whether any machine said it lacks the
 * thread; `expired`: machines whose link to T3 Code expired, which could not be asked at all.
 */
function unreachable(reason, machines = [], answered = false, expired = []) {
  const named = machines.filter(Boolean);
  const which = named.length ? ` (${named.join(', ')})` : '';
  const unasked = expired.length ? ` ${expired.join(', ')} could not be asked (${expiredLinks(expired)}).` : '';
  return new TodoDomainError(
    'T3_LOOKUP_FAILED',
    (answered && named.length
      ? `Not found on the machines T3 Code reached, and ${named.join(', ')} did not answer.`
      : `T3 Code did not answer${which}, so Totem could not find which machine the thread is on.`)
      + `${unasked} Try again, or paste its link (Copy → Thread).`,
    { status: 504, details: reason ? { reason: String(reason).slice(0, 300) } : {} },
  );
}

/**
 * The finder's `call` over an MCP gateway (mcp-gateway.ts) that serves the `t3code`
 * server: the bridge's own small one (bridge.ts) and an agent's gateway process, whose
 * tasks tools link threads too. `gateway()` answers it connected; `ns` is its separator.
 */
export function gatewayT3Call(gateway, ns, source?: 'Speaker' | 'Tasks' | 'Automation') {
  // `deadline` (epoch ms) covers connecting and the call: past it the call is never sent,
  // and the gateway aborts it at whatever is left.
  return async (tool, args, opts?: { deadline?: number; source?: 'Tasks' | 'Automation' }) => {
    let connected;
    try { connected = await gateway(); } catch (error) {
      throw error?.code === 'T3_LOOKUP_UNAVAILABLE' ? error : t3LookupUnavailable(error?.message);
    }
    const left = opts?.deadline ? opts.deadline - Date.now() : 0;
    if (opts?.deadline && left <= 0) throw new Error(`${tool} timed out before it was sent`);
    const name = `${T3_SERVER}${ns}${tool}`;
    if (!connected.toolIndex.has(name)) {
      const health = connected.health?.get(T3_SERVER);
      // Slow to connect is not missing: asking again soon may work, and Settings would not help.
      if (health?.timedOut) throw unreachable(health.error || 'connect timed out', ['the machine T3 Code runs on']);
      throw t3LookupUnavailable(health ? (health.error || (health.needsAuth ? 'needs sign-in' : 'no such tool')) : 'no t3code connection');
    }
    return connected.callTool(name, args, left > 0 ? { timeoutMs: left } : undefined, opts?.source ?? source);
  };
}

/**
 * The first of `reads` that found the thread, as soon as it does; null once all are in
 * without one. A read that throws (the connection went away mid-search) rejects it.
 */
function firstFound(reads) {
  if (!reads.length) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let left = reads.length;
    for (const read of reads) {
      read.then((r) => { if (r.found) resolve(r.found); else if (--left === 0) resolve(null); }, reject);
    }
  });
}

function within(promise, ms, onTimeout) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(onTimeout()), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/** A tool result's JSON (`structuredContent`, else its first text block), or null. */
export function resultJson(result) {
  if (result?.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
  const text = Array.isArray(result?.content) ? result.content.find((part) => part?.type === 'text')?.text : null;
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text); } catch { return null; }
}

// Errors the connection itself raises (gatewayT3Call): the whole lookup's answer, not one machine's.
const VERDICT = new Set(['T3_LOOKUP_UNAVAILABLE', 'T3_LOOKUP_FAILED']);

// T3 Code's answer for an id its machine does not have (`thread_not_found`, "is no longer available").
export const MISSING = /thread_not_found|no longer available/i;

export const errorText = (result) => (Array.isArray(result?.content) ? result.content.map((part) => part?.text ?? '').join(' ') : '');

/**
 * `call(tool, args)` runs one of T3 Code's tools (unnamespaced) and answers its MCP result;
 * it throws `t3LookupUnavailable` when there is no connection to ask.
 */
export function createT3ThreadFinder({
  call,
  findTimeoutMs = FIND_TIMEOUT_MS,
  titleTimeoutMs = TITLE_TIMEOUT_MS,
}: { call?: (tool: string, args: any, opts?: { deadline?: number }) => Promise<any>; findTimeoutMs?: number; titleTimeoutMs?: number } = {}) {
  /** `{ found: { environmentId, title } }`, `{ missing: true }`, or `{ error }` for one machine. */
  async function readOn(threadId, environmentId) {
    let result;
    try {
      // From the start: the first item is the thread's opening message. Read newest first,
      // a delegated thread's first item is its final result, and T3 Code marks a child's
      // result delivered when it is read, which would take it from the agent waiting on it.
      result = await call('t3_thread_read', {
        threadId,
        ...(environmentId ? { environmentId } : {}),
        afterPosition: -1,
        limit: 1,
        maxCharsPerItem: 1,
        runLimit: 1,
      });
    } catch (error) {
      if (VERDICT.has(error?.code)) throw error;
      const message = error?.message || String(error);
      return MISSING.test(message) ? { missing: true } : { error: message };
    }
    if (result?.isError) {
      return MISSING.test(errorText(result))
        ? { missing: true }
        : { error: errorText(result) || 'T3 Code refused the read' };
    }
    const thread = resultJson(result)?.thread;
    if (!thread || thread.threadId !== threadId) return { missing: true };
    let env = environmentId;
    if (!env && typeof thread.link === 'string') {
      try { env = parseT3ThreadInput(thread.link).environmentId; } catch { /* below */ }
    }
    return { found: { environmentId: env || null, title: typeof thread.title === 'string' ? thread.title : '' } };
  }

  /**
   * What a search has learned so far, which its verdict (and a timeout's) is worded from:
   * the machines asked and not yet answered (by what was asked: two may share a label),
   * those that failed, those whose link expired, and whether any said it lacks the thread.
   */
  const outcome = () => ({ waiting: new Map(), errors: [], silent: [], expired: [], answered: false });

  /** The 504 for what `seen` holds: every machine that failed or is still silent, named. */
  const failed = (seen, reason) =>
    unreachable(reason, machineNames([...seen.silent, ...seen.waiting.values()]), seen.answered, machineNames(seen.expired));

  async function search(threadId, seen) {
    // One machine's read, its outcome recorded as it settles.
    const asking = (key, label, read) => {
      seen.waiting.set(key, label);
      return read.then((r) => {
        seen.waiting.delete(key);
        if (r.error) { seen.errors.push(r.error); seen.silent.push(label); }
        if (r.missing) seen.answered = true;
        return r;
      }, (error) => { seen.waiting.delete(key); throw error; });
    };
    const here = await asking('here', 'the machine T3 Code runs on', readOn(threadId, null));
    let links = null;
    const environments = async () => {
      if (links) return links;
      const none = (error) => {
        seen.errors.push(error);
        seen.silent.push('the other machines');
        return (links = { own: null, others: [] });
      };
      let result;
      seen.waiting.set('links', 'the other machines');
      try { result = await call('t3_environment_links', {}); } catch (error) {
        if (VERDICT.has(error?.code)) throw error;
        return none(error?.message || String(error));
      } finally { seen.waiting.delete('links'); }
      if (result?.isError) return none(errorText(result) || 'T3 Code would not list its machines');
      const body = resultJson(result) ?? {};
      const all = (Array.isArray(body.links) ? body.links : [])
        .filter((link) => typeof link?.environmentId === 'string')
        .map((link) => ({ environmentId: link.environmentId, label: typeof link.label === 'string' ? link.label : '', expired: link.status === 'expired' }));
      // An expired link cannot be asked, and asking again will not help: named in "not found".
      for (const link of all) if (link.expired) seen.expired.push(link.label || 'a linked machine');
      links = {
        own: typeof body.environmentId === 'string' ? body.environmentId : null,
        others: all.filter((link) => !link.expired),
      };
      return links;
    };
    if (here.found) {
      if (here.found.environmentId) return here.found;
      const own = (await environments()).own;
      if (own) return { ...here.found, environmentId: own };
      throw unreachable('T3 Code did not say which machine it is');
    }
    const others = (await environments()).others;
    const reads = others.map((link) => asking(link.environmentId, link.label || 'a linked machine', readOn(threadId, link.environmentId)));
    // A sleeping machine must not hold up the one that has the thread.
    const hit = await firstFound(reads);
    if (hit) return hit;
    // firstFound answers null only once every read has settled, so `seen` is complete.
    // "Not found" only when every machine answered; one that could not be asked might have it.
    if (seen.errors.length) throw failed(seen, seen.errors[0]);
    throw notFound(threadId, machineNames(seen.expired));
  }

  /** `{ environmentId, threadId, title }` for a thread named by its id alone. */
  async function find(threadId) {
    if (typeof call !== 'function') throw t3LookupUnavailable();
    const seen = outcome();
    const found = await within(search(threadId, seen), findTimeoutMs, () => failed(seen, 'timed out'));
    return { environmentId: found.environmentId, threadId, title: found.title };
  }

  /** The thread's title in T3 Code now, or '' when it cannot be read quickly. */
  async function titleOf({ environmentId, threadId }) {
    if (typeof call !== 'function') return '';
    try {
      const read = await within(readOn(threadId, environmentId), titleTimeoutMs, () => new Error('timed out'));
      return read.found?.title ?? '';
    } catch { return ''; }
  }

  /**
   * What the owner or an agent named, made whole for `service.linkT3Thread`: a bare id is
   * found on its machine (refused when it cannot be), and a thread with no title takes its
   * title from T3 Code when that answers quickly. Anything else passes through unchanged,
   * so the service's own checks still decide.
   */
  async function complete(input) {
    const idOnly = t3ThreadIdOnly(input);
    if (idOnly) {
      const found = await find(idOnly.threadId);
      return { environmentId: found.environmentId, threadId: found.threadId, title: idOnly.title || found.title };
    }
    const named = resolveT3ThreadInput(input);
    if (named.title) return named;
    const title = await titleOf(named);
    return title ? { ...named, title } : named;
  }

  /**
   * Threads to link, for the picker: titles containing `query` (every thread when it is
   * empty) on this machine and each linked one, newest first, at most `limit`. A machine that
   * cannot be asked is named in `unreachable` rather than failing the rest; delegated
   * sub-agent threads are left out. `{ threads, unreachable, capped, cutoff }`: `capped`
   * when a machine's list or the merged one hit its cap, and `cutoff` the newest time
   * before which a thread may have been cut (null when nothing was).
   */
  async function listThreads(query = '', { activeOnly = false, timeoutMs = LIST_TIMEOUT_MS } = {}) {
    if (typeof call !== 'function') throw t3LookupUnavailable();
    const deadline = Date.now() + timeoutMs;
    const askBeforeDeadline = (tool, args) => within(call(tool, args, { deadline }), Math.max(0, deadline - Date.now()), () => new Error('timed out'));
    const titleContains = typeof query === 'string' ? query.trim().slice(0, 200) : '';
    const unreachable = [];
    // Each cut leaves out threads older than the oldest one it kept.
    const cuts = [];
    const oldestOf = (list) => list.reduce((min, t) => {
      const at = typeof t?.updatedAt === 'string' ? t.updatedAt : '';
      return at && (!min || at < min) ? at : min;
    }, '');
    let truncated = false;
    const listOn = async (environmentId, label) => {
      let result;
      try {
        result = await askBeforeDeadline('t3_thread_list', {
          ...(environmentId ? { environmentId } : {}),
          allProjects: true,
          // Asked for, not filtered here: they would fill the page and crowd out the rest.
          includeSubagents: false,
          limit: LIST_PER_MACHINE,
          ...(activeOnly ? { statuses: ['running', 'waiting'], settled: false } : {}),
          ...(titleContains ? { titleContains } : {}),
        });
      } catch (error) {
        if (!activeOnly && VERDICT.has(error?.code)) throw error;
        unreachable.push(label);
        return [];
      }
      const body = result?.isError ? null : resultJson(result);
      if (!body || !Array.isArray(body.threads)) { unreachable.push(label); return []; }
      if (body.threads.length >= LIST_PER_MACHINE) cuts.push(oldestOf(body.threads));
      if (body.nextCursor != null || body.total > body.threads.length) truncated = true;
      return body.threads.flatMap((thread) => {
        if (typeof thread?.threadId !== 'string' || (thread.parentThreadId && thread.relationshipToParent !== 'fork')) return [];
        let env = environmentId;
        if (!env && typeof thread.link === 'string') {
          try { env = parseT3ThreadInput(thread.link).environmentId; } catch { /* below */ }
        }
        // Voice can still count a local thread when T3 omits its link.
        if (!env && !activeOnly) return [];
        return [{
          environmentId: env,
          threadId: thread.threadId,
          title: typeof thread.title === 'string' ? thread.title : '',
          machine: label,
          status: typeof thread.status === 'string' ? thread.status : null,
          settled: thread.settled === true,
          ...(activeOnly && thread.openPullRequestCount > 0 ? { openPullRequestCount: Number(thread.openPullRequestCount) } : {}),
          snoozedUntil: thread.snoozed ? t3SnoozeOf(thread) : null,
          updatedAt: typeof thread.updatedAt === 'string' ? thread.updatedAt : null,
        }];
      });
    };
    const linksRead = (async () => {
      try {
        const result = await askBeforeDeadline('t3_environment_links', {});
        const body = result?.isError ? null : resultJson(result);
        if (!Array.isArray(body?.links)) throw new Error(errorText(result) || 'no machine list');
        if (activeOnly && body.links.some((link) => link?.status === 'expired')) unreachable.push('expired links');
        return body.links
          .filter((link) => typeof link?.environmentId === 'string' && link.status !== 'expired')
          .map((link) => ({ environmentId: link.environmentId, label: typeof link.label === 'string' && link.label ? link.label : 'a linked machine' }));
      } catch (error) {
        if (!activeOnly && VERDICT.has(error?.code)) throw error;
        unreachable.push('the other machines');
        return [];
      }
    })();
    // Each machine is asked as soon as it is known, so a slow one never shortens another's time.
    const there = linksRead.then((others) => Promise.all(others.map((link) => listOn(link.environmentId, link.label))));
    const [here, elsewhere, others] = await Promise.all([listOn(null, 'This machine'), there, linksRead]);
    // This machine's list may hold a linked machine's threads too: those keep that machine's name.
    const named = new Map(others.map((link) => [link.environmentId, link.label]));
    const seen = new Set();
    const remote = elsewhere.flat();
    const merged = [...remote, ...here.map((thread) => ({ ...thread, machine: named.get(thread.environmentId) ?? thread.machine }))]
      .filter((thread) => {
        // Without a link, an id alone can't distinguish two machines' own threads.
        if (!thread.environmentId && remote.some((r) => r.threadId === thread.threadId && r.title === thread.title)) return false;
        const key = `${thread.environmentId}/${thread.threadId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    const threads = activeOnly ? merged : merged.slice(0, LIST_LIMIT);
    if (merged.length > threads.length) cuts.push(oldestOf(threads));
    // A cut with no readable time could have dropped anything: the latest possible.
    const cutoff = cuts.length ? (cuts.some((c) => !c) ? new Date(8.64e15).toISOString() : cuts.sort().at(-1)) : null;
    return { threads, unreachable, capped: cuts.length > 0, cutoff, ...(activeOnly && truncated ? { truncated: true } : {}) };
  }

  return { find, titleOf, complete, listThreads };
}
