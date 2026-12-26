import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createActionLog } from './store.ts';

/** A log file of `actions`, oldest first, ids e0, e1, … */
function logOf(t: any, actions: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'totem-action-log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'actions.jsonl');
  writeFileSync(file, actions.map((action, i) => JSON.stringify({ id: `e${i}`, ts: 1000 + i, action, status: i % 2 ? 'error' : 'ok' })).join('\n') + '\n');
  return createActionLog({ file });
}
const ids = (page: { entries: any[] }) => page.entries.map((e) => e.id);

test('pages through every match by the last id, with the same total each time', async (t) => {
  const log = logOf(t, ['a', 'b', 'a', 'a', 'b', 'a', 'a']);
  const seen: string[] = [];
  let before: string | null = null;
  for (let i = 0; i < 10; i += 1) {
    const page = await log.read({ action: 'a', limit: 2, before });
    assert.equal(page.total, 5);
    if (!page.entries.length) break;
    seen.push(...ids(page as any));
    before = seen[seen.length - 1];
  }
  assert.deepEqual(seen, ['e6', 'e5', 'e3', 'e2', 'e0']);
});

test('an id the filter does not match gives no page rather than the newest one again', async (t) => {
  const log = logOf(t, ['a', 'b', 'a']);
  assert.deepEqual(await log.read({ action: 'a', before: 'e1' }), { entries: [], total: 2 });
});

test('a comma separates action prefixes', async (t) => {
  const log = logOf(t, ['todo.create', 'task.create', 'habit.log', 'todo.done']);
  assert.deepEqual(ids(await log.read({ action: 'todo,task' }) as any), ['e3', 'e1', 'e0']);
  assert.deepEqual(ids(await log.read({ action: 'todo' }) as any), ['e3', 'e0']);
  assert.deepEqual(ids(await log.read({ action: 'todo, task', status: 'error' }) as any), ['e3', 'e1']);
});

test('a line that is not an entry is skipped, and the rest still read', async (t) => {
  const log = logOf(t, ['a', 'b']);
  appendFileSync(log.file, 'null\n42\n"text"\nnot json\n');
  for (const filter of [{}, { since: 1000 }, { action: 'a,b' }]) {
    const page = await log.read(filter);
    assert.deepEqual([ids(page as any), page.total], [['e1', 'e0'], 2]);
  }
  assert.equal((await log.summary({ since: 1000 })).count, 2);
});
