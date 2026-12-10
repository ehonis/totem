import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

import { createT3SnoozePresets, t3SettingsFile } from './t3-snooze-presets.ts';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function settings(content: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 't3-presets-'));
  dirs.push(dir);
  const file = join(dir, 'settings.json');
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}

const T3_LIST = [
  { kind: 'after', minutes: 30 },
  { kind: 'at', day: 'tomorrow', time: '08:30' },
  { kind: 'at', day: 'wednesday', time: '08:30' },
];

test("T3 Code's own list is read from its settings file", () => {
  const file = settings({ theme: 'dark', snoozePresets: T3_LIST });
  assert.deepEqual(createT3SnoozePresets({ file })(), T3_LIST);
});

test('no file, no list, or a list Totem cannot read is null (the chat options stand in)', () => {
  assert.equal(createT3SnoozePresets({ file: join(tmpdir(), 'no-such-t3', 'settings.json') })(), null);
  assert.equal(createT3SnoozePresets({ file: settings({ theme: 'dark' }) })(), null);
  assert.equal(createT3SnoozePresets({ file: settings('{ not json') })(), null);
  assert.equal(createT3SnoozePresets({ file: settings({ snoozePresets: [{ kind: 'soon' }] }) })(), null);
});

test('a change to the file is read again', () => {
  const file = settings({ snoozePresets: T3_LIST });
  const read = createT3SnoozePresets({ file });
  assert.deepEqual(read(), T3_LIST);
  writeFileSync(file, JSON.stringify({ snoozePresets: [{ kind: 'after', minutes: 300 }] }));
  utimesSync(file, new Date(), new Date(Date.now() + 5_000));
  assert.deepEqual(read(), [{ kind: 'after', minutes: 300 }]);
});

test('T3_CODE_SETTINGS points elsewhere; the default is ~/.t3/userdata/settings.json', () => {
  assert.equal(t3SettingsFile({ T3_CODE_SETTINGS: '/srv/t3/settings.json' }), '/srv/t3/settings.json');
  assert.match(t3SettingsFile({}), /\.t3\/userdata\/settings\.json$/);
  assert.equal(t3SettingsFile({ T3_CODE_SETTINGS: '~/t3/settings.json' }), join(homedir(), 't3/settings.json'));
});
