// T3 Code's own Snooze options, so a T3 Code thread is snoozed from Totem with the same
// choices T3 Code offers. T3 Code keeps them in its settings file (`snoozePresets` in
// ~/.t3/userdata/settings.json, `T3_CODE_SETTINGS` to point elsewhere) in the same shape
// as Totem's (chat/snooze-presets.ts), and its MCP does not hand them out, so the bridge
// reads the file of the T3 Code on its own machine. Read again only when the file changes.
// null (no T3 Code here, no list saved, or one Totem can't read) means the menus fall back
// to Settings → Chat › Snooze options.
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { readSnoozePresets } from '../chat/snooze-presets.ts';

export function t3SettingsFile(env: Record<string, string | undefined> = process.env) {
  const set = env.T3_CODE_SETTINGS?.trim();
  if (!set) return join(homedir(), '.t3', 'userdata', 'settings.json');
  return set === '~' || set.startsWith('~/') ? join(homedir(), set.slice(1)) : set;
}

export function createT3SnoozePresets({ file = t3SettingsFile() }: { file?: string } = {}) {
  let seen: string | null = null;
  let presets: unknown[] | null = null;
  return function read(): unknown[] | null {
    let stamp: string;
    try {
      const stat = statSync(file);
      stamp = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      seen = null;
      presets = null;
      return null;
    }
    if (stamp === seen) return presets;
    try {
      presets = readSnoozePresets(JSON.parse(readFileSync(file, 'utf8'))?.snoozePresets);
    } catch {
      presets = null;
    }
    seen = stamp;
    return presets;
  };
}
