// Run with: node --test away/bridge.test.ts
//
// The away rules that live in bridge.ts, through a real bridge: an agent proposes over
// /mcp, tries to accept its own proposal under an approval session the owner granted, and
// is refused; the owner accepts it from the dashboard. The owner is a signed-in session
// with the approval code (auth/approval-code.ts): the bearer alone approves nothing,
// so it can no longer stand in for the owner here. The bridge writes several files
// under its own data/, so it runs from a shadow checkout (a temp dir of links to this repo), with its
// own HOME and port, and is stopped at the end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeTree, setupToken, shadowCheckout, startBridge } from '../scripts/test-bridge.ts';

const SECRET = 'away-bridge-test-secret';

async function bridgeWithOwner(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'totem-away-bridge-')));
  let stop: (() => Promise<void>) | undefined;
  t.after(async () => { await stop?.(); await removeTree(dir); });
  const app = join(dir, 'app');
  mkdirSync(app);
  shadowCheckout(app);
  mkdirSync(join(dir, 'home'));
  const bridge = await startBridge(app, { HOME: join(dir, 'home'), BRIDGE_SECRET: SECRET, TZ: 'UTC' });
  stop = bridge.stop;
  const { base, output } = bridge;
  const auth = { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' };
  const api = async (path, body?) => {
    const res = await fetch(`${base}${path}`, body === undefined ? { headers: auth } : { method: 'POST', headers: auth, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  let id = 0;
  const tool = async (name, args) => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { ...auth, accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }),
    });
    const { result } = await res.json() as any;
    return result.isError ? { error: result.content[0].text } : result.structuredContent;
  };
  // The owner: create the account from the setup link, sign in, set an approval code.
  const token = await setupToken(output);
  const setup = await fetch(`${base}/api/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password: 'correct horse battery staple' }) });
  const cookie = setup.headers.get('set-cookie').split(';')[0];
  const owner = { cookie, 'content-type': 'application/json' };
  const { code }: any = await (await fetch(`${base}/api/auth/approval-code`, { method: 'POST', headers: owner, body: JSON.stringify({ password: 'correct horse battery staple' }) })).json();
  const ownerApi = async (path, body) => {
    const res = await fetch(`${base}${path}`, { method: 'POST', headers: { ...owner, 'x-totem-approval-code': code }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() as any };
  };
  const digestOf = async (id) => (await (await fetch(`${base}/api/inbox`, { headers: owner })).json() as any).items.find((i) => i.id === id)?.digest;
  return { api, tool, ownerApi, digestOf };
}

test('an agent proposes; only the owner, in the dashboard, accepts', { timeout: 60_000 }, async (t) => {
  const { api, tool, ownerApi, digestOf } = await bridgeWithOwner(t);
  const trip = { start: '2026-12-20', end: '2026-12-27', label: 'Holidays', kind: 'off', why: 'Hotel confirmation email for those dates' };

  const proposed = await tool('totem_away_propose', trip);
  assert.equal(proposed.staged, true);
  assert.equal(proposed.created, false);
  assert.deepEqual((await api('/api/away?all=1')).json.spans, []);

  // Proposed once: the same dates come back as the open proposal, not a second one.
  const again = await tool('totem_away_propose', trip);
  assert.equal(again.staged, false);
  assert.deepEqual(again.alreadyProposed, { id: proposed.id, status: 'open' });

  // The agent holds an approval session the owner really approved, and still cannot accept.
  const lease = await tool('totem_request_approval', { explanation: 'Resolve the away proposal in the inbox', why: 'Checking what a session may accept' });
  // The bearer alone cannot approve the session, or accept the proposal, for the owner.
  assert.equal((await api('/api/approvals/approve', { approvalSessionId: lease.approvalSessionId })).status, 403);
  assert.equal((await api('/api/inbox/resolve', { id: proposed.id, action: 'accept' })).status, 403);
  assert.equal((await ownerApi('/api/approvals/approve', { approvalSessionId: lease.approvalSessionId })).json.status, 'approved');
  const refused = await tool('totem_resolve_inbox', { id: proposed.id, action: 'accept', approvalSessionId: lease.approvalSessionId });
  assert.match(refused.error, /accepted only by the owner, in the Totem dashboard/);
  assert.deepEqual((await api('/api/away?all=1')).json.spans, []);

  // The owner accepts it from the dashboard.
  const accepted = await ownerApi('/api/inbox/resolve', { id: proposed.id, action: 'accept', digest: await digestOf(proposed.id) });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.json));
  const spans = (await api('/api/away?all=1')).json.spans;
  assert.deepEqual(spans.map((s) => [s.label, s.start, s.end, s.source]), [['Holidays', '2026-12-20', '2026-12-27', `inbox ${proposed.id}`]]);

  // Listed now: proposing it again stages nothing.
  const listed = await tool('totem_away_propose', { ...trip, label: 'Christmas' });
  assert.equal(listed.staged, false);
  assert.equal(listed.alreadyListed.id, spans[0].id);
});
