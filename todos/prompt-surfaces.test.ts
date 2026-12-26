import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { tasks } from '../mcp/registry/tasks.ts';

const ROOT = join(import.meta.dirname, '..');

function read(path) {
  return readFileSync(join(ROOT, path), 'utf8');
}

test('inbox task acceptance crosses the shared command boundary', () => {
  const bridge = read('bridge.ts');
  const start = bridge.indexOf('async function actionInboxItem');
  const end = bridge.indexOf('// Same detached shape', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const body = bridge.slice(start, end);
  assert.match(body, /todoCommands\.create/);
  assert.doesNotMatch(body, /\bcreateTodo\s*\(|\bghIssueCreate\s*\(/);
  // An accepted github proposal files its issue and makes no task: the connector that
  // turned issues into tasks is gone.
  const github = body.slice(body.indexOf('if (isGithubKind(item.kind))'));
  const branch = github.slice(0, github.indexOf('\n  }\n'));
  assert.match(branch, /assertIssueRepo\(issue\.repo\)\s*\n\s*dispatching\(\)\s*\n\s*const filed = await inboxIssueFiler\.file\(issue\)/, 'the repo is checked before dispatching');
  assert.doesNotMatch(github.slice(0, github.indexOf('\n  }\n')), /todoCommands|todoCommandFromInboxProposal/);
  // The task service writes its own action-log lines (Audit once).
  for (const tool of tasks.tools) assert.equal(tool.audit, undefined, tool.name);
});

test('the GitHub task connector\'s saved job is retired, not left to fail', () => {
  const bridge = read('bridge.ts');
  assert.match(bridge, /retiredIds:\s*\[[^\]]*'github-todos-sync'/);
});

test('bridge serves the task sheet read-only, and its old sync job is retired', () => {
  const bridge = read('bridge.ts');
  assert.match(bridge, /retiredIds: \[[^\]]*'task-sheet-sync'/);
  // The feed is handed Drive's reads and nothing else.
  const start = bridge.indexOf('const taskSheetFeed = createTaskSheetFeed({');
  const block = bridge.slice(start, bridge.indexOf('\n})', start));
  assert.ok(start > 0);
  assert.deepEqual([...block.matchAll(/^    (\w+):/gm)].map(m => m[1]), ['configured', 'accountLabels', 'requireAccount', 'sheetInfo', 'sheetRead']);
  // GET /api/todos/sheet is the task routes' (todos/http.ts), handed the feed.
  assert.match(bridge, /createTodoHttpHandler\(\{ service: todoService, commands: todoCommands, sheetFeed: taskSheetFeed[,} ]/);
});

test('runtime schedules local task maintenance daily', () => {
  const bridge = read('bridge.ts');
  assert.match(bridge, /'todo-maintenance'[\s\S]*?type:\s*'daily'[\s\S]*?time:\s*'02:15'/);
  assert.match(bridge, /'todo-maintenance':\s*async[\s\S]*?todoMaintenance\.run/);
});
