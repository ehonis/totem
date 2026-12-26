import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { Worker } from 'node:worker_threads';

import { closeTodoDatabase, openTodoDatabase } from './db.ts';
import { createTodoService } from './service.ts';
import { canFold } from '../web/src/components/settings/activityLog.ts';
import { seedVentureTags } from './test-support.ts';

const NOW = '2026-09-11T12:00:00.000Z';
// No connector owns completion or syncs any more (todos/service.ts), so the rules for
// one are exercised with a stand-in passed as `completionOwners`/`syncingConnectors`.
// `sheet` and `github` links below are the retired connectors' leftovers, which own nothing.
const OWNER = 'example-owner';
const tempDirectories = [];
const databases = [];

afterEach(() => {
  for (const db of databases.splice(0)) closeTodoDatabase(db);
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function fixture({ now = NOW, tz }: Record<string, any> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'totem-todo-service-'));
  tempDirectories.push(directory);
  const file = join(directory, 'todos.db');
  const db = openTodoDatabase({ file, now: () => NOW });
  seedVentureTags(db);
  databases.push(db);
  const entries = [];
  let id = 0;
  const service = createTodoService({
    db,
    now: () => now,
    makeId: () => `generated-${++id}`,
    actionLog: { record: entry => entries.push(entry) },
    ...(tz ? { tz } : {}),
    completionOwners: [OWNER],
    syncingConnectors: [OWNER],
  });
  return { db, entries, file, service };
}

const WORKER_SOURCE = String.raw`
  const { parentPort, workerData } = require('node:worker_threads');

  (async () => {
    const { openTodoDatabase, closeTodoDatabase } = await import(workerData.dbUrl);
    const { createTodoService } = await import(workerData.serviceUrl);
    const db = openTodoDatabase({ file: workerData.file, now: () => workerData.now });
    const service = createTodoService({
      db,
      now: () => workerData.now,
      makeId: () => workerData.generatedId,
      actionLog: { record() {} },
      completionOwners: [workerData.owner],
    });
    parentPort.postMessage({ ready: true });
    parentPort.once('message', () => {
      try {
        const result = workerData.operation === 'attach'
          ? service.attachExternalLink(workerData.taskId, {
              connector: workerData.owner,
              externalId: 'owner-worker',
            })
          : workerData.operation === 'archive-completed'
            ? service.archiveCompleted({ olderThan: workerData.olderThan })
            : service.complete(workerData.taskId);
        parentPort.postMessage({ ok: true, status: result?.status, result });
      } catch (error) {
        parentPort.postMessage({ ok: false, code: error.code, message: error.message });
      } finally {
        closeTodoDatabase(db);
      }
    });
  })().catch(error => parentPort.postMessage({ fatal: error.message }));
`;

async function startServiceWorker({ file, operation, taskId, olderThan }: { file: string; operation: string; taskId?: string; olderThan?: string }) {
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: {
      file,
      operation,
      taskId,
      now: NOW,
      generatedId: `worker-${operation}`,
      owner: OWNER,
      olderThan,
      dbUrl: new URL('./db.ts', import.meta.url).href,
      serviceUrl: new URL('./service.ts', import.meta.url).href,
    },
  });
  const ready = await new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  assert.deepEqual(ready, { ready: true });
  const result = new Promise<any>((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  return { result, worker };
}

async function letWorkerReachWriteLock() {
  await new Promise(resolve => setTimeout(resolve, 150));
}

function insertOwnerLink(db, taskId, id = 'link-concurrent') {
  db.prepare(`
    INSERT INTO external_links (
      id, todo_id, connector, external_id, created_at, updated_at
    ) VALUES (?, ?, ?, 'owner-concurrent', ?, ?)
  `).run(id, taskId, OWNER, NOW, NOW);
}

function linkedTask(service, connector = OWNER) {
  const task = service.create({ title: 'Linked task', area: 'Personal' });
  return service.attachExternalLink(task.id, {
    connector,
    externalId: connector === 'github' ? '12345' : 'sheet-row-1',
    externalUrl: `https://example.test/${connector}/1`,
  });
}

test('requires exactly one venture classification for Ventures', () => {
  const { service } = fixture();

  assert.throws(() => service.create({ title: 'Launch', area: 'Ventures' }), (error: any) =>
    error.code === 'VENTURE_TAG_REQUIRED' && error.status === 400);
  assert.throws(
    () => service.create({ title: 'Personal', area: 'Personal', ventureTag: 'Initech' }),
    (error: any) => error.code === 'VENTURE_TAG_NOT_ALLOWED' && error.status === 400,
  );
  assert.equal(
    service.create({ title: 'Launch', area: 'Ventures', ventureTag: 'Initech' }).ventureTag,
    'Initech',
  );
});

test('rejects local completion when an external source owns completion', () => {
  const { service } = fixture();
  const task = linkedTask(service);

  assert.throws(() => service.complete(task.id), (error: any) =>
    error.code === 'SOURCE_OWNS_COMPLETION' &&
    error.status === 409 &&
    error.details.source === OWNER &&
    error.details.url === `https://example.test/${OWNER}/1`);
  assert.throws(() => service.move(task.id, 'done'), (error: any) =>
    error.code === 'SOURCE_OWNS_COMPLETION' && error.status === 409);
  assert.equal(service.get(task.id).status, 'todo');
});

test('allows only one completion-owning external link per task', () => {
  const { service } = fixture();
  const task = linkedTask(service);

  assert.throws(() => service.attachExternalLink(task.id, {
    connector: OWNER,
    externalId: '67890',
    externalUrl: `https://example.test/${OWNER}/2`,
  }), (error: any) =>
    error.code === 'EXTERNAL_COMPLETION_OWNER_EXISTS' &&
    error.status === 409 &&
    error.details.source === OWNER);
  assert.equal(service.get(task.id).externalLinks.length, 1);
});

test('a retired connector\'s queued writes and state no longer colour a task\'s sync state', () => {
  const { db, service } = fixture();
  const task = linkedTask(service, 'sheet');
  const outbox = db.prepare(`
    INSERT INTO sync_outbox (id, todo_id, connector, operation, payload, idempotency_key, status, last_error, created_at, updated_at)
    VALUES (?, ?, ?, 'update', '{}', ?, ?, ?, ?, ?)
  `);
  outbox.run('o-1', task.id, 'sheet', 'k-1', 'pending', null, NOW, NOW);
  outbox.run('o-2', task.id, 'sheet', 'k-2', 'conflict', 'both changed', NOW, NOW);
  db.prepare(`INSERT INTO connector_state (connector, last_error, created_at, updated_at) VALUES ('sheet', 'needs TASK_SHEET_ID', ?, ?)`).run(NOW, NOW);
  db.prepare('UPDATE external_links SET missing_at = ? WHERE todo_id = ?').run(NOW, task.id);
  assert.deepEqual(service.get(task.id).syncState, {
    status: 'idle', pending: 0, conflicts: 0, exhausted: 0, missing: false, lastSuccessAt: null, lastError: null,
  });
  // A connector that still syncs keeps counting.
  const issue = linkedTask(service);
  outbox.run('o-3', issue.id, OWNER, 'k-3', 'pending', null, NOW, NOW);
  assert.equal(service.get(issue.id).syncState.status, 'pending');
  assert.equal(service.get(issue.id).syncState.pending, 1);
});

test('external non-completion seeds once, completion forces done, and reopen resets to todo', () => {
  const { service } = fixture();
  const task = linkedTask(service);

  service.applyExternalObservation({ taskId: task.id, completed: false, initialStatus: 'doing' });
  service.move(task.id, 'todo');
  service.applyExternalObservation({ taskId: task.id, completed: false, initialStatus: 'doing' });
  assert.equal(service.get(task.id).status, 'todo');

  service.applyExternalObservation({ taskId: task.id, completed: true });
  assert.equal(service.get(task.id).status, 'done');
  service.applyExternalObservation({ taskId: task.id, completed: true });
  assert.equal(service.get(task.id).status, 'done');

  service.applyExternalObservation({ taskId: task.id, completed: false });
  assert.equal(service.get(task.id).status, 'todo');
  // `doing` is gone: a seed or a move that names it lands on todo.
  service.move(task.id, 'doing');
  service.applyExternalObservation({ taskId: task.id, completed: false, initialStatus: 'todo' });
  assert.equal(service.get(task.id).status, 'todo');
});

test('external observation applies an authoritative title without reopening or closing', () => {
  const { service } = fixture();
  const task = linkedTask(service);

  const observed = service.applyExternalObservation({
    taskId: task.id,
    completed: false,
    title: 'Renamed on GitHub',
    sourceSnapshot: { state: 'open', title: 'Renamed on GitHub' },
  });

  assert.equal(observed.title, 'Renamed on GitHub');
  assert.equal(observed.status, 'todo');
  assert.deepEqual(observed.externalLinks[0].sourceSnapshot, {
    state: 'open',
    title: 'Renamed on GitHub',
  });
});

test('terminally exhausted connector work is visible in task sync state', () => {
  const { db, service } = fixture();
  const task = service.create({ title: 'Needs sync', area: 'Personal' });
  db.prepare(`
    INSERT INTO sync_outbox (
      id, todo_id, connector, operation, payload, idempotency_key, status,
      attempts, last_error, created_at, updated_at
    ) VALUES (?, ?, ?, 'rename', '{}', ?, 'exhausted', 5, ?, ?, ?)
  `).run('outbox-exhausted', task.id, OWNER, `rename-${task.id}`, 'rate limited', NOW, NOW);

  assert.deepEqual(service.get(task.id).syncState, {
    status: 'error',
    pending: 0,
    conflicts: 0,
    exhausted: 1,
    missing: false,
    lastSuccessAt: null,
    lastError: 'rate limited',
  });
});

test('non-owner external observations update metadata without changing local status', () => {
  const { service } = fixture();
  const task = service.create({ title: 'Calendar-linked', area: 'Personal' });
  service.attachExternalLink(task.id, { connector: 'calendar', externalId: 'event-1' });

  const observed = service.applyExternalObservation({
    taskId: task.id,
    completed: true,
    sourceStatus: 'cancelled',
    sourceSnapshot: { state: 'cancelled' },
  });

  assert.equal(observed.status, 'todo');
  assert.equal(observed.externalLinks[0].sourceStatus, 'cancelled');
  assert.deepEqual(observed.externalLinks[0].sourceSnapshot, { state: 'cancelled' });
});

test('reopen uses persisted completion boolean instead of source status wording', () => {
  const { service } = fixture();
  const task = linkedTask(service);

  service.applyExternalObservation({
    taskId: task.id,
    completed: true,
    sourceStatus: 'merged',
    sourceSnapshot: { state: 'custom' },
  });
  assert.equal(service.get(task.id).status, 'done');
  service.applyExternalObservation({ taskId: task.id, completed: false, sourceStatus: 'available' });
  assert.equal(service.get(task.id).status, 'todo');

  service.applyExternalObservation({ taskId: task.id, completed: false, sourceStatus: 'closed' });
  service.applyExternalObservation({ taskId: task.id, completed: false, sourceStatus: 'closed' });
  assert.equal(service.get(task.id).status, 'todo');
});

test('concurrent completion owners cannot both attach through separate connections', async () => {
  const { db, file, service } = fixture();
  const task = service.create({ title: 'Concurrent link', area: 'Personal' });
  const { result, worker } = await startServiceWorker({ file, operation: 'attach', taskId: task.id });

  db.exec('BEGIN IMMEDIATE');
  worker.postMessage({ go: true });
  await letWorkerReachWriteLock();
  insertOwnerLink(db, task.id);
  db.exec('COMMIT');

  assert.deepEqual(await result, {
    ok: false,
    code: 'EXTERNAL_COMPLETION_OWNER_EXISTS',
    message: `This task already gets completion state from ${OWNER}.`,
  });
  await worker.terminate();
  assert.deepEqual(
    service.get(task.id).externalLinks.map(link => link.externalId),
    ['owner-concurrent'],
  );
});

test('a completion owner cannot attach between local authorization and write', async () => {
  const { db, file, service } = fixture();
  const task = service.create({ title: 'Concurrent completion', area: 'Personal' });
  const { result, worker } = await startServiceWorker({ file, operation: 'complete', taskId: task.id });

  db.exec('BEGIN IMMEDIATE');
  worker.postMessage({ go: true });
  await letWorkerReachWriteLock();
  insertOwnerLink(db, task.id);
  db.exec('COMMIT');

  const completed = await result;
  assert.equal(completed.ok, false);
  assert.equal(completed.code, 'SOURCE_OWNS_COMPLETION');
  await worker.terminate();
  assert.equal(service.get(task.id).status, 'todo');
});

test('archiveCompleted rechecks eligibility after acquiring the write transaction', async () => {
  const { db, file, service } = fixture();
  const task = service.importRecord({
    title: 'Concurrent reopen',
    area: 'Personal',
    status: 'done',
    completedAt: '2026-08-01T12:00:00.000Z',
  }, { source: 'fixture', externalId: 'archive-race' });
  const { result, worker } = await startServiceWorker({
    file,
    operation: 'archive-completed',
    olderThan: '2026-09-01T00:00:00.000Z',
  });

  db.exec('BEGIN IMMEDIATE');
  worker.postMessage({ go: true });
  await letWorkerReachWriteLock();
  db.prepare(`
    UPDATE todos SET status = 'todo', completed_at = NULL, updated_at = ? WHERE id = ?
  `).run(NOW, task.id);
  db.exec('COMMIT');

  assert.deepEqual(await result, { ok: true, status: undefined, result: 0 });
  await worker.terminate();
  assert.equal(service.get(task.id).archivedAt, null);
});

test('does not treat an initial open observation as a completed-to-open transition', () => {
  const { service } = fixture();
  const local = service.create({ title: 'Already done', area: 'Personal', status: 'done' });
  service.attachExternalLink(local.id, { connector: OWNER, externalId: '77' });

  service.applyExternalObservation({ taskId: local.id, completed: false, initialStatus: 'doing' });

  // It seeds the open status (doing is stored as todo) rather than treating it as a reopen.
  assert.equal(service.get(local.id).status, 'todo');
});

test('returns canonical DTOs and supports core list filters', () => {
  const { service } = fixture();
  const task = service.create({
    title: '  Ship release  ',
    description: 'Details',
    area: 'Ventures',
    ventureTag: 'Globex',
    priority: 4,
    dueDate: '2026-09-20',
    recurrence: '   ',
    position: 2.5,
  });
  service.attachExternalLink(task.id, { connector: 'github', externalId: '88' });

  const actual = service.get(task.id);
  assert.deepEqual(actual, {
    id: 'generated-1',
    title: 'Ship release',
    description: 'Details',
    area: 'Ventures',
    ventureTag: 'Globex',
    folderId: null,
    parentId: null,
    subtasks: null,
    status: 'todo',
    priority: 4,
    dueDate: '2026-09-20',
    dueWhen: null,
    recurrence: null,
    position: 2.5,
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: null,
    outcome: null,
    archivedAt: null,
    deletedAt: null,
    tags: [],
    notes: [],
    relations: [],
    lists: [],
    externalLinks: [{
      id: 'generated-2',
      connector: 'github',
      externalId: '88',
      externalUrl: null,
      sourceStatus: null,
      sourceSnapshot: null,
      lastSyncSnapshot: null,
      initialStatusSeeded: false,
      lastObservedAt: null,
      lastSyncedAt: null,
      missingAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    }],
    // A link with no issue URL is not an issue link.
    issueLink: null,
    t3Threads: [],
    syncState: {
      status: 'idle',
      pending: 0,
      conflicts: 0,
      exhausted: 0,
      missing: false,
      lastSuccessAt: null,
      lastError: null,
    },
  });
  assert.deepEqual(service.list({ area: 'Ventures', ventureTag: 'Globex', source: 'github' }), [actual]);
  assert.deepEqual(service.list({ search: 'github#88' }), [actual]);
  assert.deepEqual(service.list({ search: 'details' }), [actual]);
});

test('rejects unknown update keys and normalizes optional strings', () => {
  const { service } = fixture();
  const task = service.create({
    title: 'Task',
    area: 'Personal',
    dueDate: '2026-09-12',
    recurrence: 'weekly',
  });

  assert.throws(
    () => service.update(task.id, { surprise: true }),
    (error: any) => error.code === 'UNKNOWN_PATCH_FIELD' && error.details.fields[0] === 'surprise',
  );
  const updated = service.update(task.id, {
    dueDate: null,
    description: '',
    recurrence: ' ',
    // Snoozing was removed: older clients still clear it, which is let through and ignored.
    snoozedUntil: null,
  });
  assert.equal(updated.dueDate, null);
  assert.equal(updated.description, '');
  assert.equal(updated.recurrence, null);
  assert.equal('snoozedUntil' in updated, false);
});

test('snoozing a task was removed: setting snoozedUntil or a bulk snooze is refused before anything is written', () => {
  const { db, service } = fixture();
  const task = service.create({ title: 'Task', area: 'Personal' });
  const refused = (error: any) => error.code === 'TASK_SNOOZE_REMOVED' && error.status === 400;
  assert.throws(() => service.create({ title: 'Later', area: 'Personal', snoozedUntil: '2026-09-20T09:00:00Z' }), refused);
  assert.throws(() => service.update(task.id, { title: 'Renamed', snoozedUntil: '2026-09-20T09:00:00Z' }), refused);
  assert.throws(() => service.bulk({ ids: [task.id], operation: 'snooze', value: '2026-09-20T09:00:00Z' }), refused);
  assert.equal(service.get(task.id).title, 'Task');
  assert.equal(service.list().length, 1);
  assert.equal('snooze' in service, false);
  // A row snoozed before the removal is an ordinary open task now.
  db.prepare("UPDATE todos SET snoozed_until = '2026-09-30T09:00:00.000Z' WHERE id = ?").run(task.id);
  assert.deepEqual(service.list({ status: 'todo' }).map(todo => todo.id), [task.id]);
  assert.equal('snoozedUntil' in service.get(task.id), false);
});

test('imports connector records idempotently while preserving normalized timestamps', () => {
  const { service, entries } = fixture();
  const input = {
    title: 'Imported history',
    area: 'Personal',
    status: 'done',
    createdAt: '2024-01-01T10:15:30Z',
    updatedAt: '2024-02-02T11:16:31.12Z',
    completedAt: '2024-02-02T11:16:31Z',
    archivedAt: '2024-03-03T12:17:32+00:00',
  };
  const meta = { source: 'fixture', externalId: 'record-1', sourceSnapshot: { id: 'record-1' } };

  const first = service.importRecord(input, meta, {
    actor: 'system', reason: 'connector sync', correlationId: 'sync-1',
  });
  const second = service.importRecord({ ...input, title: 'Changed retry' }, meta);

  assert.equal(second.id, first.id);
  assert.equal(second.title, 'Imported history');
  assert.equal(first.createdAt, '2024-01-01T10:15:30.000Z');
  assert.equal(first.updatedAt, '2024-02-02T11:16:31.120Z');
  assert.equal(first.completedAt, '2024-02-02T11:16:31.000Z');
  assert.equal(first.archivedAt, '2024-03-03T12:17:32.000Z');
  assert.equal(entries.filter(entry => entry.action === 'todo.import').length, 1);
});

test('archive, recycle-bin, restore, and purge preserve their lifecycle boundaries', () => {
  const { service } = fixture();
  const keep = service.create({ title: 'Keep', area: 'Personal' });
  const remove = service.create({ title: 'Remove', area: 'Personal' });

  service.archive(keep.id);
  assert.deepEqual(service.list().map(todo => todo.id), [remove.id]);
  assert.deepEqual(service.list({ includeArchived: true }).map(todo => todo.id).sort(), [keep.id, remove.id].sort());
  service.unarchive(keep.id);

  service.softDelete(remove.id);
  assert.deepEqual(service.list({ includeArchived: true }).map(todo => todo.id), [keep.id]);
  assert.deepEqual(service.list({ includeDeleted: true }).map(todo => todo.id), [remove.id]);
  service.restore(remove.id);
  service.softDelete(remove.id);
  assert.equal(service.purgeDeletedAfterBackup({ olderThan: '2026-09-11T12:00:01Z' }), 1);
  assert.equal(service.get(remove.id), null);
});

test('records each committed mutation with audit context and no rejected mutation', () => {
  const { db, entries, service } = fixture();
  const context = { actor: 'ethan', reason: 'captured from dashboard', correlationId: 'request-7' };
  const task = service.create({ title: 'Logged', area: 'Personal' }, context);

  assert.deepEqual(entries[0], {
    action: 'todo.create',
    actor: 'ethan',
    target: task.id,
    status: 'ok',
    summary: 'Created todo "Logged"',
    why: 'captured from dashboard',
    detail: { result: 'created' },
    correlationId: 'request-7',
  });
  assert.equal(db.prepare('SELECT title FROM todos WHERE id = ?').get(task.id).title, 'Logged');

  assert.throws(() => service.update(task.id, { invalid: true }, context));
  assert.equal(entries.length, 1);

  service.archive(task.id);
  assert.equal(entries[1].actor, 'unknown');
  assert.equal(entries[1].why, 'Archived todo "Logged"');
  assert.equal(typeof entries[1].correlationId, 'string');
  assert.notEqual(entries[1].correlationId, '');
});

test('requires an action-log sink', () => {
  const directory = mkdtempSync(join(tmpdir(), 'totem-todo-service-'));
  tempDirectories.push(directory);
  const db = openTodoDatabase({ file: join(directory, 'todos.db'), now: () => NOW });
  seedVentureTags(db);
  databases.push(db);

  assert.throws(
    () => createTodoService({ db }),
    /requires an actionLog with record\(\)/,
  );
  assert.throws(
    () => createTodoService({ db, actionLog: {} as any }),
    /requires an actionLog with record\(\)/,
  );
});

test('completing a local recurring task creates its next occurrence atomically', () => {
  const { service } = fixture();
  const task = service.create({
    title: 'Weekly review',
    description: 'Use the checklist',
    area: 'Personal',
    priority: 3,
    dueDate: '2026-09-11',
    recurrence: 'weekly',
    position: 8,
  });

  const completed = service.complete(task.id);

  assert.equal(completed.status, 'done');
  assert.equal(completed.completedAt, NOW);
  assert.deepEqual(
    service.list({ status: 'todo' }).map(({ title, description, priority, dueDate, recurrence, position }) => ({
      title, description, priority, dueDate, recurrence, position,
    })),
    [{
      title: 'Weekly review',
      description: 'Use the checklist',
      priority: 3,
      dueDate: '2026-09-18',
      recurrence: 'weekly',
      position: 8,
    }],
  );
});

test('a failed recurrence insert rolls back completion', () => {
  const { db, service } = fixture();
  const task = service.create({ title: 'Weekly review', area: 'Personal', dueDate: '2026-09-11', recurrence: 'weekly' });
  db.exec(`
    CREATE TRIGGER reject_generated_recurrence BEFORE INSERT ON todos
    WHEN NEW.id <> '${task.id}' BEGIN SELECT RAISE(ABORT, 'reject recurrence'); END
  `);

  assert.throws(() => service.complete(task.id), /reject recurrence/);
  assert.equal(service.get(task.id).status, 'todo');
});

test('external completion never generates a local recurrence', () => {
  const { service } = fixture();
  const task = service.create({ title: 'Source schedule', area: 'Personal', dueDate: '2026-09-11', recurrence: 'daily' });
  service.attachExternalLink(task.id, { connector: OWNER, externalId: '99' });

  service.applyExternalObservation({ taskId: task.id, connector: OWNER, completed: true });

  assert.equal(service.get(task.id).status, 'done');
  assert.equal(service.list({ status: 'todo' }).length, 0);
});

test('a link that does not own completion leaves a repeating task to roll locally', () => {
  const { service } = fixture();
  const task = service.create({ title: 'Issue schedule', area: 'Personal', dueDate: '2026-09-11', recurrence: 'daily' });
  service.setIssueLink(task.id, 'https://github.com/acme/acme/issues/5');

  service.complete(task.id);

  assert.equal(service.get(task.id).status, 'done');
  const [next] = service.list({ status: 'todo' });
  assert.equal(next.dueDate, '2026-09-12');
  assert.equal(next.issueLink, null, 'the link stays on the occurrence it was set on');
});

function seriesRows(db, title) {
  return db.prepare('SELECT id, status, due_date, rolled_from, deleted_at FROM todos WHERE title = ? ORDER BY created_at, id')
    .all(title).map(row => ({ ...row }));
}

test('completing, reopening and completing again rolls the next occurrence once', () => {
  const { db, service } = fixture();
  const task = service.create({
    title: 'Water the plants', area: 'Personal', dueDate: '2026-09-11', recurrence: 'weekly', tags: ['Home'],
  });

  service.complete(task.id);
  service.move(task.id, 'todo');
  service.complete(task.id);

  // Reopening kept the rolled row; the second completion found it already there.
  const rows = seriesRows(db, 'Water the plants');
  assert.deepEqual(rows.map(({ id, ...row }) => row), [
    { status: 'done', due_date: '2026-09-11', rolled_from: null, deleted_at: null },
    { status: 'todo', due_date: '2026-09-18', rolled_from: task.id, deleted_at: null },
  ]);
  assert.deepEqual(service.get(rows[1].id).tags.map(tag => tag.name), ['Home']);
});

test('bulk complete and a pass through doing roll once too', () => {
  const { db, service } = fixture();
  const viaBulk = service.create({ title: 'Bulk series', area: 'Personal', dueDate: '2026-09-11', recurrence: 'daily' });
  service.bulk({ ids: [viaBulk.id], operation: 'complete' });
  service.bulk({ ids: [viaBulk.id], operation: 'move', value: 'todo' });
  service.bulk({ ids: [viaBulk.id], operation: 'complete' });
  assert.deepEqual(seriesRows(db, 'Bulk series').map(row => row.due_date), ['2026-09-11', '2026-09-12']);

  const viaDoing = service.create({ title: 'Doing series', area: 'Personal', dueDate: '2026-09-11', recurrence: 'daily' });
  service.move(viaDoing.id, 'done');
  service.move(viaDoing.id, 'doing');
  service.move(viaDoing.id, 'done');
  assert.deepEqual(seriesRows(db, 'Doing series').map(row => row.due_date), ['2026-09-11', '2026-09-12']);
});

test('abandoning, reopening and completing rolls exactly once', () => {
  const { db, service } = fixture();
  const fresh = service.create({ title: 'Fresh series', area: 'Personal', dueDate: '2026-09-11', recurrence: 'weekly' });
  service.abandon(fresh.id);
  service.move(fresh.id, 'todo');
  service.complete(fresh.id);
  assert.equal(seriesRows(db, 'Fresh series').filter(row => row.rolled_from === fresh.id).length, 1);

  // Completed once already, then abandoned and brought back: still one next row.
  const rolled = service.create({ title: 'Rolled series', area: 'Personal', dueDate: '2026-09-11', recurrence: 'weekly' });
  service.complete(rolled.id);
  service.move(rolled.id, 'todo');
  service.abandon(rolled.id);
  service.move(rolled.id, 'todo');
  service.complete(rolled.id);
  assert.equal(seriesRows(db, 'Rolled series').length, 2);
});

test('a next occurrence in the recycle bin still blocks a re-roll', () => {
  const { db, service } = fixture();
  const task = service.create({ title: 'Take the bins out', area: 'Personal', dueDate: '2026-09-11', recurrence: 'weekly' });
  service.complete(task.id);
  const [next] = service.list({ status: 'todo' });
  service.softDelete(next.id);
  service.move(task.id, 'todo');
  service.complete(task.id);

  assert.deepEqual(service.list({ status: 'todo' }), []);
  assert.equal(seriesRows(db, 'Take the bins out').length, 2);

  // Purging the source releases the link instead of failing the purge.
  db.exec(`UPDATE todos SET deleted_at = '${NOW}' WHERE id = '${task.id}'`);
  db.exec(`DELETE FROM todos WHERE id = '${task.id}'`);
  assert.equal(db.prepare('SELECT rolled_from FROM todos WHERE id = ?').get(next.id).rolled_from, null);
});

test('an overdue repeating task comes back due after today, not the day after its old date', () => {
  const { service } = fixture();
  const task = service.create({ title: 'Stretch', area: 'Personal', dueDate: '2026-09-01', recurrence: 'daily' });
  service.complete(task.id);
  assert.deepEqual(service.list({ status: 'todo' }).map(item => item.dueDate), ['2026-09-12']);
});

test('"today" for the next date is the owner\'s local day, not the UTC date', () => {
  // 02:00 UTC on the 12th is still the evening of the 11th in New York.
  const late = '2026-09-12T02:00:00.000Z';
  const eastern = fixture({ now: late, tz: 'America/New_York' });
  const task = eastern.service.create({ title: 'Journal', area: 'Personal', dueDate: '2026-09-05', recurrence: 'daily' });
  eastern.service.complete(task.id);
  assert.deepEqual(eastern.service.list({ status: 'todo' }).map(item => item.dueDate), ['2026-09-12']);

  const utc = fixture({ now: late, tz: 'UTC' });
  const other = utc.service.create({ title: 'Journal', area: 'Personal', dueDate: '2026-09-05', recurrence: 'daily' });
  utc.service.complete(other.id);
  assert.deepEqual(utc.service.list({ status: 'todo' }).map(item => item.dueDate), ['2026-09-13']);
});

test('rejects unsupported recurrence rules and recurrence without a due date', () => {
  const { service } = fixture();

  assert.throws(
    () => service.create({ title: 'Unscheduled', area: 'Personal', recurrence: 'weekly' }),
    (error: any) => error.code === 'RECURRENCE_REQUIRES_DUE_DATE',
  );
  assert.throws(
    () => service.create({ title: 'Invalid rule', area: 'Personal', dueDate: '2026-09-11', recurrence: 'sometimes' }),
    (error: any) => error.code === 'INVALID_RECURRENCE',
  );
});

test('notes are append-only and searchable while relations are symmetric', () => {
  const { db, service } = fixture();
  const a = service.create({ title: 'First', area: 'Personal' });
  const b = service.create({ title: 'Second', area: 'Personal' });

  const note = service.addNote(a.id, '  Call Jordan at 4  ');
  service.linkRelated(a.id, b.id);

  assert.equal(note.body, 'Call Jordan at 4');
  assert.equal(service.list({ search: 'jordan' })[0].id, a.id);
  assert.equal(service.get(a.id).relations[0].id, b.id);
  assert.equal(service.get(b.id).relations[0].id, a.id);
  assert.throws(() => db.prepare('UPDATE todo_notes SET body = ? WHERE id = ?').run('Changed', note.id), /append-only/);
  assert.throws(() => service.linkRelated(a.id, a.id), (error: any) => error.code === 'TODO_RELATION_SELF');

  service.unlinkRelated(b.id, a.id);
  assert.deepEqual(service.get(a.id).relations, []);
  assert.deepEqual(service.get(b.id).relations, []);
});

test('search includes tags, canonical GitHub references, and Sheet identifiers', () => {
  const { service } = fixture();
  const tagged = service.importRecord({
    title: 'Tagged task',
    area: 'Personal',
    tags: ['Errands'],
  }, { source: 'fixture', externalId: 'tagged' });
  const github = service.create({ title: 'Issue', area: 'Personal' });
  service.attachExternalLink(github.id, {
    connector: 'github',
    externalId: '90042',
    externalUrl: 'https://github.com/acme/acme/issues/42',
  });
  const sheet = service.create({ title: 'Shared', area: 'Personal' });
  service.attachExternalLink(sheet.id, { connector: 'sheet', externalId: 'sheet-row-314' });

  assert.deepEqual(service.list({ text: 'errands' }).map(todo => todo.id), [tagged.id]);
  assert.deepEqual(service.list({ search: 'acme/acme#42' }).map(todo => todo.id), [github.id]);
  assert.deepEqual(service.list({ search: 'sheet-row-314' }).map(todo => todo.id), [sheet.id]);
});

test('lifecycle filters select explicit states', () => {
  const { service } = fixture();
  const active = service.create({ title: 'Active', area: 'Personal', dueDate: '2026-09-15' });
  const archived = service.create({ title: 'Archived', area: 'Personal' });
  const deleted = service.create({ title: 'Deleted', area: 'Personal' });
  service.archive(archived.id);
  service.softDelete(deleted.id);

  assert.deepEqual(service.list({ due: '2026-09-15' }).map(todo => todo.id), [active.id]);
  assert.deepEqual(service.list({ archived: true }).map(todo => todo.id), [archived.id]);
  assert.deepEqual(service.list({ deleted: true }).map(todo => todo.id), [deleted.id]);
});

test('reorder changes only the selected status and alternate sorts preserve manual positions', () => {
  const { service } = fixture();
  const a = service.create({ title: 'A', area: 'Personal', priority: 1, dueDate: null, position: 10 });
  const b = service.create({ title: 'B', area: 'Personal', priority: 4, dueDate: '2026-09-20', position: 20 });
  const done = service.create({ title: 'Done', area: 'Personal', status: 'done', position: 7 });

  service.reorder({ status: 'todo', orderedIds: [b.id, a.id] });

  assert.deepEqual(service.list({ status: 'todo' }).map(todo => todo.id), [b.id, a.id]);
  const positions = Object.fromEntries(service.list({ status: 'todo', sort: 'priority' }).map(todo => [todo.id, todo.position]));
  assert.deepEqual(positions, { [b.id]: 0, [a.id]: 1 });
  assert.equal(service.get(done.id).position, 7);
  assert.deepEqual(service.list({ status: 'todo', sort: 'due' }).map(todo => todo.id), [b.id, a.id]);
});

test('bulk authorizes every selected task before mutating any task', () => {
  const { service } = fixture();
  const local = service.create({ title: 'Local', area: 'Personal' });
  const sourceOwned = service.create({ title: 'Issue', area: 'Personal' });
  service.attachExternalLink(sourceOwned.id, { connector: OWNER, externalId: 'owner-1' });

  assert.throws(
    () => service.bulk({ ids: [local.id, sourceOwned.id], operation: 'move', value: 'done' }),
    (error: any) => error.code === 'SOURCE_OWNS_COMPLETION',
  );
  assert.equal(service.get(local.id).status, 'todo');
  assert.equal(service.get(sourceOwned.id).status, 'todo');

  service.bulk({ ids: [local.id, sourceOwned.id], operation: 'priority', value: 4 });
  assert.equal(service.get(local.id).priority, 4);
  assert.equal(service.get(sourceOwned.id).priority, 4);
});

test('bulk tags use partial-add and all-remove semantics', () => {
  const { service } = fixture();
  const a = service.create({ title: 'A', area: 'Personal' });
  const b = service.create({ title: 'B', area: 'Personal' });

  service.bulk({ ids: [a.id], operation: 'addTag', value: 'Home' });
  service.bulk({ ids: [a.id, b.id], operation: 'addTag', value: 'Home' });
  assert.deepEqual(service.get(a.id).tags.map(tag => tag.name), ['Home']);
  assert.deepEqual(service.get(b.id).tags.map(tag => tag.name), ['Home']);

  service.bulk({ ids: [a.id, b.id], operation: 'removeTag', value: 'home' });
  assert.deepEqual(service.get(a.id).tags, []);
  assert.deepEqual(service.get(b.id).tags, []);
});

test('archiveCompleted archives only eligible completed tasks and preferences persist', () => {
  const { db, service } = fixture();
  const oldDone = service.importRecord({
    title: 'Old done', area: 'Personal', status: 'done', completedAt: '2026-08-01T12:00:00.000Z',
  }, { source: 'fixture', externalId: 'old-done' });
  const recentDone = service.importRecord({
    title: 'Recent done', area: 'Personal', status: 'done', completedAt: '2026-09-10T12:00:00.000Z',
  }, { source: 'fixture', externalId: 'recent-done' });

  assert.equal(service.archiveCompleted({ olderThan: '2026-09-01T00:00:00Z' }), 1);
  assert.equal(service.get(oldDone.id).archivedAt, NOW);
  assert.equal(service.get(recentDone.id).archivedAt, null);

  assert.deepEqual(service.getPreferences(), { autoArchiveDays: null, autoArchiveAt: '18:00', recyclePurgeDays: null, snoozePresets: null });
  service.updatePreferences({ autoArchiveDays: 30, autoArchiveAt: '18:00', recyclePurgeDays: 14 });
  const reopened = createTodoService({ db, now: () => NOW, actionLog: { record() {} } });
  assert.deepEqual(reopened.getPreferences(), { autoArchiveDays: 30, autoArchiveAt: '18:00', recyclePurgeDays: 14, snoozePresets: null });
  assert.throws(
    () => service.updatePreferences({ reminders: true }),
    (error: any) => error.code === 'UNKNOWN_PREFERENCE',
  );
});

test('task snooze options: none saved means the defaults, a list saves whole, a bad one is refused whole', () => {
  const { service, db } = fixture();
  assert.equal(service.getPreferences().snoozePresets, null);
  const list = [{ kind: 'at', day: 'today', time: '13:00' }, { kind: 'at', inDays: 3, time: '09:00' }, { kind: 'after', minutes: 90 }];
  service.updatePreferences({ snoozePresets: list });
  assert.deepEqual(createTodoService({ db, now: () => NOW, actionLog: { record() {} } }).getPreferences().snoozePresets, list);
  for (const bad of [
    'soon',
    [{ kind: 'at', day: 'someday', time: '09:00' }],
    [{ kind: 'at', inDays: 31, time: '09:00' }],
    [{ kind: 'at', inDays: 1, time: '09:00' }],
    [{ kind: 'at', day: 'today', time: '24:00' }],
    [{ kind: 'after', minutes: 0 }],
    [{ kind: 'after', minutes: 60, extra: true }],
    Array.from({ length: 9 }, (_, i) => ({ kind: 'after', minutes: i + 1 })),
  ]) {
    assert.throws(() => service.updatePreferences({ autoArchiveDays: 5, snoozePresets: bad }), (error: any) => error.code === 'INVALID_PREFERENCE', JSON.stringify(bad));
  }
  // Refused whole: the other field in the same patch was not saved either.
  assert.equal(service.getPreferences().autoArchiveDays, null);
  assert.deepEqual(service.getPreferences().snoozePresets, list);
  service.updatePreferences({ snoozePresets: null });
  assert.equal(service.getPreferences().snoozePresets, null);
  // A list broken by hand in the database reads as the defaults rather than failing the board.
  db.prepare("UPDATE todo_preferences SET value_json = ? WHERE key = 'snoozePresets'").run(JSON.stringify([{ kind: 'nope' }]));
  assert.equal(service.getPreferences().snoozePresets, null);
});

test('a task can end as not doing: it finishes, says so, and does not recur', () => {
  const { service, entries } = fixture();
  const task = service.create({ title: 'Read the whole changelog', area: 'Personal' });

  const abandoned = service.abandon(task.id);
  assert.equal(abandoned.status, 'done');
  assert.equal(abandoned.outcome, 'not_doing');
  assert.equal(abandoned.completedAt, NOW);
  assert.match(entries.at(-1).summary, /not doing/i);

  // It sits with the finished work, and can be told apart from it.
  assert.deepEqual(service.list({ status: 'done' }).map(item => item.id), [task.id]);
  assert.deepEqual(service.list({ outcome: 'not_doing' }).map(item => item.id), [task.id]);
  assert.deepEqual(service.list({ outcome: 'completed' }), []);
});

test('completing normally records the completed outcome, and reopening clears it', () => {
  const { service } = fixture();
  const task = service.create({ title: 'Send the invoice', area: 'Personal' });

  assert.equal(service.complete(task.id).outcome, 'completed');
  const reopened = service.move(task.id, 'todo');
  assert.equal(reopened.outcome, null);
  assert.equal(reopened.completedAt, null);

  // Abandoning and then changing your mind leaves no trace of the abandonment.
  service.abandon(task.id);
  assert.equal(service.move(task.id, 'doing').outcome, null);
});

test('abandoning a repeating task ends the series instead of rolling it forward', () => {
  const { service } = fixture();
  const repeating = service.create({
    title: 'Weekly review', area: 'Personal', dueDate: '2026-09-11', recurrence: 'weekly',
  });

  service.abandon(repeating.id);
  assert.deepEqual(service.list({ status: 'todo' }), []);

  const kept = service.create({
    title: 'Weekly tidy', area: 'Personal', dueDate: '2026-09-11', recurrence: 'weekly',
  });
  service.complete(kept.id);
  assert.deepEqual(service.list({ status: 'todo' }).map(item => item.dueDate), ['2026-09-18']);
});

test('an outcome belongs to a finished task only', () => {
  const { service } = fixture();
  const task = service.create({ title: 'Book the flights', area: 'Personal' });

  assert.throws(
    () => service.move(task.id, 'doing', undefined, { outcome: 'not_doing' }),
    (error: any) => error.code === 'INVALID_OUTCOME',
  );
  assert.throws(
    () => service.move(task.id, 'done', undefined, { outcome: 'maybe' }),
    (error: any) => error.code === 'INVALID_OUTCOME',
  );
});

test('bulk notDoing ends a selection without claiming the work happened', () => {
  const { service } = fixture();
  const first = service.create({ title: 'Rewrite the deck', area: 'Personal' });
  const second = service.create({ title: 'Chase the quote', area: 'Personal' });

  const results = service.bulk({ ids: [first.id, second.id], operation: 'notDoing' });
  assert.deepEqual(results.map(item => [item.status, item.outcome]), [['done', 'not_doing'], ['done', 'not_doing']]);
});

test('the archive time preference only accepts a 24-hour clock', () => {
  const { service } = fixture();
  service.updatePreferences({ autoArchiveAt: '18:00' });
  assert.equal(service.getPreferences().autoArchiveAt, '18:00');
  service.updatePreferences({ autoArchiveAt: null });
  assert.equal(service.getPreferences().autoArchiveAt, null);
  for (const bad of ['6pm', '24:00', '18:60', '8:00']) {
    assert.throws(
      () => service.updatePreferences({ autoArchiveAt: bad }),
      (error: any) => error.code === 'INVALID_PREFERENCE',
      `expected ${bad} to be rejected`,
    );
  }
});

// ---- no Doing status, and GitHub issue links (issue #213) -----------------

test('doing is accepted on every service input and stored as todo', () => {
  const { db, service } = fixture();
  const created = service.create({ title: 'Started', area: 'Personal', status: 'doing' });
  assert.equal(created.status, 'todo');
  const other = service.create({ title: 'Other', area: 'Personal' });
  assert.equal(service.move(other.id, 'doing').status, 'todo');
  service.complete(other.id);
  assert.deepEqual(service.bulk({ ids: [other.id], operation: 'move', value: 'doing' }).map(todo => todo.status), ['todo']);
  assert.deepEqual(
    service.reorder({ status: 'doing', orderedIds: [other.id, created.id] }).map(todo => [todo.id, todo.position]),
    [[other.id, 0], [created.id, 1]],
  );
  const imported = service.importRecord({ title: 'Imported', area: 'Personal', status: 'doing' }, { source: 'fixture', externalId: 'doing-1' });
  assert.equal(imported.status, 'todo');
  assert.equal(db.prepare(`SELECT count(*) AS n FROM todos WHERE status = 'doing'`).get().n, 0);
  assert.throws(() => service.move(other.id, 'started'), (error: any) => error.code === 'INVALID_STATUS' && /todo or done/.test(error.message));
});

test('a doing row the store still holds (a restored export) reads as todo', () => {
  const { db, service } = fixture();
  const task = service.create({ title: 'Old', area: 'Personal' });
  const related = service.create({ title: 'Related', area: 'Personal' });
  service.linkRelated(task.id, related.id);
  db.prepare(`UPDATE todos SET status = 'doing'`).run();
  assert.equal(service.get(task.id).status, 'todo');
  assert.equal(service.get(task.id).relations[0].status, 'todo');
  assert.ok(service.list().every(todo => todo.status === 'todo'));
});

test('a GitHub link no longer owns completion: a linked task completes and reopens locally', () => {
  const { service } = fixture();
  // As the retired connector left it: a numeric issue id and an html URL.
  const task = service.create({ title: 'Imported issue', area: 'Personal' });
  service.attachExternalLink(task.id, {
    connector: 'github', externalId: '90042', externalUrl: 'https://github.com/acme/acme/issues/42',
  });
  assert.equal(service.complete(task.id).status, 'done');
  assert.equal(service.move(task.id, 'todo').status, 'todo');
  assert.deepEqual(service.get(task.id).issueLink, {
    connector: 'github', repo: 'acme/acme', number: 42, url: 'https://github.com/acme/acme/issues/42',
  });
  // A task may hold a GitHub link and still take a link from a connector that owns completion.
  service.attachExternalLink(task.id, { connector: OWNER, externalId: 'row-1' });
  assert.throws(() => service.complete(task.id), (error: any) => error.code === 'SOURCE_OWNS_COMPLETION');
});

test('as shipped, no connector owns completion or syncs: GitHub and sheet links complete here, sync state stays idle', () => {
  const { db } = fixture();
  const service = createTodoService({ db, now: () => NOW, actionLog: { record() {} } });
  const task = service.create({ title: 'Linked twice', area: 'Personal' });
  service.setIssueLink(task.id, 'https://github.com/acme/acme/issues/3');
  service.attachExternalLink(task.id, { connector: 'sheet', externalId: 'row-3' });
  db.prepare(`
    INSERT INTO sync_outbox (id, todo_id, connector, operation, payload, idempotency_key, status, created_at, updated_at)
    VALUES ('o-left', ?, 'sheet', 'update', '{}', 'k-left', 'pending', ?, ?)
  `).run(task.id, NOW, NOW);
  // The queries over empty owner and syncing sets still run (an empty IN () is valid SQLite).
  assert.equal(service.get(task.id).syncState.status, 'idle');
  assert.equal(service.complete(task.id).status, 'done');
  assert.equal(service.move(task.id, 'todo').status, 'todo');
  assert.equal(service.bulk({ ids: [task.id], operation: 'complete' })[0].status, 'done');
});

test('setIssueLink sets, replaces and clears one plain link, audits it, and allows a shared issue', () => {
  const { entries, service } = fixture();
  const one = service.create({ title: 'One', area: 'Personal' });
  const two = service.create({ title: 'Two', area: 'Personal' });
  service.attachExternalLink(one.id, { connector: 'github', externalId: '1', externalUrl: 'https://github.com/acme/acme/issues/1' });

  const linked = service.setIssueLink(one.id, 'https://github.com/acme/acme/issues/42?x=1#c');
  assert.deepEqual(linked.issueLink, { connector: 'github', repo: 'acme/acme', number: 42, url: 'https://github.com/acme/acme/issues/42' });
  assert.equal(linked.externalLinks.length, 1, 'the connector-era link is replaced');
  assert.equal(linked.syncState.status, 'idle');
  assert.equal(entries.at(-1).action, 'todo.issue-link.set');

  assert.equal(service.setIssueLink(two.id, 'https://github.com/acme/acme/issues/42').issueLink.number, 42, 'two tasks may link one issue');
  assert.throws(() => service.setIssueLink(one.id, 'https://github.com/acme/acme/pull/3'), (error: any) => error.code === 'INVALID_ISSUE_LINK');
  assert.equal(service.get(one.id).issueLink.number, 42);

  assert.equal(service.setIssueLink(one.id, null).issueLink, null);
  assert.deepEqual(service.get(one.id).externalLinks, []);
  assert.equal(entries.at(-1).action, 'todo.issue-link.clear');
  assert.throws(() => service.setIssueLink('missing', null), (error: any) => error.code === 'TODO_NOT_FOUND');
});

test('issueLinks lists each linked issue once, only from tasks still on the board, newest first', () => {
  const { db, service } = fixture();
  let minute = 0;
  const make = (title, url) => {
    const t = service.create({ title, area: 'Personal' });
    service.setIssueLink(t.id, url);
    db.prepare('UPDATE todos SET updated_at = ? WHERE id = ?').run(`2026-09-11T12:${String(minute++).padStart(2, '0')}:00.000Z`, t.id);
    return t;
  };
  make('a', 'https://github.com/acme/acme/issues/2');
  make('b', 'https://github.com/acme/acme/issues/1');
  make('c', 'https://github.com/acme/acme/issues/2');
  service.archive(make('archived', 'https://github.com/acme/acme/issues/3').id);
  service.softDelete(make('deleted', 'https://github.com/acme/acme/issues/4').id);
  assert.deepEqual(service.issueLinks().map(link => link.key), ['acme/acme#2', 'acme/acme#1']);
  assert.deepEqual(service.issueLinks({ limit: 1 }).map(link => link.key), ['acme/acme#2']);
  assert.deepEqual(Object.keys(service.issueLinks()[0]).sort(), ['connector', 'key', 'number', 'repo', 'url']);
});

test('counts says how many tasks are archived and deleted without listing them', () => {
  const { service } = fixture();
  assert.deepEqual(service.counts(), { archived: 0, deleted: 0 });
  const [a, , , d] = ['a', 'b', 'c', 'd'].map(title => service.create({ title, area: 'Personal' }).id);
  service.archive(a);
  service.softDelete(d);
  service.archive(d);
  assert.deepEqual(service.counts(), { archived: 1, deleted: 1 });
});

// ---- a part of the due day (dueWhen) ------------------------------------

test('dueWhen is a part of the due day: kept on a date change, cleared with the date, refused alone', () => {
  const { service } = fixture();
  const task = service.create({ title: 'Call the bank', dueDate: '2026-09-12', dueWhen: 'Morning' });
  assert.equal(task.dueWhen, 'morning');

  // Moving the date keeps the part of the day; changing only the part keeps the date.
  assert.equal(service.update(task.id, { dueDate: '2026-09-14' }).dueWhen, 'morning');
  const night = service.update(task.id, { dueWhen: 'night' });
  assert.deepEqual([night.dueDate, night.dueWhen], ['2026-09-14', 'night']);
  assert.equal(service.update(task.id, { dueWhen: null }).dueWhen, null);
  service.update(task.id, { dueWhen: 'midday' });

  // Clearing the date clears it, rather than leaving a part of no day.
  const cleared = service.update(task.id, { dueDate: null });
  assert.deepEqual([cleared.dueDate, cleared.dueWhen], [null, null]);

  assert.throws(() => service.update(task.id, { dueWhen: 'night' }), { code: 'DUE_WHEN_REQUIRES_DUE_DATE' });
  assert.throws(() => service.create({ title: 'No date', dueWhen: 'morning' }), { code: 'DUE_WHEN_REQUIRES_DUE_DATE' });
  assert.throws(() => service.update(task.id, { dueDate: '2026-09-14', dueWhen: 'evening' }), { code: 'INVALID_DUE_WHEN' });
  assert.throws(() => service.update(task.id, { dueDate: '2026-09-14', dueWhen: 3 }), { code: 'INVALID_DUE_WHEN' });
  assert.equal(service.get(task.id).dueDate, null, 'a refused patch changes nothing');
});

test('a repeating task rolls to the same part of its next day, and due order goes morning, midday, night, any time', () => {
  const { db, service } = fixture();
  const task = service.create({ title: 'Take the pills', dueDate: '2026-09-11', dueWhen: 'night', recurrence: 'daily' });
  service.complete(task.id);
  const next = seriesRows(db, 'Take the pills').find(row => row.status === 'todo');
  assert.equal(service.get(next.id).dueWhen, 'night');

  for (const [title, dueWhen] of [['Any', null], ['Night', 'night'], ['Morning', 'morning'], ['Midday', 'midday']]) {
    service.create({ title, dueDate: '2026-09-20', dueWhen });
  }
  assert.deepEqual(
    service.list({ status: 'todo', sort: 'due' }).filter(item => item.dueDate === '2026-09-20').map(item => item.title),
    ['Morning', 'Midday', 'Night', 'Any'],
  );
});

test('housekeeping writes one log line when it changed something and none when it did not', () => {
  const { entries, service } = fixture();
  const logged = action => entries.filter(entry => entry.action === action).map(entry => entry.summary);
  const cutoff = '2026-09-01T00:00:00.000Z';

  assert.equal(service.archiveCompleted({ olderThan: cutoff }), 0);
  assert.equal(service.purgeDeletedAfterBackup({ olderThan: cutoff }), 0);
  assert.deepEqual(entries, []);

  for (const externalId of ['a', 'b']) {
    service.importRecord({ title: `Done ${externalId}`, area: 'Personal', status: 'done', completedAt: '2026-08-01T12:00:00.000Z' }, { source: 'fixture', externalId });
  }
  service.importRecord({ title: 'Binned', area: 'Personal', deletedAt: '2026-08-01T12:00:00.000Z' }, { source: 'fixture', externalId: 'c' });
  entries.length = 0;
  assert.equal(service.archiveCompleted({ olderThan: cutoff }), 2);
  assert.equal(service.archiveCompleted({ olderThan: cutoff }), 0);
  assert.equal(service.purgeDeletedAfterBackup({ olderThan: cutoff }), 1);
  assert.equal(service.purgeDeletedAfterBackup({ olderThan: cutoff }), 0);
  assert.equal(entries.length, 2);
  assert.deepEqual(logged(entries[0].action), ['Archived 2 completed todos']);
  assert.deepEqual(logged(entries[1].action), ['Purged 1 deleted todo after backup']);
  // Activity folds repeats of the first by the name written here, and never a purge.
  assert.deepEqual(entries.map(entry => canFold({ status: 'ok', ...entry })), [true, false]);
});
