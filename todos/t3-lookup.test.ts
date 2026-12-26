import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

import { createTodoCommands } from './commands.ts';
import { closeTodoDatabase, openTodoDatabase } from './db.ts';
import { createTodoMcpTools } from './mcp.ts';
import { createTodoService } from './service.ts';
import { createT3ThreadFinder, gatewayT3Call, t3LookupUnavailable } from './t3-lookup.ts';
import { bareT3ThreadId, t3ThreadIdOnly } from './t3-threads.ts';

const NOW = '2026-12-01T12:00:00.000Z';
const HERE = '11111111-2222-4333-8444-555555555555';
const LAPTOP = '22222222-3333-4444-8555-666666666666';
const DESK = '33333333-4444-4555-8666-777777777777';
const LOCAL_THREAD = '7e388195-af5d-49a2-a61a-8736db48f4f9';
const LAPTOP_THREAD = '3cbb3939-489e-4a6f-af02-5938a5ced5c2';
const AGENT_THREAD = 'mcp:launch:9ded4e68f86fcad0';
const cleanups = [];

afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

const text = (body) => ({ content: [{ type: 'text', text: JSON.stringify(body) }] });
const notFound = (id) => ({
  isError: true,
  content: [{ type: 'text', text: JSON.stringify({ _tag: 'OrchestratorMcpFailure', code: 'thread_not_found', message: `Thread ${id} is no longer available.` }) }],
});

/**
 * T3 Code's MCP as the mini's connection answers it (shapes copied from a live
 * t3_thread_read and t3_environment_links): threads by machine, the first one local.
 */
function fakeT3(threads, { links = [LAPTOP, DESK], fail = {}, hang = [], expired = [] }: Record<string, any> = {}) {
  const calls = [];
  async function call(tool, args) {
    calls.push({ tool, args });
    if (tool === 't3_environment_links') {
      return text({ environmentId: HERE, links: links.map((environmentId) => ({ environmentId, label: environmentId.slice(0, 4), status: expired.includes(environmentId) ? 'expired' : 'reachable' })) });
    }
    assert.equal(tool, 't3_thread_read');
    const env = args.environmentId ?? HERE;
    if (hang.includes(env)) return new Promise(() => {});
    if (fail[env]) throw new Error(fail[env]);
    const title = threads[env]?.[args.threadId];
    if (title == null) return notFound(args.threadId);
    return text({ thread: { threadId: args.threadId, title, link: `[${title}](t3-thread://v2/${env}/${args.threadId})` }, items: [] });
  }
  return { call, calls };
}

function store(finder) {
  const directory = mkdtempSync(join(tmpdir(), 'totem-t3-lookup-'));
  const db = openTodoDatabase({ file: join(directory, 'todos.db'), now: () => NOW });
  let sequence = 0;
  const service = createTodoService({ db, now: () => NOW, makeId: () => `id-${++sequence}`, actionLog: { record() {} } });
  const commands = createTodoCommands({ service, maintenance: { async purgeDeleted() { return { purged: 0 }; } }, t3Finder: finder });
  cleanups.push(() => { closeTodoDatabase(db); rmSync(directory, { recursive: true, force: true }); });
  return { service, commands };
}

test('a bare id is what Copy → Thread ID gives; a link or a path is not one', () => {
  assert.equal(bareT3ThreadId(`  ${LOCAL_THREAD}\n`), LOCAL_THREAD);
  assert.equal(bareT3ThreadId(AGENT_THREAD), AGENT_THREAD);
  for (const value of [`https://app.t3.codes/threads/${HERE}/${LOCAL_THREAD}`, `t3code://threads/${HERE}/${LOCAL_THREAD}`, 'a/b', '..', 'two words', '', 7]) {
    assert.equal(bareT3ThreadId(value), null, String(value));
  }
  assert.deepEqual(t3ThreadIdOnly({ link: LOCAL_THREAD }), { threadId: LOCAL_THREAD, title: '' });
  assert.deepEqual(t3ThreadIdOnly({ threadId: LOCAL_THREAD, title: ' Mine ' }), { threadId: LOCAL_THREAD, title: 'Mine' });
  assert.equal(t3ThreadIdOnly({ threadId: LOCAL_THREAD, environmentId: HERE }), null, 'names its machine already');
  assert.equal(t3ThreadIdOnly({ link: LOCAL_THREAD, threadId: LOCAL_THREAD }), null, 'both is refused later');
  assert.equal(t3ThreadIdOnly({ link: LOCAL_THREAD, title: 7 }), null);
});

test('a bare id is found on the machine T3 Code runs on, then on each machine it links', async () => {
  const t3 = fakeT3({ [HERE]: { [LOCAL_THREAD]: 'Premium onboarding' }, [DESK]: { [LAPTOP_THREAD]: 'tasks orch' } });
  const finder = createT3ThreadFinder({ call: t3.call });

  assert.deepEqual(await finder.find(LOCAL_THREAD), { environmentId: HERE, threadId: LOCAL_THREAD, title: 'Premium onboarding' });
  assert.deepEqual(t3.calls.map((c) => c.tool), ['t3_thread_read'], 'a local hit needs no other machine');
  assert.equal(t3.calls[0].args.limit, 1, 'reads as little of the thread as it can');
  assert.equal(t3.calls[0].args.afterPosition, -1, 'from its start: newest first is a child\'s result, which a read marks delivered');

  t3.calls.length = 0;
  assert.deepEqual(await finder.find(LAPTOP_THREAD), { environmentId: DESK, threadId: LAPTOP_THREAD, title: 'tasks orch' });
  assert.deepEqual(t3.calls.filter((c) => c.tool === 't3_thread_read').map((c) => c.args.environmentId ?? null), [null, LAPTOP, DESK]);

  await assert.rejects(finder.find('0e2b6f1c-1111-4222-8333-944455556666'), { code: 'T3_THREAD_NOT_FOUND', status: 404 });

  // The same answer as a JSON-RPC error rather than an error result.
  const thrown = createT3ThreadFinder({ call: async (tool) => {
    if (tool === 't3_environment_links') return text({ environmentId: HERE, links: [] });
    throw new Error('thread_not_found: Thread x is no longer available.');
  } });
  await assert.rejects(thrown.find(LOCAL_THREAD), { code: 'T3_THREAD_NOT_FOUND' });
});

test('no connection, or no machine answering, is said as such rather than "not found"', async () => {
  await assert.rejects(createT3ThreadFinder().find(LOCAL_THREAD), { code: 'T3_LOOKUP_UNAVAILABLE', status: 503 });
  const off = createT3ThreadFinder({ call: async () => { throw t3LookupUnavailable('needs sign-in'); } });
  await assert.rejects(off.find(LOCAL_THREAD), { code: 'T3_LOOKUP_UNAVAILABLE' });

  const down = fakeT3({}, { links: [LAPTOP], fail: { [HERE]: 'socket hang up', [LAPTOP]: 'relay 502' } });
  await assert.rejects(createT3ThreadFinder({ call: down.call }).find(LOCAL_THREAD), (error: any) => {
    assert.equal(error.code, 'T3_LOOKUP_FAILED');
    assert.equal(error.status, 504);
    assert.match(error.message, /^T3 Code did not answer \(the machine T3 Code runs on, 2222\)/, 'nothing answered: not "not found on the machines it reached"');
    return true;
  });

  // Missing here, and a machine that could not be asked: it may be there, so not "not found".
  const asleep = fakeT3({}, { links: [LAPTOP, DESK], fail: { [LAPTOP]: 'relay 502' } });
  await assert.rejects(createT3ThreadFinder({ call: asleep.call }).find(LOCAL_THREAD), (error: any) => {
    assert.equal(error.code, 'T3_LOOKUP_FAILED');
    assert.match(error.message, /2222 did not answer/);
    return true;
  });

  const stuck = createT3ThreadFinder({ call: () => new Promise(() => {}), findTimeoutMs: 20 });
  await assert.rejects(stuck.find(LOCAL_THREAD), { code: 'T3_LOOKUP_FAILED' });
});

test('a machine whose link expired is named in "not found", as one that could not be asked', async () => {
  const t3 = fakeT3({}, { expired: [DESK] });
  await assert.rejects(createT3ThreadFinder({ call: t3.call }).find(LOCAL_THREAD), (error: any) => {
    assert.equal(error.code, 'T3_THREAD_NOT_FOUND');
    assert.match(error.message, /3333 could not be asked \(its link to T3 Code has expired\)/);
    assert.doesNotMatch(error.message, /Try again/);
    return true;
  });
  assert.ok(!t3.calls.some((c) => c.args.environmentId === DESK), 'an expired link is not asked');
});

test('the connection going away mid-search is "unavailable" at once, not a timeout', async () => {
  const call = async (tool, args) => {
    if (tool === 't3_environment_links') return text({ environmentId: HERE, links: [{ environmentId: LAPTOP, label: 'laptop', status: 'reachable' }] });
    if (args.environmentId) throw t3LookupUnavailable('needs sign-in');
    return notFound(args.threadId);
  };
  const started = Date.now();
  await assert.rejects(createT3ThreadFinder({ call, findTimeoutMs: 5000 }).find(LOCAL_THREAD), { code: 'T3_LOOKUP_UNAVAILABLE' });
  assert.ok(Date.now() - started < 4000);
});

test('a machine list T3 Code refuses, or a machine that never answers, is named rather than "not found"', async () => {
  const refused = async (tool, args) => (tool === 't3_environment_links'
    ? { isError: true, content: [{ type: 'text', text: 'relay unavailable' }] }
    : notFound(args.threadId));
  await assert.rejects(createT3ThreadFinder({ call: refused }).find(LOCAL_THREAD), (error: any) => {
    assert.equal(error.code, 'T3_LOOKUP_FAILED');
    assert.match(error.message, /the other machines/);
    return true;
  });
  const silentList = async (tool, args) => (tool === 't3_environment_links' ? new Promise(() => {}) : notFound(args.threadId));
  await assert.rejects(createT3ThreadFinder({ call: silentList, findTimeoutMs: 50 }).find(LOCAL_THREAD), /Not found on the machines T3 Code reached, and the other machines did not answer/);
  // At the deadline, a machine that already failed is named beside the one still silent,
  // and a definite miss elsewhere keeps the "not found where it reached" wording.
  const mixed = fakeT3({}, { links: [LAPTOP, DESK], hang: [LAPTOP], fail: { [DESK]: 'relay 502' } });
  await assert.rejects(createT3ThreadFinder({ call: mixed.call, findTimeoutMs: 100 }).find(LOCAL_THREAD), (error: any) => {
    assert.match(error.message, /^Not found on the machines T3 Code reached, and 3333, 2222 did not answer/);
    return true;
  });
  const hung = fakeT3({}, { links: [LAPTOP], hang: [LAPTOP] });
  await assert.rejects(createT3ThreadFinder({ call: hung.call, findTimeoutMs: 50 }).find(LOCAL_THREAD), (error: any) => {
    assert.equal(error.code, 'T3_LOOKUP_FAILED');
    assert.match(error.message, /and 2222 did not answer/);
    return true;
  });
});

test('expired links are counted and named like failed machines', async () => {
  const t3 = fakeT3({}, { links: [LAPTOP, DESK], expired: [LAPTOP, DESK] });
  const twins = async (tool, args) => (tool === 't3_environment_links'
    ? text({ environmentId: HERE, links: [LAPTOP, DESK].map((environmentId) => ({ environmentId, label: 'desk', status: 'expired' })) })
    : t3.call(tool, args));
  await assert.rejects(createT3ThreadFinder({ call: twins }).find(LOCAL_THREAD), /desk \(2 machines\) could not be asked \(their links to T3 Code have expired\)/);
});

test('two machines with one label are both named', async () => {
  const twins = async (tool, args) => {
    if (tool === 't3_environment_links') return text({ environmentId: HERE, links: [LAPTOP, DESK].map((environmentId) => ({ environmentId, label: 'desk', status: 'reachable' })) });
    if (args.environmentId) throw new Error('relay 502');
    return notFound(args.threadId);
  };
  await assert.rejects(createT3ThreadFinder({ call: twins }).find(LOCAL_THREAD), /and desk \(2 machines\) did not answer/);
  // A 504 names an expired link too, as one that could not be asked.
  const t3 = fakeT3({}, { links: [LAPTOP, DESK], fail: { [LAPTOP]: 'relay 502' }, expired: [DESK] });
  await assert.rejects(createT3ThreadFinder({ call: t3.call }).find(LOCAL_THREAD), /and 2222 did not answer\. 3333 could not be asked \(its link to T3 Code has expired\)\. Try again/);
});

test('a sleeping machine does not hold up the one that has the thread', async () => {
  const t3 = fakeT3({ [DESK]: { [LAPTOP_THREAD]: 'tasks orch' } }, { hang: [LAPTOP] });
  const finder = createT3ThreadFinder({ call: t3.call, findTimeoutMs: 1000 });
  assert.deepEqual(await finder.find(LAPTOP_THREAD), { environmentId: DESK, threadId: LAPTOP_THREAD, title: 'tasks orch' });
});

test('through a gateway: its t3code tools, or "unavailable" with its reason when T3 Code is not connected', async () => {
  const t3 = fakeT3({ [HERE]: { [LOCAL_THREAD]: 'Premium onboarding' } });
  const gateway = (connected) => ({
    toolIndex: new Map(connected ? [['t3code__t3_thread_read', {}], ['t3code__t3_environment_links', {}]] : []),
    health: new Map([['t3code', connected ? { ok: true } : { ok: false, needsAuth: true }]]),
    callTool: (name, args) => t3.call(name.replace('t3code__', ''), args),
  });
  const live = createT3ThreadFinder({ call: gatewayT3Call(async () => gateway(true), '__') });
  assert.equal((await live.find(LOCAL_THREAD)).environmentId, HERE);
  const slow = createT3ThreadFinder({ call: gatewayT3Call(async () => ({ ...gateway(false), health: new Map([['t3code', { ok: false, timedOut: true, error: 'no tool list after 10 s' }]]) }), '__') });
  await assert.rejects(slow.find(LOCAL_THREAD), (error: any) => {
    assert.equal(error.code, 'T3_LOOKUP_FAILED');
    assert.match(error.message, /^T3 Code did not answer \(the machine T3 Code runs on\).*Try again/);
    assert.equal(error.details.reason, 'no tool list after 10 s');
    return true;
  });
  const signedOut = createT3ThreadFinder({ call: gatewayT3Call(async () => gateway(false), '__') });
  await assert.rejects(signedOut.find(LOCAL_THREAD), (error: any) => error.code === 'T3_LOOKUP_UNAVAILABLE' && error.details.reason === 'needs sign-in');
  const off = createT3ThreadFinder({ call: gatewayT3Call(async () => { throw new Error('app connections are off'); }, '__') });
  await assert.rejects(off.find(LOCAL_THREAD), { code: 'T3_LOOKUP_UNAVAILABLE' });
});

test('linking by id stores the machine and title T3 Code gave; a link without a title takes T3 Code\'s', async () => {
  const t3 = fakeT3({ [HERE]: { [LOCAL_THREAD]: 'Premium onboarding' }, [LAPTOP]: { [LAPTOP_THREAD]: 'tasks orch' } });
  const { service, commands } = store(createT3ThreadFinder({ call: t3.call }));
  const task = service.create({ title: 'Ship it', area: 'Personal' });

  let todo = await commands.linkT3Thread(task.id, { link: `${LAPTOP_THREAD}\n` });
  assert.deepEqual(todo.t3Threads.map(({ environmentId, threadId, title }) => ({ environmentId, threadId, title })), [
    { environmentId: LAPTOP, threadId: LAPTOP_THREAD, title: 'tasks orch' },
  ]);
  assert.equal(todo.t3Threads[0].webUrl, `https://app.t3.codes/threads/${LAPTOP}/${LAPTOP_THREAD}`);

  // Copy → Thread gives a bare link: the title comes from T3 Code.
  todo = await commands.linkT3Thread(task.id, { link: `https://app.t3.codes/threads/${HERE}/${LOCAL_THREAD}` });
  assert.equal(todo.t3Threads[1].title, 'Premium onboarding');

  // A title given wins, and nothing is asked.
  t3.calls.length = 0;
  todo = await commands.linkT3Thread(task.id, { link: `[Mine](https://app.t3.codes/threads/${HERE}/${LOCAL_THREAD})` });
  assert.equal(todo.t3Threads[1].title, 'Mine');
  assert.equal(t3.calls.length, 0);

  // An id T3 Code does not know writes nothing.
  await assert.rejects(commands.linkT3Thread(task.id, { link: 'f00dbabe-0000-4000-8000-000000000000' }), { code: 'T3_THREAD_NOT_FOUND' });
  assert.equal(service.get(task.id).t3Threads.length, 2);
});

test('a slow or absent T3 Code still links a full link, without a title', async () => {
  const slow = createT3ThreadFinder({ call: () => new Promise(() => {}), titleTimeoutMs: 20 });
  const { service, commands } = store(slow);
  const task = service.create({ title: 'Ship it', area: 'Personal' });
  const todo = await commands.linkT3Thread(task.id, { link: `t3code://threads/${HERE}/${LOCAL_THREAD}` });
  assert.deepEqual(todo.t3Threads.map((t) => t.title), ['']);
});

test('agents link by threadId alone and unlink by it', async () => {
  const t3 = fakeT3({ [LAPTOP]: { [AGENT_THREAD]: 'Delegated' } });
  const { service, commands } = store(createT3ThreadFinder({ call: t3.call }));
  const tools = createTodoMcpTools({ service, commands });
  const task = service.create({ title: 'Ship it', area: 'Personal' });
  const linked = await tools.totem_tasks_link_t3_thread({ id: task.id, threadId: AGENT_THREAD });
  assert.deepEqual(linked.t3Threads.map(({ environmentId, title }) => ({ environmentId, title })), [{ environmentId: LAPTOP, title: 'Delegated' }]);
  const unlinked = await tools.totem_tasks_link_t3_thread({ id: task.id, threadId: AGENT_THREAD, unlink: true });
  assert.deepEqual(unlinked.t3Threads, []);
});

test('unlinking by a thread id the task links on two machines asks which', async () => {
  const { service, commands } = store(createT3ThreadFinder({ call: fakeT3({}).call }));
  const task = service.create({ title: 'Ship it', area: 'Personal' });
  await commands.linkT3Thread(task.id, { environmentId: HERE, threadId: LOCAL_THREAD });
  await commands.linkT3Thread(task.id, { environmentId: LAPTOP, threadId: LOCAL_THREAD });
  assert.throws(() => service.unlinkT3Thread(task.id, { threadId: LOCAL_THREAD }), { code: 'T3_THREAD_AMBIGUOUS', status: 409 });
  const left = service.unlinkT3Thread(task.id, { threadId: LOCAL_THREAD, environmentId: LAPTOP });
  assert.deepEqual(left.t3Threads.map((t) => t.environmentId), [HERE]);
});

test('the link picker lists threads from every machine, newest first, without sub-agents', async () => {
  const calls = [];
  const thread = (env, threadId, title, updatedAt, extra = {}) => ({ threadId, title, updatedAt, status: 'idle', settled: false, snoozed: false, link: `[${title}](t3-thread://v2/${env}/${threadId})`, ...extra });
  const finder = createT3ThreadFinder({
    async call(tool, args, opts) {
      calls.push({ tool, args, opts });
      if (tool === 't3_environment_links') {
        return text({ environmentId: HERE, links: [
          { environmentId: LAPTOP, label: 'laptop', status: 'reachable' },
          { environmentId: DESK, label: 'desk', status: 'reachable' },
          { environmentId: 'gone', label: 'old', status: 'expired' },
        ] });
      }
      assert.equal(tool, 't3_thread_list');
      if (args.environmentId === DESK) throw new Error('connect ECONNREFUSED');
      if (!args.environmentId) {
        return text({ threads: [
          thread(HERE, LOCAL_THREAD, 'Fix the deploy', '2026-12-01T10:00:00.000Z'),
          thread(HERE, 'child-1', 'Sub-agent', '2026-12-01T11:30:00.000Z', { parentThreadId: LOCAL_THREAD, relationshipToParent: 'subagent' }),
          // A fork is the owner's own thread, so it stays.
          thread(HERE, 'fork-1', 'Fork of the deploy work', '2026-12-01T09:00:00.000Z', { parentThreadId: LOCAL_THREAD, relationshipToParent: 'fork' }),
        ], nextCursor: null });
      }
      return text({ threads: [thread(LAPTOP, LAPTOP_THREAD, 'Laptop work', '2026-12-01T11:00:00.000Z', { snoozed: true, snoozedUntil: '2026-12-02T09:00:00.000Z' })], nextCursor: null });
    },
  });
  const { threads, unreachable } = await finder.listThreads('  work ');
  assert.deepEqual(threads.map((t) => [t.threadId, t.environmentId, t.machine]), [
    [LAPTOP_THREAD, LAPTOP, 'laptop'],
    [LOCAL_THREAD, HERE, 'This machine'],
    ['fork-1', HERE, 'This machine'],
  ]);
  assert.equal(threads[0].snoozedUntil, '2026-12-02T09:00:00.000Z');
  assert.deepEqual(unreachable, ['desk']);
  assert.equal((await finder.listThreads('  work ')).capped, false, 'short lists are whole');
  const lists = calls.filter((c) => c.tool === 't3_thread_list');
  assert.ok(lists.every((c) => c.args.titleContains === 'work' && c.args.allProjects === true && c.args.includeSubagents === false && c.opts.deadline > Date.now()));
  assert.ok(!lists.some((c) => c.args.environmentId === 'gone'), 'an expired link is not asked');
});

test('the link picker says when a cap cut its list, and from when', async () => {
  const thread = (env, i, day) => ({ threadId: `t-${env.slice(0, 4)}-${i}`, title: `T${i}`, updatedAt: `2026-12-${day}T12:00:00.000Z`, link: `[T${i}](t3-thread://v2/${env}/t-${env.slice(0, 4)}-${i})` });
  const finder = (perMachine) => createT3ThreadFinder({
    async call(tool, args) {
      if (tool === 't3_environment_links') return text({ environmentId: HERE, links: [{ environmentId: LAPTOP, label: 'laptop', status: 'reachable' }] });
      return text({ threads: perMachine[args.environmentId || HERE] || [] });
    },
  });
  // One machine at its 30, the merged list still under 40: cut at that machine's oldest.
  const thirty = Array.from({ length: 30 }, (_, i) => thread(HERE, i, String(10 - Math.floor(i / 10)).padStart(2, '0')));
  const one = await finder({ [HERE]: thirty, [LAPTOP]: [thread(LAPTOP, 0, '01')] }).listThreads('');
  assert.equal(one.threads.length, 31);
  assert.equal(one.capped, true);
  assert.equal(one.cutoff, '2026-12-08T12:00:00.000Z');
  // Two short lists merged past 40: cut at the 40th.
  const many = (env, n, day) => Array.from({ length: n }, (_, i) => thread(env, i, day));
  const merged = await finder({ [HERE]: many(HERE, 25, '09'), [LAPTOP]: many(LAPTOP, 25, '05') }).listThreads('');
  assert.equal(merged.threads.length, 40);
  assert.deepEqual([merged.capped, merged.cutoff], [true, '2026-12-05T12:00:00.000Z']);
  const whole = await finder({ [HERE]: many(HERE, 10, '09') }).listThreads('');
  assert.deepEqual([whole.capped, whole.cutoff], [false, null]);
});

test('the link picker needs the T3 Code connection', async () => {
  await assert.rejects(createT3ThreadFinder({}).listThreads(''), { code: 'T3_LOOKUP_UNAVAILABLE' });
  const finder = createT3ThreadFinder({ call: async () => { throw t3LookupUnavailable(); } });
  await assert.rejects(finder.listThreads(''), { code: 'T3_LOOKUP_UNAVAILABLE' });
});
