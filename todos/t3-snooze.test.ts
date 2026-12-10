import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

import { createTodoCommands } from './commands.ts';
import { closeTodoDatabase, openTodoDatabase } from './db.ts';
import { createTodoHttpHandler } from './http.ts';
import { createTodoService } from './service.ts';
import { createT3SnoozeSync } from './t3-snooze.ts';

const ENV = '0f3c9a52-7d1e-4b6a-9c2d-5e8f1a2b3c4d';
const OTHER_ENV = '9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b';
const THREAD = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const LATER = '2026-11-30T15:00:00.000Z';
const cleanups = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A T3 Code that answers t3_thread_organize and t3_thread_list from `snoozed` (threadId → ISO per machine). */
function fakeT3({ down = false } = {}) {
  const t3 = { down, snoozed: new Map<string, Map<string, string>>(), calls: [] as any[] };
  const on = (env) => { if (!t3.snoozed.has(env)) t3.snoozed.set(env, new Map()); return t3.snoozed.get(env)!; };
  const json = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
  const call = async (tool, args, opts?) => {
    t3.calls.push({ tool, args, opts });
    if (t3.down) throw new Error('connect ECONNREFUSED');
    if (tool === 't3_thread_organize') {
      if (args.action === 'snooze') on(args.environmentId).set(args.threadId, args.snoozedUntil);
      else on(args.environmentId).delete(args.threadId);
      return json({ sequence: 1 });
    }
    if (tool === 't3_thread_list') {
      const threads = [...on(args.environmentId)].map(([threadId, snoozedUntil]) => ({ threadId, snoozed: true, snoozedUntil }));
      return json({ threads, nextCursor: null, total: threads.length });
    }
    throw new Error(`unexpected tool ${tool}`);
  };
  return { t3, call, on };
}

function store({ t3 = fakeT3() } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'totem-t3-snooze-'));
  let clock = Date.parse('2026-11-30T12:00:00.000Z');
  const now = () => new Date(clock).toISOString();
  const db = openTodoDatabase({ file: join(directory, 'todos.db'), now });
  let sequence = 0;
  const audit = [];
  const service = createTodoService({ db, now, makeId: () => `id-${++sequence}`, actionLog: { record: (entry) => audit.push(entry) } });
  const sync = createT3SnoozeSync({ service, call: t3.call, now: () => clock });
  const commands = createTodoCommands({ service, maintenance: { async purgeDeleted() { return { purged: 0 }; } }, t3Snooze: sync });
  cleanups.push(() => { closeTodoDatabase(db); rmSync(directory, { recursive: true, force: true }); });
  return { db, service, commands, audit, sync, ...t3, clock: () => clock, tick: (ms) => { clock += ms; } };
}

function linked(fixture, title = 'Fix the deploy') {
  const task = fixture.service.create({ title: 'Ship it' });
  const todo = fixture.service.linkT3Thread(task.id, { environmentId: ENV, threadId: THREAD, title });
  return { task, link: todo.t3Threads[0] };
}

test('snoozing a linked thread holds it here and tells T3 Code; waking it does both too', async () => {
  const f = store();
  const { task, link } = linked(f);
  assert.equal(link.snoozedUntil, null);

  const snoozed = await f.commands.snoozeT3Thread(task.id, link.id, LATER, { actor: 'http' });
  assert.equal(snoozed.todo.t3Threads[0].snoozedUntil, LATER);
  assert.deepEqual(snoozed.t3, { ok: true });
  const sent = f.t3.calls.at(-1);
  assert.deepEqual({ tool: sent.tool, args: sent.args }, { tool: 't3_thread_organize', args: { action: 'snooze', threadId: THREAD, environmentId: ENV, snoozedUntil: LATER } });
  assert.ok(sent.opts.deadline > Date.now(), 'every call to T3 Code has a deadline');
  assert.equal(f.audit.at(-1).action, 'todo.t3-thread.snooze');

  const woken = await f.commands.snoozeT3Thread(task.id, link.id, null, { actor: 'http' });
  assert.equal(woken.todo.t3Threads[0].snoozedUntil, null);
  assert.deepEqual(f.t3.calls.at(-1).args, { action: 'unsnooze', threadId: THREAD, environmentId: ENV });
  assert.equal(f.audit.at(-1).action, 'todo.t3-thread.unsnooze');
});

test('a snooze is the thread\'s: every task linking it shows it, and a new link takes it', async () => {
  const f = store();
  const { task, link } = linked(f);
  const other = f.service.create({ title: 'Other' });
  f.service.linkT3Thread(other.id, { environmentId: ENV, threadId: THREAD });
  await f.commands.snoozeT3Thread(task.id, link.id, LATER);
  assert.equal(f.service.get(other.id).t3Threads[0].snoozedUntil, LATER);
  const third = f.service.create({ title: 'Third' });
  assert.equal(f.service.linkT3Thread(third.id, { environmentId: ENV, threadId: THREAD }).t3Threads[0].snoozedUntil, LATER);
  // Linking again (a new title) keeps it.
  assert.equal(f.service.linkT3Thread(task.id, { environmentId: ENV, threadId: THREAD, title: 'Renamed' }).t3Threads[0].snoozedUntil, LATER);
});

test('a bad wake time is refused before anything is written', async () => {
  const f = store();
  const { task, link } = linked(f);
  for (const until of ['tomorrow', '2026-11-30T11:00:00.000Z', '2028-01-01T00:00:00.000Z', 'Dec 1 2026', '2026-12-01', '2026-12-01T09:00:00+01:00', '2027-02-31T09:00:00Z']) {
    await assert.rejects(f.commands.snoozeT3Thread(task.id, link.id, until), { code: 'INVALID_T3_SNOOZE' });
  }
  await assert.rejects(f.commands.snoozeT3Thread(task.id, 'nope', LATER), { code: 'T3_THREAD_NOT_LINKED' });
  assert.equal(f.t3.calls.length, 0);
  assert.equal(f.service.get(task.id).t3Threads[0].snoozedUntil, null);
});

test('with T3 Code down the snooze stands here, and the next sync sends it', async () => {
  const t3 = fakeT3({ down: true });
  const f = store({ t3 });
  const { task, link } = linked(f);
  const { todo, t3: heard } = await f.commands.snoozeT3Thread(task.id, link.id, LATER);
  assert.equal(todo.t3Threads[0].snoozedUntil, LATER);
  assert.equal(heard.ok, false);
  assert.match(heard.error, /ECONNREFUSED/);

  t3.t3.down = false;
  // The sync must not take T3 Code's "not snoozed" over a snooze it has not been told yet.
  await f.sync.sync({ force: true });
  assert.equal(t3.on(ENV).get(THREAD), LATER);
  assert.equal(f.service.get(task.id).t3Threads[0].snoozedUntil, LATER);
});

test('a snooze set or lifted in T3 Code reaches Totem on the next sync', async () => {
  const f = store();
  const { task } = linked(f);
  f.on(ENV).set(THREAD, LATER);
  assert.equal(await f.sync.sync({ force: true }), 1);
  assert.equal(f.service.get(task.id).t3Threads[0].snoozedUntil, LATER);
  assert.equal(f.audit.at(-1).action, 'todo.t3-thread.snooze-sync');
  assert.equal(f.audit.at(-1).actor, 'system');

  // Nothing changed: nothing written, nothing logged.
  const lines = f.audit.length;
  assert.equal(await f.sync.sync({ force: true }), 0);
  assert.equal(f.audit.length, lines);

  f.on(ENV).delete(THREAD);
  assert.equal(await f.sync.sync({ force: true }), 1);
  assert.equal(f.service.get(task.id).t3Threads[0].snoozedUntil, null);
});

test('a snooze that ran out here and is gone in T3 Code is no change', async () => {
  const f = store();
  const { task, link } = linked(f);
  await f.commands.snoozeT3Thread(task.id, link.id, LATER);
  f.tick(4 * 3_600_000);
  f.on(ENV).delete(THREAD);
  assert.equal(await f.sync.sync({ force: true }), 0);
});

test('a machine that cannot be read changes nothing, and done tasks are not asked about', async () => {
  const f = store();
  const { task } = linked(f);
  const other = f.service.create({ title: 'Elsewhere' });
  f.service.linkT3Thread(other.id, { environmentId: OTHER_ENV, threadId: 'remote-1' });
  f.on(ENV).set(THREAD, LATER);
  // OTHER_ENV answers with an error result.
  const sync = createT3SnoozeSync({
    service: f.service,
    now: f.clock,
    call: async (tool, args) => (args.environmentId === OTHER_ENV
      ? { isError: true, content: [{ type: 'text', text: 'environment offline' }] }
      : ({ content: [{ type: 'text', text: JSON.stringify({ threads: tool === 't3_thread_list' ? [{ threadId: THREAD, snoozed: true, snoozedUntil: LATER }] : [], nextCursor: null }) }] })),
  });
  assert.equal(await sync.sync({ force: true }), 1);
  assert.equal(f.service.get(other.id).t3Threads[0].snoozedUntil, null);
  assert.equal(f.service.get(task.id).t3Threads[0].snoozedUntil, LATER);

  f.service.complete(task.id);
  f.service.complete(other.id);
  const asked = [];
  const quiet = createT3SnoozeSync({ service: f.service, call: async (tool, args) => { asked.push(args); return { content: [] }; } });
  assert.equal(await quiet.sync({ force: true }), 0);
  assert.deepEqual(asked, []);
});

test('syncs are throttled and one at a time', async () => {
  const f = store();
  linked(f);
  await f.sync.sync();
  const lists = () => f.t3.calls.filter((c) => c.tool === 't3_thread_list').length;
  assert.equal(lists(), 1);
  await f.sync.sync();
  assert.equal(lists(), 1);
  f.tick(61_000);
  const [a, b] = [f.sync.sync(), f.sync.sync()];
  assert.equal(a, b);
  await a;
  assert.equal(lists(), 2);
});

test('POST /t3-threads/:link/snooze snoozes; the board read starts a sync', async () => {
  const f = store();
  const { task, link } = linked(f);
  const handler = createTodoHttpHandler({ service: f.service, commands: f.commands, maxBodyBytes: 4096 });
  const server = createServer(async (req, res) => {
    if (await handler(req, res, new URL(req.url, 'http://localhost'))) return;
    res.writeHead(418);
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanups.push(async () => { server.close(); await once(server, 'close'); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body) => fetch(`${origin}/api/todos/${task.id}/t3-threads/${link.id}/snooze`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const ok = await post({ until: LATER });
  assert.equal(ok.status, 200);
  const body: any = await ok.json();
  assert.equal(body.todo.t3Threads[0].snoozedUntil, LATER);
  assert.deepEqual(body.t3, { ok: true });
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ until: 5 })).status, 400);

  f.on(ENV).delete(THREAD);
  const before = f.t3.calls.length;
  assert.equal((await fetch(`${origin}/api/todos/board`)).status, 200);
  await f.sync.sync(); // joins the one the read started
  assert.ok(f.t3.calls.slice(before).some((c) => c.tool === 't3_thread_list'));
});

test('a snooze made in the same millisecond as a sync\'s read is not undone by it', async () => {
  const f = store();
  const { task, link } = linked(f);
  // Snoozed (and sent) at the very time the sync reads the targets; T3 Code then says "not snoozed".
  await f.commands.snoozeT3Thread(task.id, link.id, LATER);
  const { at } = f.service.t3SnoozeTargets();
  assert.equal(f.service.syncT3Snoozes([{ environmentId: ENV, threadId: THREAD, snoozedUntil: null }], at), 0);
  assert.equal(f.service.get(task.id).t3Threads[0].snoozedUntil, LATER);
});

test('one thread\'s sends reach T3 Code in the order they were made', async () => {
  const f = store();
  const { task, link } = linked(f);
  // The first send is slow, the second fast: T3 Code must still end on the second.
  const order = [];
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const sync = createT3SnoozeSync({
    service: f.service,
    now: f.clock,
    call: async (tool, args) => {
      if (args.action === 'snooze') await slow;
      order.push(args.action);
      return { content: [{ type: 'text', text: '{}' }] };
    },
  });
  const snooze = f.service.snoozeT3Thread(task.id, link.id, LATER).thread;
  const first = sync.send(snooze);
  const wake = f.service.snoozeT3Thread(task.id, link.id, null).thread;
  const second = sync.send(wake);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(order, ['snooze', 'unsnooze']);
  // The wake was the last change, so it is the one marked sent.
  assert.equal(f.service.t3SnoozeTargets().targets[0].snoozePending, false);
});

test('a sent snooze never clears a Wake made in the same millisecond that T3 Code has not heard', async () => {
  const f = store();
  const { task, link } = linked(f);
  // The fixture's clock stands still, so the Snooze and the Wake share a snoozeAt.
  const sync = createT3SnoozeSync({
    service: f.service,
    now: f.clock,
    call: async (_tool, args) => {
      if (args.action === 'unsnooze') throw new Error('connect ECONNREFUSED');
      return { content: [{ type: 'text', text: '{}' }] };
    },
  });
  const snooze = f.service.snoozeT3Thread(task.id, link.id, LATER).thread;
  const wake = f.service.snoozeT3Thread(task.id, link.id, null).thread;
  assert.equal(snooze.snoozeAt, wake.snoozeAt);
  await sync.send(snooze);
  assert.deepEqual((await sync.send(wake)).ok, false);
  assert.equal(f.service.t3SnoozeTargets().targets[0].snoozePending, true, 'the Wake is still to be sent');
});

test('a pending snooze that ran out is dropped, not sent as a wake', async () => {
  const t3 = fakeT3({ down: true });
  const f = store({ t3 });
  const { task, link } = linked(f);
  await f.commands.snoozeT3Thread(task.id, link.id, LATER);
  f.tick(4 * 3_600_000);
  t3.t3.down = false;
  // Meanwhile the owner snoozed it again in T3 Code: Totem must not lift that.
  t3.on(ENV).set(THREAD, '2026-12-05T09:00:00.000Z');
  const before = t3.t3.calls.length;
  await f.sync.sync({ force: true });
  assert.ok(!t3.t3.calls.slice(before).some((c) => c.tool === 't3_thread_organize'));
  assert.equal(t3.on(ENV).get(THREAD), '2026-12-05T09:00:00.000Z');
  assert.equal(f.service.get(task.id).t3Threads[0].snoozedUntil, '2026-12-05T09:00:00.000Z');
});

test('a change still waiting for T3 Code is sent even after its task is done', async () => {
  const t3 = fakeT3({ down: true });
  const f = store({ t3 });
  const { task, link } = linked(f);
  await f.commands.snoozeT3Thread(task.id, link.id, LATER);
  f.service.complete(task.id);
  t3.t3.down = false;
  await f.sync.sync({ force: true });
  assert.equal(t3.on(ENV).get(THREAD), LATER);
  // Sent, and a done task's thread is not asked about.
  assert.ok(!t3.t3.calls.some((c) => c.tool === 't3_thread_list'));
  assert.deepEqual(f.service.t3SnoozeTargets().targets, []);
});

test('a list without an explicit end clears nothing', async () => {
  const f = store();
  const { task, link } = linked(f);
  await f.commands.snoozeT3Thread(task.id, link.id, LATER);
  f.tick(1);
  for (const nextCursor of [undefined, 0, 'abc']) {
    const sync = createT3SnoozeSync({
      service: f.service,
      now: f.clock,
      call: async () => ({ content: [{ type: 'text', text: JSON.stringify({ threads: [], ...(nextCursor === undefined ? {} : { nextCursor }) }) }] }),
    });
    assert.equal(await sync.sync({ force: true }), 0);
    assert.equal(f.service.get(task.id).t3Threads[0].snoozedUntil, LATER);
  }
});

test('a new link takes the thread\'s latest snooze', async () => {
  const f = store();
  const { task, link } = linked(f);
  const other = f.service.create({ title: 'Other' });
  f.service.linkT3Thread(other.id, { environmentId: ENV, threadId: THREAD });
  await f.commands.snoozeT3Thread(task.id, link.id, LATER);
  f.tick(1000);
  const otherLink = f.service.get(other.id).t3Threads[0];
  await f.commands.snoozeT3Thread(other.id, otherLink.id, '2026-12-02T09:00:00.000Z');
  const third = f.service.create({ title: 'Third' });
  assert.equal(f.service.linkT3Thread(third.id, { environmentId: ENV, threadId: THREAD }).t3Threads[0].snoozedUntil, '2026-12-02T09:00:00.000Z');
});
