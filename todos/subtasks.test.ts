// Sub-tasks (migration 015): a task under one other task, one level deep, filed with
// its parent, finished, archived and binned with it, and the follow-up that wraps a
// plain task under a new parent.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

import { createTodoCommands } from './commands.ts';
import { closeTodoDatabase, openTodoDatabase } from './db.ts';
import { createTodoHttpHandler } from './http.ts';
import * as migration015 from './migrations/015-parent.ts';
import { createTodoService } from './service.ts';

const NOW = '2026-12-10T12:00:00.000Z';
const LATER = '2026-12-10T13:00:00.000Z';
const cleanups = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); });

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'totem-subtasks-'));
  const db = openTodoDatabase({ file: join(directory, 'todos.db'), now: () => NOW });
  let sequence = 0;
  let clock = NOW;
  const audit = [];
  const service = createTodoService({
    db,
    now: () => clock,
    makeId: () => `t-${++sequence}`,
    actionLog: { record(entry) { audit.push(entry); } },
    folderExists: id => ['north', 'gizmo'].includes(id),
  });
  const commands = createTodoCommands({ service, maintenance: { purgeDeleted() {} } });
  cleanups.push(() => { closeTodoDatabase(db); rmSync(directory, { recursive: true, force: true }); });
  return { db, service, commands, audit, tick: (at) => { clock = at; } };
}

test('migration 015 adds parent_id with its index, and runs twice harmlessly', () => {
  const { db } = fixture();
  migration015.migrate(db);
  const columns = db.prepare('PRAGMA table_info(todos)').all().map(({ name }) => name);
  assert.equal(columns.filter(name => name === 'parent_id').length, 1);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'todos_parent_id'").get());
});

test('a sub-task is filed with its parent and the parent counts it', () => {
  const { service } = fixture();
  const parent = service.create({ title: 'Auth rework', folderId: 'north' });
  const child = service.create({ title: 'Fix token refresh', parentId: parent.id, folderId: 'gizmo' });
  assert.equal(child.parentId, parent.id);
  assert.equal(child.folderId, 'north', 'the parent\'s folder wins');
  assert.deepEqual(service.get(parent.id).subtasks, { total: 1, done: 0 });
  assert.equal(child.subtasks, null);

  service.complete(child.id);
  assert.deepEqual(service.get(parent.id).subtasks, { total: 1, done: 1 });
  assert.equal(service.get(parent.id).status, 'todo', 'a parent is finished by hand');
});

test('sub-tasks go one level deep', () => {
  const { service } = fixture();
  const parent = service.create({ title: 'Parent' });
  const child = service.create({ title: 'Child', parentId: parent.id });
  const loner = service.create({ title: 'Loner' });
  assert.throws(() => service.create({ title: 'Grandchild', parentId: child.id }), { code: 'SUBTASK_DEPTH' });
  assert.throws(() => service.update(parent.id, { parentId: loner.id }), { code: 'SUBTASK_DEPTH' });
  assert.throws(() => service.update(loner.id, { parentId: loner.id }), { code: 'INVALID_PARENT' });
  assert.throws(() => service.create({ title: 'x', parentId: 'nope' }), { code: 'UNKNOWN_PARENT' });
  service.softDelete(loner.id);
  assert.throws(() => service.create({ title: 'x', parentId: loner.id }), { code: 'UNKNOWN_PARENT' });
  // Taken out from under its parent, it is a task of its own again.
  assert.equal(service.update(child.id, { parentId: null }).parentId, null);
  assert.equal(service.get(parent.id).subtasks, null);
});

test('moving a parent moves its sub-tasks; a sub-task is not moved on its own', () => {
  const { service } = fixture();
  const parent = service.create({ title: 'Parent', folderId: 'north' });
  const child = service.create({ title: 'Child', parentId: parent.id });
  service.update(parent.id, { folderId: 'gizmo' });
  assert.equal(service.get(child.id).folderId, 'gizmo');
  assert.throws(() => service.update(child.id, { folderId: 'north' }), { code: 'SUBTASK_FOLDER' });
  // Its own folder again is no move, and a title change keeps it where it is.
  assert.equal(service.update(child.id, { folderId: 'gizmo', title: 'Renamed' }).title, 'Renamed');
  // Put under another task, it goes to that task's folder.
  const other = service.create({ title: 'Other', folderId: 'north' });
  assert.equal(service.update(child.id, { parentId: other.id }).folderId, 'north');
});

test('finishing a parent finishes its open sub-tasks the same way, without rolling repeats', () => {
  const { service, db } = fixture();
  const parent = service.create({ title: 'Parent' });
  const a = service.create({ title: 'A', parentId: parent.id });
  const b = service.create({ title: 'B', parentId: parent.id, dueDate: '2026-12-10', recurrence: 'daily' });
  service.abandon(parent.id);
  assert.equal(service.get(a.id).outcome, 'not_doing');
  assert.equal(service.get(b.id).status, 'done');
  assert.equal(db.prepare('SELECT count(*) AS n FROM todos').get().n, 3, 'the repeating sub-task did not roll');

  // A sub-task reopened brings its parent back; the other stays done.
  service.move(a.id, 'todo');
  assert.equal(service.get(parent.id).status, 'todo');
  assert.equal(service.get(parent.id).outcome, null);
  assert.equal(service.get(b.id).status, 'done');
});

test('a repeating sub-task finished on its own rolls under the same parent', () => {
  const { service } = fixture();
  const parent = service.create({ title: 'Parent' });
  const daily = service.create({ title: 'Standup', parentId: parent.id, dueDate: '2026-12-10', recurrence: 'daily' });
  service.complete(daily.id);
  const next = service.list({}).find(t => t.title === 'Standup' && t.status === 'todo');
  assert.equal(next.parentId, parent.id);
});

test('archive and bin take a parent\'s sub-tasks along and bring back only those', () => {
  const { service, tick } = fixture();
  const parent = service.create({ title: 'Parent' });
  const a = service.create({ title: 'A', parentId: parent.id });
  const b = service.create({ title: 'B', parentId: parent.id });
  service.softDelete(b.id);
  tick(LATER);
  service.softDelete(parent.id);
  assert.ok(service.get(a.id).deletedAt);
  service.restore(parent.id);
  assert.equal(service.get(a.id).deletedAt, null);
  assert.ok(service.get(b.id).deletedAt, 'binned on its own before, it stays binned');

  service.archive(parent.id);
  assert.ok(service.get(a.id).archivedAt);
  service.unarchive(parent.id);
  assert.equal(service.get(a.id).archivedAt, null);
});

test('a sub-task restored after its parent was binned comes back on its own', () => {
  const { service } = fixture();
  const parent = service.create({ title: 'Parent' });
  const child = service.create({ title: 'Child', parentId: parent.id });
  service.softDelete(child.id);
  service.softDelete(parent.id);
  const back = service.restore(child.id);
  assert.equal(back.parentId, null);
});

test('the archive sweep leaves a finished sub-task beside its open parent', () => {
  const { service, tick } = fixture();
  const parent = service.create({ title: 'Parent' });
  const child = service.create({ title: 'Child', parentId: parent.id });
  const loner = service.create({ title: 'Loner' });
  service.complete(child.id);
  service.complete(loner.id);
  tick(LATER);
  assert.equal(service.archiveCompleted({ olderThan: LATER }), 1);
  assert.equal(service.get(child.id).archivedAt, null);
  assert.ok(service.get(loner.id).archivedAt);
});

test('a follow-up wraps a plain task under a new parent, checks it off, and adds the follow-up', () => {
  const { service, audit } = fixture();
  const original = service.create({ title: 'Set up auth', folderId: 'north', priority: 3, position: 7 });
  const before = audit.length;
  const result = service.followUp(original.id, { title: 'Fix token refresh', dueDate: '2026-12-11', priority: 4, completeOriginal: true });
  assert.equal(result.wrapped, true);
  assert.equal(result.parent.title, 'Set up auth', 'named after the task until renamed');
  assert.equal(result.parent.folderId, 'north');
  assert.equal(result.parent.position, 7);
  assert.equal(result.parent.parentId, null);
  assert.equal(result.original.parentId, result.parent.id);
  assert.equal(result.original.status, 'done');
  assert.equal(result.task.parentId, result.parent.id);
  assert.equal(result.task.folderId, 'north');
  assert.equal(result.task.dueDate, '2026-12-11');
  assert.equal(result.task.priority, 4);
  assert.deepEqual(result.parent.subtasks, { total: 2, done: 1 });
  assert.equal(audit.length - before, 1, 'one audit line for the whole follow-up');
  assert.equal(audit.at(-1).action, 'todo.follow-up');
});

test('a follow-up from a sub-task lands beside it; from a parent, under it', () => {
  const { service } = fixture();
  const first = service.followUp(service.create({ title: 'One' }).id, { title: 'Two', parentTitle: 'Project' });
  assert.equal(first.parent.title, 'Project');
  assert.equal(first.original.status, 'todo', 'left open unless asked');
  const second = service.followUp(first.task.id, { title: 'Three' });
  assert.equal(second.wrapped, false);
  assert.equal(second.parent.id, first.parent.id);
  const third = service.followUp(first.parent.id, { title: 'Four', completeOriginal: true });
  assert.equal(third.wrapped, false);
  assert.equal(third.parent.id, first.parent.id);
  assert.equal(third.parent.status, 'todo', 'the parent is never checked off by a follow-up');
  assert.deepEqual(third.parent.subtasks, { total: 4, done: 0 });
});

test('a follow-up is refused whole when the new task is not valid', () => {
  const { service, db } = fixture();
  const original = service.create({ title: 'Set up auth' });
  assert.throws(() => service.followUp(original.id, { title: '' }), { code: 'INVALID_TODO_FIELD' });
  assert.throws(() => service.followUp(original.id, { title: 'x', dueWhen: 'morning' }), { code: 'DUE_WHEN_REQUIRES_DUE_DATE' });
  assert.equal(db.prepare('SELECT count(*) AS n FROM todos').get().n, 1);
  assert.equal(service.get(original.id).parentId, null);
});

test('POST /api/todos/:id/follow-up answers the family and tells the bridge', async () => {
  const { service, commands } = fixture();
  const told = [];
  const handler = createTodoHttpHandler({ service, commands, onFollowUp: (r) => told.push(r) });
  const original = service.create({ title: 'Set up auth' });
  const body = JSON.stringify({ content: 'Fix token refresh', dueDate: '2026-12-11', completeOriginal: true, parentId: 'ignored' });
  const req: any = (async function* () { yield Buffer.from(body); })();
  req.method = 'POST';
  req.url = `/api/todos/${original.id}/follow-up`;
  req.headers = { 'content-length': String(body.length) };
  let status = 0;
  let out = '';
  const res: any = { writeHead(s) { status = s; }, end(b) { out = b; } };
  assert.equal(await handler(req, res, undefined), true);
  assert.equal(status, 200);
  const result = JSON.parse(out);
  assert.equal(result.wrapped, true);
  assert.equal(result.task.title, 'Fix token refresh');
  assert.equal(result.task.parentId, result.parent.id);
  assert.equal(result.original.status, 'done');
  assert.equal(told.length, 1);
  assert.equal(told[0].parent.id, result.parent.id);
  assert.equal(told[0].parentTitle, null);
});

test('an open sub-task brings back a finished or archived parent', () => {
  const { service, tick } = fixture();
  const parent = service.create({ title: 'Auth rework' });
  const first = service.create({ title: 'Fix token refresh', parentId: parent.id });
  service.complete(parent.id);
  assert.equal(service.get(first.id).status, 'done');

  service.create({ title: 'Rotate keys', parentId: parent.id });
  assert.equal(service.get(parent.id).status, 'todo', 'adding a part reopens it');

  service.complete(parent.id);
  service.archive(parent.id);
  const loose = service.create({ title: 'Audit sessions' });
  tick(LATER);
  service.update(loose.id, { parentId: parent.id });
  const back = service.get(parent.id);
  assert.equal(back.status, 'todo', 'putting an open task under it reopens it');
  assert.equal(back.archivedAt, null, 'and takes it out of the archive');

  service.complete(parent.id);
  const followed = service.followUp(parent.id, { title: 'Write it up' });
  assert.equal(followed.parent.id, parent.id);
  assert.equal(followed.parent.status, 'todo', 'a follow-up under it reopens it');
});

test('reopening a parent brings back only the parts finished with it', () => {
  const { service, tick } = fixture();
  const parent = service.create({ title: 'Auth rework' });
  const early = service.create({ title: 'Fix token refresh', parentId: parent.id });
  const late = service.create({ title: 'Rotate keys', parentId: parent.id });
  service.complete(early.id);
  tick(LATER);
  service.complete(parent.id);
  assert.equal(service.get(late.id).status, 'done');

  service.move(parent.id, 'todo');
  assert.equal(service.get(late.id).status, 'todo', 'finished with the parent, so back with it');
  assert.equal(service.get(early.id).status, 'done', 'checked off on its own before, so it stays done');
});

test('bulk operations treat a family as the single calls do', () => {
  const { service, db } = fixture();
  const parent = service.create({ title: 'Auth rework' });
  const child = service.create({ title: 'Check sessions', parentId: parent.id, dueDate: '2026-12-10', recurrence: 'daily' });
  service.bulk({ ids: [parent.id, child.id], operation: 'complete' });
  assert.equal(service.get(child.id).status, 'done');
  assert.equal(db.prepare('SELECT count(*) AS n FROM todos').get().n, 2, 'the parent finished it, so it does not roll');

  service.bulk({ ids: [parent.id], operation: 'delete' });
  assert.ok(service.get(child.id).deletedAt, 'its sub-task goes to the bin with it');
  service.bulk({ ids: [parent.id], operation: 'restore' });
  assert.equal(service.get(child.id).deletedAt, null, 'and comes back with it');

  service.bulk({ ids: [parent.id], operation: 'archive' });
  assert.ok(service.get(child.id).archivedAt);
  service.bulk({ ids: [parent.id], operation: 'unarchive' });
  assert.equal(service.get(child.id).archivedAt, null);
});

test('binning a parent twice keeps its first time, so restoring it brings its sub-tasks back', () => {
  const { service, tick } = fixture();
  const parent = service.create({ title: 'Auth rework' });
  const child = service.create({ title: 'Fix token refresh', parentId: parent.id });
  service.softDelete(parent.id);
  tick(LATER);
  service.softDelete(parent.id);
  assert.equal(service.get(parent.id).deletedAt, NOW);
  service.restore(parent.id);
  assert.equal(service.get(child.id).deletedAt, null);
});

test('a sub-task whose parent is in the bin can be refiled on its own', () => {
  const { service } = fixture();
  const parent = service.create({ title: 'Auth rework', folderId: 'north' });
  const child = service.create({ title: 'Fix token refresh', parentId: parent.id });
  service.softDelete(child.id);
  service.softDelete(parent.id);
  service.restore(child.id);
  assert.equal(service.get(child.id).parentId, null);
  assert.equal(service.update(child.id, { folderId: 'gizmo' }).folderId, 'gizmo');
});

test('an import naming an unknown parent is refused', () => {
  const { service } = fixture();
  assert.throws(
    () => service.importRecord({ title: 'Orphan', parentId: 'nope' }, { source: 'test', externalId: '1' }),
    { code: 'UNKNOWN_PARENT' },
  );
});

test('a follow-up that checks the task off says so in the log', () => {
  const { service, audit } = fixture();
  const original = service.create({ title: 'Set up auth' });
  service.followUp(original.id, { title: 'Fix token refresh', completeOriginal: true });
  assert.match(audit.at(-1).summary, /checked off "Set up auth"/);
});

test('POST /api/todos/:id/follow-up refuses a body that is not an object', async () => {
  const { service, commands } = fixture();
  const handler = createTodoHttpHandler({ service, commands });
  const original = service.create({ title: 'Set up auth' });
  const body = '[1]';
  const req: any = (async function* () { yield Buffer.from(body); })();
  req.method = 'POST';
  req.url = `/api/todos/${original.id}/follow-up`;
  req.headers = { 'content-length': String(body.length) };
  let status = 0;
  await handler(req, { writeHead(s) { status = s; }, end() {} } as any, undefined);
  assert.equal(status, 400);
});

test('bulk operations do the same whatever order the ids come in', () => {
  const { service, db } = fixture();
  const parent = service.create({ title: 'Auth rework' });
  const child = service.create({ title: 'Check sessions', parentId: parent.id, dueDate: '2026-12-10', recurrence: 'daily' });
  const sibling = service.create({ title: 'Rotate keys', parentId: parent.id });
  service.bulk({ ids: [child.id, parent.id], operation: 'complete' });
  assert.equal(db.prepare('SELECT count(*) AS n FROM todos').get().n, 3, 'the parent finished the repeat, so it does not roll');

  service.bulk({ ids: [child.id, parent.id], operation: 'move', value: 'todo' });
  assert.equal(service.get(sibling.id).status, 'todo', 'the part neither named came back with its parent');

  service.bulk({ ids: [child.id, parent.id], operation: 'delete' });
  service.bulk({ ids: [child.id, parent.id], operation: 'restore' });
  assert.equal(service.get(child.id).parentId, parent.id, 'restored before its parent, it was not cut loose');
  assert.equal(service.get(sibling.id).deletedAt, null);

  service.bulk({ ids: [parent.id], operation: 'archive' });
  service.bulk({ ids: [child.id, parent.id], operation: 'unarchive' });
  assert.equal(service.get(sibling.id).archivedAt, null, 'the part neither named came out with its parent');
});

test('a parent brought out of the archive brings its parts with it', () => {
  const { service } = fixture();
  const original = service.create({ title: 'Set up auth' });
  const first = service.followUp(original.id, { title: 'Fix token refresh' });
  service.archive(first.parent.id);
  assert.ok(service.get(original.id).archivedAt);
  service.followUp(original.id, { title: 'Rotate keys' });
  assert.equal(service.get(first.parent.id).archivedAt, null);
  assert.equal(service.get(original.id).archivedAt, null, 'the open part archived with it is back too');
});

test('the archive sweep takes a family together, never a part alone', () => {
  const { service, tick } = fixture();
  const parent = service.create({ title: 'Auth rework' });
  const child = service.create({ title: 'Fix token refresh', parentId: parent.id });
  service.complete(child.id);
  tick(LATER);
  service.complete(parent.id);
  service.archiveCompleted({ olderThan: '2026-12-10T12:30:00.000Z' });
  assert.equal(service.get(child.id).archivedAt, null, 'its parent is still on the list');
  tick('2026-12-11T12:00:00.000Z');
  service.archiveCompleted({ olderThan: '2026-12-11T00:00:00.000Z' });
  assert.equal(service.get(child.id).archivedAt, service.get(parent.id).archivedAt);
  service.unarchive(parent.id);
  assert.equal(service.get(child.id).archivedAt, null);
});

test('a follow-up is listed after the task it came out of', () => {
  const { service } = fixture();
  const original = service.create({ title: 'Set up auth', position: 7 });
  const { parent, task } = service.followUp(original.id, { title: 'Fix token refresh' });
  assert.deepEqual(service.subtasks(parent.id).map(t => t.id), [original.id, task.id]);
});

test('new sub-tasks and follow-ups go after the parts already there', () => {
  const { service } = fixture();
  const parent = service.create({ title: 'Auth rework' });
  const a = service.create({ title: 'A', parentId: parent.id });
  const b = service.create({ title: 'B', parentId: parent.id });
  const c = service.followUp(a.id, { title: 'C' }).task;
  assert.deepEqual([a, b, c].map(t => service.get(t.id).position), [0, 1, 2]);
});

test('archiving a parent leaves a binned part in the bin, so restoring it brings it back', () => {
  const { service } = fixture();
  const parent = service.create({ title: 'Auth rework' });
  const child = service.create({ title: 'Fix token refresh', parentId: parent.id });
  service.softDelete(child.id);
  service.archive(parent.id);
  assert.equal(service.get(child.id).archivedAt, null);
  service.restore(child.id);
  const back = service.get(child.id);
  assert.equal(back.deletedAt, null);
  assert.equal(back.archivedAt, null);
});

test('a parent unarchived with a part reopened meanwhile is open again', () => {
  const { service } = fixture();
  const parent = service.create({ title: 'Auth rework' });
  const child = service.create({ title: 'Fix token refresh', parentId: parent.id });
  service.complete(parent.id);
  service.archive(parent.id);
  service.move(child.id, 'todo');
  service.unarchive(parent.id);
  assert.equal(service.get(parent.id).status, 'todo');
});

test('the archive sweep counts the parts it archived with their parents', () => {
  const { service, tick } = fixture();
  const parent = service.create({ title: 'Auth rework' });
  service.create({ title: 'Fix token refresh', parentId: parent.id });
  service.complete(parent.id);
  tick('2026-12-11T12:00:00.000Z');
  const loose = service.create({ title: 'Already archived' });
  service.archive(loose.id); // the same moment as the sweep below: not counted by it
  assert.equal(service.archiveCompleted({ olderThan: '2026-12-11T00:00:00.000Z' }), 2);
});

test('a part binned and restored keeps its place after a later follow-up', () => {
  const { service } = fixture();
  const parent = service.create({ title: 'Auth rework' });
  const a = service.create({ title: 'A', parentId: parent.id });
  const b = service.create({ title: 'B', parentId: parent.id });
  service.softDelete(b.id);
  const c = service.followUp(a.id, { title: 'C' }).task;
  service.restore(b.id);
  assert.deepEqual(service.subtasks(parent.id).map(t => t.title), ['A', 'B', 'C']);
  assert.notEqual(service.get(b.id).position, service.get(c.id).position);
});
