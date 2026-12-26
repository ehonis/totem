// Run with: node --test providers/mcp-sync.test.ts
//
// In gateway mode a provider's config holds the gateway and nothing else: the gateway
// reads the manifest itself. Adding, toggling or removing a connection, or Re-sync,
// once rewrote Codex's managed block from the manifest, which dropped the gateway and
// left Codex chats with no Totem tools. Drives the real routes on a bridge running
// from a copy of the source tree, with its own HOME, data/ and port.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgePort, FAST_SQLITE, removeTree, untilListening } from '../scripts/test-bridge.ts';

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const SECRET = 'mcp-sync-test-secret';
const SKIP = new Set(['node_modules', '.git', 'data', 'secrets', 'mobile', 'desktop', '.env', 'AGENTS.local.md']);

async function startBridge(t, { mcpMode = 'gateway', enabled = ['codex'], homeFiles = (_app: string) => ({} as Record<string, string>), bin = {} as Record<string, string>, waitForLog = '', config = {} as Record<string, unknown>, env = {} as Record<string, string> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'totem-mcp-sync-'));
  const app = join(dir, 'app');
  cpSync(REPO, app, {
    recursive: true,
    // Links stay relative, so they point into the copy.
    verbatimSymlinks: true,
    filter: (src) => {
      const rel = relative(REPO, src);
      return !SKIP.has(rel.split('/')[0]) && !rel.startsWith('web/node_modules') && !rel.startsWith('web/dist') && basename(src) !== '.DS_Store';
    },
  });
  symlinkSync(realpathSync(join(REPO, 'node_modules')), join(app, 'node_modules'));
  mkdirSync(join(app, 'web', 'dist'), { recursive: true });
  writeFileSync(join(app, 'web', 'dist', 'index.html'), '<!doctype html><title>test</title>');
  mkdirSync(join(app, 'data'));
  writeFileSync(join(app, 'data', 'provider-config.json'), JSON.stringify({ defaultProvider: 'codex', enabledProviders: enabled, mcpMode, ...config }));
  // Nothing listens on port 1, so the gateway's status check fails fast.
  writeFileSync(join(app, 'data', 'mcp-manifest.json'), JSON.stringify({
    version: 1,
    servers: {
      alpha: { transport: 'http', url: 'http://127.0.0.1:1/mcp', enabled: true },
      beta: { transport: 'http', url: 'http://127.0.0.1:1/mcp', enabled: true },
    },
  }));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.codex'), { recursive: true });
  // The owner's own settings, and a server he added himself, must survive every sync.
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt-test"\n\n[mcp_servers.mine]\nurl = "http://127.0.0.1:1/mine"\n');
  for (const [rel, text] of Object.entries(homeFiles(app))) {
    mkdirSync(dirname(join(home, rel)), { recursive: true });
    writeFileSync(join(home, rel), text);
  }
  // Stand-in CLIs (a script per name) put first on PATH.
  const binDir = join(dir, 'bin');
  mkdirSync(binDir);
  for (const [name, script] of Object.entries(bin)) writeFileSync(join(binDir, name), script, { mode: 0o755 });
  let child;
  let output = '';
  t.after(async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
      await exited;
    }
    await removeTree(dir);
  });
  // Its own bridge on a port no other test file was handed (scripts/test-bridge.ts).
  let port = 0;
  for (let tries = 0; ; tries++) {
    port = await bridgePort();
    output = '';
    child = spawn(process.execPath, [...FAST_SQLITE, 'bridge.ts'], {
      cwd: app,
      // No agent CLIs on PATH: Codex's sync only writes config.toml.
      env: { PATH: `${binDir}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, BRIDGE_PORT: String(port), BRIDGE_SECRET: SECRET, BRIDGE_NO_SCHEDULER: '1', TZ: 'UTC', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    if (await untilListening(child, port, () => output) === 'up') break;
    if (tries >= 4) throw new Error(`no free port after 5 tries:\n${output}`);
  }
  const base = `http://127.0.0.1:${port}`;
  // The boot reconcile logs once per account it moved; wait for the line asked for.
  for (const deadline = Date.now() + 30_000; waitForLog && !output.includes(waitForLog);) {
    if (Date.now() > deadline) throw new Error(`no "${waitForLog}" in the log:\n${output}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  const post = async (path, body) => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  return { app, home, dir, post, log: () => output, read: (rel) => readFileSync(join(home, rel), 'utf8'), codexConfig: () => readFileSync(join(home, '.codex', 'config.toml'), 'utf8') };
}

const serverIds = (toml) => [...toml.matchAll(/^\[mcp_servers\.(?:"([^"]+)"|([\w-]+))\]$/gm)].map((m) => m[1] || m[2]).sort();

test('in gateway mode, Codex keeps only the gateway through every Connections change', { timeout: 90_000 }, async (t) => {
  const { post, codexConfig } = await startBridge(t);
  const expectGatewayOnly = (step) => {
    const toml = codexConfig();
    assert.deepEqual(serverIds(toml), ['mine', 'totem-gateway'], `${step}:\n${toml}`);
    assert.match(toml, /^model = "gpt-test"$/m, step);
    // Codex's own 10 s start-up wait is shorter than the gateway's tool list can take.
    assert.match(toml, /^\[mcp_servers\."totem-gateway"\]\ncommand = .+\nargs = .+\nstartup_timeout_sec = 60$/m, step);
    assert.match(toml, /^\[mcp_servers\."totem-gateway"\.env\]\n(?:.+\n)*MCP_GATEWAY_LIST_MS = "50000"$/m, step);
  };

  for (const [step, path, body] of [
    ['switch to gateway', '/api/mcp/mode', { mode: 'gateway' }],
    ['toggle off', '/api/mcp/toggle', { id: 'alpha', enabled: false }],
    ['toggle on', '/api/mcp/toggle', { id: 'alpha', enabled: true }],
    ['add', '/api/mcp/add', { custom: { id: 'gamma', url: 'http://127.0.0.1:1/gamma' } }],
    ['remove', '/api/mcp/remove', { id: 'beta' }],
    ['re-sync', '/api/mcp/sync', {}],
  ]) {
    const res = await post(path, body);
    assert.equal(res.status, 200, `${step}: ${JSON.stringify(res.json)}`);
    expectGatewayOnly(step);
  }

  // Off clears the gateway too, and a change while off writes nothing back.
  assert.equal((await post('/api/mcp/mode', { mode: 'off' })).status, 200);
  assert.deepEqual(serverIds(codexConfig()), ['mine']);
  assert.equal((await post('/api/mcp/toggle', { id: 'alpha', enabled: false })).status, 200);
  assert.deepEqual(serverIds(codexConfig()), ['mine']);
});

// #419: what Totem writes into a provider's config names mcp-gateway.ts. Since #420
// mcp-gateway.mjs is gone, so a config still naming it runs nothing until it moves.
const gatewayScript = (toml) => {
  const args = toml.match(/^\[mcp_servers\."?totem-gateway"?\]\ncommand = "[^"]+"\nargs = \[("[^"]+")\]$/m);
  return args ? JSON.parse(args[1]) : null;
};

// A config as a bridge before #419 wrote it: the gateway by its old .mjs name.
const oldCodex = (script) => `model = "gpt-test"\n\n# BEGIN TOTEM MCP MANAGED\n\n[mcp_servers."totem-gateway"]\ncommand = "${process.execPath}"\nargs = ["${script}"]\n\n# END TOTEM MCP MANAGED\n`;
const gatewayJson = (script) => ({ command: process.execPath, args: [script], env: { MCP_MANIFEST_FILE: '/x' } });
// Records every call, so a test can see what the sync asked Claude to do, and on
// \`mcp add\` writes the server into ~/.claude.json as Claude does.
const CLAUDE_ADD = `const fs=require('fs'),f=process.env.HOME+'/.claude.json',a=process.argv.slice(1),i=a.indexOf('--');let c={};try{c=JSON.parse(fs.readFileSync(f,'utf8'))}catch{}c.mcpServers={...c.mcpServers,[a[4]]:{command:a[i+1],args:a.slice(i+2)}};fs.writeFileSync(f,JSON.stringify(c))`;
const fakeClaude = (logFile) => `#!/bin/sh\nprintf '%s\\n' "$*" >> '${logFile}'\nif [ "$1 $2" = "mcp add" ]; then exec '${process.execPath}' -e "${CLAUDE_ADD}" "$@"; fi\n`;

// Which configs the reconcile picks (MCP off, a script set to the old name, configs
// already moved or on another checkout, a config.toml two accounts share) is tested
// in providers/gateway-reconcile.test.ts; this boots one bridge to see them all move.
test('at boot, every config still running mcp-gateway.mjs from this checkout moves to mcp-gateway.ts', { timeout: 90_000 }, async (t) => {
  const callLog = join(mkdtempSync(join(tmpdir(), 'totem-claude-calls-')), 'calls');
  t.after(() => rmSync(dirname(callLog), { recursive: true, force: true }));
  const { app, home, read, log, post } = await startBridge(t, {
    // Grok Build and OpenCode are not enabled: the config decides, not the Providers list.
    // Two Codex accounts share one config.toml, which is synced once.
    enabled: ['codex', 'codex_work', 'claude'],
    config: { instances: { codex_work: { driver: 'codex', config: { shadowHomePath: '~/.codex-work' } } } },
    homeFiles: (app) => ({
      '.codex/config.toml': oldCodex(join(app, 'mcp-gateway.mjs')),
      '.cursor/mcp.json': JSON.stringify({ mcpServers: { 'totem-gateway': gatewayJson(join(app, 'mcp-gateway.mjs')), mine: { url: 'http://127.0.0.1:1/mine' } } }),
      '.config/opencode/opencode.jsonc': JSON.stringify({ mcp: { 'totem-gateway': { type: 'local', command: [process.execPath, join(app, 'mcp-gateway.mjs')], enabled: true } } }),
      '.claude.json': JSON.stringify({ mcpServers: { 'totem-gateway': { type: 'stdio', ...gatewayJson(join(app, 'mcp-gateway.mjs')) } } }),
    }),
    bin: { claude: fakeClaude(callLog) },
    waitForLog: 'gateway path:',
  });
  // One log line per account moved; OpenCode is not the last one every time.
  for (const deadline = Date.now() + 15_000; (log().match(/gateway path: \w+ now runs/g) || []).length < 4;) {
    if (Date.now() > deadline) throw new Error(`${log()}\ncalls:\n${readFileSync(callLog, "utf8")}\nclaude.json: ${read(".claude.json")}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  const want = join(realpathSync(app), 'mcp-gateway.ts');
  assert.equal(gatewayScript(read('.codex/config.toml')), want);
  assert.match(read('.codex/config.toml'), /^model = "gpt-test"$/m);
  const cursor = JSON.parse(read('.cursor/mcp.json'));
  assert.deepEqual(cursor.mcpServers['totem-gateway'].args, [want]);
  assert.ok(cursor.mcpServers.mine, 'the owner\'s own server stays');
  assert.deepEqual(JSON.parse(read('.config/opencode/opencode.jsonc')).mcp['totem-gateway'].command, [process.execPath, want]);
  const calls = readFileSync(callLog, 'utf8');
  assert.match(calls, /^mcp remove -s user totem-gateway$/m);
  assert.ok(calls.includes(`-- ${process.execPath} ${want}`), calls);
  // Codex once for both accounts: one line, one backup of the shared file.
  assert.equal((log().match(/gateway path: /g) || []).length, 4, log());
  const backups = readdirSync(join(home, '.codex')).filter((f) => f.startsWith('config.toml.totem-backup-'));
  assert.equal(backups.length, 1, backups.join(' '));
  // A later Re-sync writes mcp-gateway.ts too.
  assert.equal((await post('/api/mcp/sync', {})).status, 200);
  assert.equal(gatewayScript(read('.codex/config.toml')), want);
});

test('an MCP-off sent while the boot reconcile runs leaves no gateway behind', { timeout: 90_000 }, async (t) => {
  // Grok Build is synced before Codex, and a slow cursor-agent keeps the reconcile busy
  // between the two while the switch arrives. Without a shared turn the reconcile
  // writes Codex's gateway back after the switch has cleared it.
  const { post, codexConfig, read } = await startBridge(t, {
    enabled: ['cursor', 'codex'],
    homeFiles: (app) => ({
      '.cursor/mcp.json': JSON.stringify({ mcpServers: { 'totem-gateway': gatewayJson(join(app, 'mcp-gateway.mjs')) } }),
      '.codex/config.toml': oldCodex(join(app, 'mcp-gateway.mjs')),
    }),
    // Slow to enable (the reconcile), quick to disable (the switch).
    bin: { 'cursor-agent': '#!/bin/sh\n[ "$2" = enable ] && sleep 3\nexit 0\n' },
  });
  assert.equal((await post('/api/mcp/mode', { mode: 'off' })).status, 200);
  await new Promise((r) => setTimeout(r, 4000));
  assert.deepEqual(serverIds(codexConfig()), [], codexConfig());
  assert.deepEqual(JSON.parse(read('.cursor/mcp.json')).mcpServers, {});
});

test("adding or removing a connection keeps the owner's own OpenCode and Grok Build settings, or leaves the file", { timeout: 90_000 }, async (t) => {
  const own = `{
  // my model
  "model": "a/b",
  "permission": { "edit": { "src/**/*.ts": "allow" } },
  "mcp": { "mine": { "type": "remote", "url": "http://127.0.0.1:1/mine" } },
}`;
  const { post, read, home } = await startBridge(t, {
    enabled: ['opencode', 'cursor'],
    homeFiles: () => ({ '.config/opencode/opencode.jsonc': own, '.cursor/mcp.json': '{"mcpServers": {"mine": {"url": "http://127.0.0.1:1/mine"}},}' }),
  });
  const rowOf = (res, provider) => res.json.synced.find((r) => r.provider === provider);
  for (const [path, body] of [
    ['/api/mcp/add', { custom: { id: 'gamma', url: 'http://127.0.0.1:1/gamma' } }],
    ['/api/mcp/toggle', { id: 'alpha', enabled: false }],
    ['/api/mcp/remove', { id: 'gamma' }],
  ] as const) {
    const res = await post(path, body);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const { model, permission, mcp } = JSON.parse(read('.config/opencode/opencode.jsonc'));
    assert.deepEqual({ model, permission, mine: mcp.mine.url }, { model: 'a/b', permission: { edit: { 'src/**/*.ts': 'allow' } }, mine: 'http://127.0.0.1:1/mine' }, path);
    // Not JSON Totem can read: the row says so and the file stays.
    assert.equal(rowOf(res, 'cursor').ok, false, path);
    assert.match(rowOf(res, 'cursor').message, /was not changed/);
    assert.equal(read('.cursor/mcp.json'), '{"mcpServers": {"mine": {"url": "http://127.0.0.1:1/mine"}},}');
  }
  // Off says so too, rather than leaving the server wired in unnoticed.
  const off = await post('/api/mcp/mode', { mode: 'off' });
  assert.equal(rowOf(off, 'cursor').ok, false);
  assert.equal(rowOf(off, 'opencode').ok, true);
  assert.deepEqual(Object.keys(JSON.parse(read('.config/opencode/opencode.jsonc')).mcp), ['mine']);
  // With nothing of Totem's left in it, another Off neither rewrites nor backs it up.
  const backups = () => readdirSync(join(home, '.config', 'opencode')).filter((f) => f.includes('.totem-backup-')).sort();
  const kept = backups();
  writeFileSync(join(home, '.config', 'opencode', 'opencode.jsonc'), own);
  await post('/api/mcp/mode', { mode: 'off' });
  assert.equal(read('.config/opencode/opencode.jsonc'), own);
  assert.deepEqual(backups(), kept);
  // The file as he wrote it, comments and all, is kept beside it.
  assert.equal(readFileSync(join(home, '.config', 'opencode', kept[0]), 'utf8'), own);
});
