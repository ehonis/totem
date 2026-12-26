import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

import { Gateway } from '../mcp-gateway.ts';
import { createTodoCommands } from './commands.ts';
import { closeTodoDatabase, openTodoDatabase } from './db.ts';
import { createTodoMcpClient, createTodoMcpTools } from './mcp.ts';
import { tasks } from '../mcp/registry/tasks.ts';
import { createTodoService } from './service.ts';
import { seedVentureTags } from './test-support.ts';

const NOW = '2026-09-11T12:00:00.000Z';
const cleanups = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'totem-todo-mcp-'));
  const db = openTodoDatabase({ file: join(directory, 'todos.db'), now: () => NOW });
  seedVentureTags(db);
  let sequence = 0;
  const audit = [];
  const service = createTodoService({
    db,
    now: () => NOW,
    makeId: () => `mcp-${++sequence}`,
    actionLog: { record(entry) { audit.push(entry); } },
  });
  const commands = createTodoCommands({
    service,
    maintenance: { async purgeDeleted() { return { purged: 0 }; } },
  });
  const tools = createTodoMcpTools({ service, commands, fetchedAt: () => NOW });
  cleanups.push(() => {
    closeTodoDatabase(db);
    rmSync(directory, { recursive: true, force: true });
  });
  return { service, commands, tools, audit };
}

test('MCP refuses every syncTarget but local, on create and update, before anything changes', async () => {
  const { tools, service } = fixture();
  const created = await tools.totem_tasks_create({ title: 'Share later' });
  const before = service.get(created.todo.id);
  for (const [syncTarget, code] of [
    ['github', 'GITHUB_SHARING_REMOVED'], ['GitHub', 'GITHUB_SHARING_REMOVED'],
    ['sheet', 'SHEET_SHARING_REMOVED'], ['bogus', 'INVALID_SYNC_TARGET'],
  ]) {
    const refused = (error: any) => error.code === code && error.status === 400;
    await assert.rejects(tools.totem_tasks_create({ content: 'Initech launch', syncTarget }), refused, syncTarget);
    // Fields, a completion and a refused share in one call: the refusal comes first,
    // so nothing is renamed or completed behind the error.
    for (const input of [
      { syncTarget },
      { title: 'Renamed', syncTarget },
      { title: 'Renamed', complete: true, syncTarget },
      { description: 'changed', status: 'done', priority: 4, syncTarget },
      { notDoing: true, syncTarget },
    ]) {
      await assert.rejects(tools.totem_tasks_update({ id: created.todo.id, ...input }), refused, JSON.stringify(input));
    }
  }
  assert.deepEqual(service.get(created.todo.id), before);
  assert.deepEqual(service.list().map(todo => todo.title), ['Share later']);
});

test('the retired task fields are gone from the schemas and the answers, and refused by name', async () => {
  const { service, tools } = fixture();
  const old = service.create({ title: 'Initech launch', area: 'Ventures', ventureTag: 'Initech' });
  const retired = ['area', 'ventureTag', 'projectId', 'project'];
  for (const tool of tasks.tools) {
    for (const field of retired) assert.equal(field in tool.inputSchema.properties, false, `${tool.name} ${field}`);
    assert.doesNotMatch(JSON.stringify(tool.inputSchema), /"doing|venture/i, tool.name);
  }
  const [todo] = (await tools.totem_tasks_list({})).todos;
  for (const field of retired) assert.equal(field in todo, false, field);
  assert.deepEqual(Object.keys(await tools.totem_tasks_list_folders()).sort(), ['fetchedAt', 'folders']);

  const gone = (pattern: RegExp) => (error: any) => error.code === 'RETIRED_FIELD' && pattern.test(error.message);
  for (const input of [{ area: 'Personal' }, { ventureTag: 'Initech' }, { projectId: 'personal' }]) {
    await assert.rejects(tools.totem_tasks_list(input), gone(/folder/));
    await assert.rejects(tools.totem_tasks_create({ title: 'New', ...input }), gone(/folder/));
    await assert.rejects(tools.totem_tasks_update({ id: old.id, title: 'Renamed', ...input }), gone(/folder/));
  }
  for (const call of [tools.totem_tasks_list({ status: 'doing' }), tools.totem_tasks_create({ title: 'New', status: 'doing' }), tools.totem_tasks_update({ id: old.id, status: 'doing' })]) {
    await assert.rejects(call, gone(/open \(todo\) or done/));
  }
  // Nothing was written, and what the owner's older tasks hold is left as it was.
  assert.deepEqual(service.list().map(t => [t.title, t.area, t.ventureTag]), [['Initech launch', 'Ventures', 'Initech']]);
});

test('MCP legacy reads and writes preserve keys, tags, and complete-only task results', async () => {
  const { service, tools } = fixture();
  const doing = service.create({ title: 'Already moving', status: 'doing', area: 'Personal', tags: ['focus'] });
  const created = await tools.totem_tasks_create({
    content: 'Legacy create', due: '2026-09-12T16:30:00-04:00', labels: ['home'],
  });
  assert.deepEqual(Object.keys(created).sort(), ['fetchedAt', 'ok', 'todo']);
  assert.equal(created.todo.content, 'Legacy create');
  assert.equal(created.todo.title, 'Legacy create');
  assert.equal(created.todo.due, '2026-09-12');
  assert.equal(created.todo.dueDate, '2026-09-12');
  assert.deepEqual(created.todo.labels, ['home']);
  assert.deepEqual(created.todo.tags.map(tag => tag.name), ['home']);
  assert.equal(created.todo.status, 'todo');
  assert.equal(created.todo.source, 'local');

  const read = await tools.totem_tasks_list({ includeCompleted: true, days: 14 });
  assert.deepEqual(Object.keys(read).sort(), [
    'completed', 'completedCount', 'completedWindowDays', 'count', 'fetchedAt', 'todos',
  ]);
  assert.deepEqual(new Set(read.todos.map(todo => todo.id)), new Set([doing.id, created.todo.id]));
  assert.deepEqual(read.todos.find(todo => todo.id === doing.id).labels, ['focus']);

  const completed = await tools.totem_tasks_update({ id: created.todo.id, complete: true });
  assert.deepEqual(Object.keys(completed).sort(), ['completed', 'fetchedAt', 'ok', 'todo', 'updated']);
  assert.equal(completed.completed, true);
  assert.equal(completed.updated, false);
  assert.equal(completed.todo.id, created.todo.id);
  assert.equal(service.get(created.todo.id).status, 'done');
});

test('MCP supports canonical aliases, field updates, combined completion, and archived completion reads', async () => {
  const { commands, service, tools } = fixture();
  const created = await tools.totem_tasks_create({
    title: 'Canonical', dueDate: '2026-09-13', tags: ['Initech', 'Launch'],
    priority: 4,
  });
  assert.deepEqual(created.todo.labels, ['Initech', 'Launch']);
  assert.deepEqual(created.todo.tags.map(tag => tag.name), ['Initech', 'Launch']);
  const updated = await tools.totem_tasks_update({
    id: created.todo.id, title: 'Canonical renamed', tags: ['Launch'], status: 'done',
  });
  assert.equal(updated.updated, true);
  assert.equal(updated.completed, true);
  assert.equal(updated.todo.content, 'Canonical renamed');
  assert.deepEqual(updated.todo.labels, ['Launch']);
  await commands.archive(created.todo.id, { actor: 'test' });

  const read = await tools.totem_tasks_list({ includeCompleted: true, days: 14 });
  assert.equal(read.completedCount, 1);
  assert.equal(read.completed[0].id, created.todo.id);
  assert.equal(read.completed[0].completedAt, NOW);
  assert.equal(service.get(created.todo.id).archivedAt, NOW);
});

test('read filters and create status are honored', async () => {
  const { service, tools } = fixture();
  assert.equal((await tools.totem_tasks_create({ title: 'Open', status: 'todo' })).todo.status, 'todo');
  service.create({ title: 'Older', status: 'doing', area: 'Personal' });
  assert.deepEqual((await tools.totem_tasks_list({ status: 'todo', source: 'local' })).todos.map(todo => todo.content).sort(), ['Older', 'Open']);
  await assert.rejects(tools.totem_tasks_list({ status: 'started' }), (error: any) => error.code === 'INVALID_STATUS');
});

test('update with status todo reopens a done task and leaves an open one alone', async () => {
  const { audit, service, tools } = fixture();
  const open = service.create({ title: 'Open', area: 'Personal' });
  const before = audit.length;
  const unchanged = await tools.totem_tasks_update({ id: open.id, status: 'todo' });
  assert.equal(unchanged.updated, false);
  assert.equal(audit.length, before, 'no move is written');
  const done = service.create({ title: 'Done', area: 'Personal' });
  service.complete(done.id);
  assert.equal((await tools.totem_tasks_update({ id: done.id, status: 'todo' })).todo.status, 'todo');
});

test('the MCP schema offers no share target', async () => {
  const schema = tasks.tools.find(tool => tool.name === 'totem_tasks_create').inputSchema.properties;
  assert.deepEqual((schema as any).syncTarget.enum, ['local']);
});

test('alias conflicts and invalid sync targets fail before mutations', async () => {
  const { service, tools } = fixture();
  await assert.rejects(
    tools.totem_tasks_create({ content: 'one', title: 'two' }),
    (error: any) => error.code === 'ALIAS_CONFLICT',
  );
  await assert.rejects(
    tools.totem_tasks_create({ title: 'bad target', syncTarget: 'todoist' }),
    (error: any) => error.code === 'INVALID_SYNC_TARGET',
  );
  const todo = service.create({ title: 'Status conflict', area: 'Personal' });
  await assert.rejects(
    tools.totem_tasks_update({ id: todo.id, complete: true, status: 'todo' }),
    (error: any) => error.code === 'ALIAS_CONFLICT',
  );
  assert.equal(service.list({ includeArchived: true }).length, 1);
});

test('dueString-only create, due clearing, and same-value aliases are accepted', async () => {
  const { service, tools } = fixture();
  const created = await tools.totem_tasks_create({
    content: 'Dated', title: 'Dated', dueString: '2026-09-14', labels: ['x'], tags: ['x'],
  });
  assert.equal(created.todo.due, '2026-09-14');
  await tools.totem_tasks_update({ id: created.todo.id, dueString: 'no date' });
  assert.equal(service.get(created.todo.id).dueDate, null);
});

test('task MCP definitions have local read metadata and conservative write metadata', () => {
  assert.deepEqual(tasks.tools.map(tool => tool.name), [
    'totem_tasks_list', 'totem_tasks_list_folders', 'totem_tasks_create', 'totem_tasks_update', 'totem_tasks_link_t3_thread',
  ]);
  for (const tool of tasks.tools) {
    assert.equal(tool.outputSchema.required.includes('fetchedAt'), true);
    assert.equal(tool.outputSchema.properties.fetchedAt.type, 'string');
    if (tool.name.startsWith('totem_tasks_list')) {
      assert.deepEqual(tool.annotations, {
        readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
      });
    } else {
      assert.equal(tool.annotations.readOnlyHint, false);
      assert.equal(tool.annotations.openWorldHint, true);
    }
  }
  assert.equal(tasks.tools.find(tool => tool.name === 'totem_tasks_create').annotations.destructiveHint, false);
  assert.deepEqual(tasks.tools.find(tool => tool.name === 'totem_tasks_update').annotations, {
    readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true,
  });
});

test('in-process MCP client returns matching text and structured content without HTTP', async () => {
  const { service, commands } = fixture();
  const client = createTodoMcpClient({ service, commands, fetchedAt: () => NOW });
  await client.start();
  const descriptors = await client.listTools();
  assert.deepEqual(descriptors.map(tool => tool.name), ['list', 'list_folders', 'create', 'update', 'link_t3_thread']);
  const result = await client.callTool('create', { title: 'Via gateway' });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.equal(result.structuredContent.todo.content, 'Via gateway');
  assert.equal(result.structuredContent.fetchedAt, NOW);
});

test('MCP mutations keep the calling actor and emit one service-owned audit row', async () => {
  const { audit, tools } = fixture();
  await tools.totem_tasks_create({ title: 'Audited once' }, { client: 'ChatGPT' });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, 'todo.create');
  assert.equal(audit[0].actor, 'ChatGPT');
});

test('outbound gateway exposes in-process local tasks', async () => {
  const { service, commands } = fixture();
  const taskClient = createTodoMcpClient({ service, commands, fetchedAt: () => NOW });
  // Gateway's options type (mcp-gateway.ts) lists only `builtins`, and the class does
  // not declare `tools`: cast here rather than edit another folder.
  const gateway: any = new Gateway({ servers: {} }, { taskClient } as any);
  await gateway.connectAll();
  assert.deepEqual(gateway.tools.map(tool => tool.name).filter(name => name.startsWith('tasks__')), [
    'tasks__list', 'tasks__list_folders', 'tasks__create', 'tasks__update', 'tasks__link_t3_thread',
  ]);
  const update = gateway.tools.find(tool => tool.name === 'tasks__update');
  assert.doesNotMatch(update.description, /completed in the sheet/i);
  assert.match(update.description, /stay local/i);
  assert.match(gateway.tools.find(tool => tool.name === 'tasks__create').inputSchema.properties.folder.description, /tasks__list_folders/);
  const result = await gateway.callTool('tasks__create', { title: 'Gateway local' });
  assert.equal(result.structuredContent.todo.content, 'Gateway local');
  gateway.closeAll();
});

test('gateway recursion guard exposes no built-ins and manifest id tasks is reserved', async () => {
  const { service, commands } = fixture();
  const taskClient = createTodoMcpClient({ service, commands, fetchedAt: () => NOW });
  const guarded: any = new Gateway({ servers: {} }, { builtins: false, taskClient } as any);
  await guarded.connectAll();
  assert.deepEqual(guarded.tools, []);
  assert.throws(
    () => new Gateway({ servers: { tasks: { command: 'anything' } } }, { taskClient } as any),
    /reserved/i,
  );
});

test('a task can be finished by deciding against it, and read back by how it ended', async () => {
  const { tools, service } = fixture();
  const created = await tools.totem_tasks_create({ title: 'Read the whole changelog' });

  const result = await tools.totem_tasks_update({ id: created.todo.id, notDoing: true });
  assert.equal(result.completed, true);
  assert.equal(result.notDoing, true);
  assert.equal(result.todo.status, 'done');
  assert.equal(result.todo.outcome, 'not_doing');
  assert.equal(service.get(created.todo.id).outcome, 'not_doing');

  const abandoned = await tools.totem_tasks_list({ includeCompleted: true, outcome: 'not_doing' });
  assert.deepEqual(abandoned.completed.map(todo => todo.id), [created.todo.id]);
  const finished = await tools.totem_tasks_list({ includeCompleted: true, outcome: 'completed' });
  assert.deepEqual(finished.completed, []);
});

test('notDoing refuses to disagree with the status it was given', async () => {
  const { tools } = fixture();
  const created = await tools.totem_tasks_create({ title: 'Book the flights' });

  await assert.rejects(
    () => tools.totem_tasks_update({ id: created.todo.id, notDoing: true, status: 'todo' }),
    (error: any) => /notDoing and status disagree/.test(error.message),
  );
  await assert.rejects(
    () => tools.totem_tasks_update({ id: created.todo.id, notDoing: true, complete: false }),
    (error: any) => /notDoing and complete disagree/.test(error.message),
  );
});

test('MCP create and update take dueWhen, a part of the due day, and read it back', async () => {
  const { tools } = fixture();
  const created = await tools.totem_tasks_create({ title: 'Call the vet', due: '2026-09-12', dueWhen: 'midday' });
  assert.equal(created.todo.dueWhen, 'midday');
  const moved = await tools.totem_tasks_update({ id: created.todo.id, dueWhen: 'night' });
  assert.deepEqual([moved.todo.due, moved.todo.dueWhen], ['2026-09-12', 'night']);
  const read = await tools.totem_tasks_list({});
  assert.equal(read.todos.find(todo => todo.id === created.todo.id).dueWhen, 'night');
  await assert.rejects(tools.totem_tasks_create({ title: 'No day', dueWhen: 'morning' }), { code: 'DUE_WHEN_REQUIRES_DUE_DATE' });
});
