// Every route whose success means "the owner approved this", and how much proof
// each one needs. bridge.ts checks the table before dispatching, so a route
// added here is gated; a new approval route added only in bridge.ts is not —
// add it here first (auth/approval-routes.test.ts checks both lists agree).
//
// Risk:
//   high      Words or work leave the owner's own data in his name, or code runs:
//             with an approval code set, they need it.
//   low       Changes that stay in the owner's own stores, which an agent could
//             make directly anyway (tasks, a totem's instructions —
//             the bearer can PATCH /api/jobs). A signed-in session alone is
//             enough; the bearer alone is still refused.
//   per-item  Decided from the proposal once it is read (inboxApprovalRisk).
//
// Not here, on purpose: denying or revoking an MCP approval session
// (/api/approvals/deny, /revoke) only takes authority away, and the sign-in and
// approval-code routes in auth/http.ts check the password themselves.

export const APPROVAL_ROUTES = Object.freeze([
  { method: 'POST', path: '/api/finance/settings', risk: 'low', what: 'configure the Money connection' },
  { method: 'POST', path: '/api/finance/link', risk: 'low', what: 'start linking an institution' },
  { method: 'POST', path: '/api/finance/finish', risk: 'low', what: 'finish linking an institution' },
  { method: 'POST', path: '/api/finance/score', risk: 'low', what: 'record a credit score' },
  { method: 'POST', path: '/api/inbox/resolve', risk: 'per-item', what: 'accept, deny or save-as-draft an inbox proposal' },
  { method: 'POST', path: '/api/approvals/approve', risk: 'high', what: 'activate an MCP approval session (it can then accept commands)' },
  { method: 'POST', path: '/api/apple/send', risk: 'high', what: 'send an iMessage from the Messages tab' },
  { method: 'POST', path: '/api/apple/send-file', risk: 'high', what: 'send a photo or file from the Messages tab' },
  // A tapback goes to the other person in the owner's name, like a message.
  { method: 'POST', path: '/api/apple/chats/:id/react', pattern: /^\/api\/apple\/chats\/\d+\/react$/, example: '/api/apple/chats/999999/react', risk: 'high', what: 'react to a message from the Messages tab' },
  { method: 'POST', path: '/api/apple/chats/:id/read-receipt', pattern: /^\/api\/apple\/chats\/\d+\/read-receipt$/, example: '/api/apple/chats/999999/read-receipt', risk: 'high', what: 'send a read receipt from the Messages tab' },
  // Installs the helper that reacts. The permission it needs is macOS's own, given at the Mac.
  { method: 'POST', path: '/api/apple/reactions/setup', risk: 'low', what: 'install the tapback helper on the Mac' },
  { method: 'POST', path: '/api/totems/proposal', risk: 'low', what: 'accept or dismiss a totem change proposed in chat' },
  { method: 'POST', path: '/api/inbox/release', risk: 'low', what: 'show a proposal held after a denial, so it asks again' },
  // The run asking is an agent; the bearer alone must not let it answer itself.
  // Low, not high: it is the owner's own chat, answered with the chat open.
  { method: 'POST', path: '/api/chat/secrets', risk: 'low', what: 'provide or decline private input for a live chat' },
  { method: 'POST', path: '/api/chat/approvals', risk: 'low', what: 'approve or decline a tool call a Claude chat run is waiting on' },
  // The owner's own hands on a chat's browser: the run that opened it is an
  // agent, and with the bearer alone it could click through what it handed him
  // (a sign-in, a captcha). The panel's socket (browser/socket.ts) asks the same.
  { method: 'POST', path: '/api/chat/browser/input', risk: 'low', what: "drive a chat's browser by hand (click, type, scroll)" },
  // An iPhone app from before #555 accepts a Weekly Wrapped suggestion here, which makes
  // the task or note (http/retired.ts; delete with it). Same rule as Wrapped's own route.
  { method: 'POST', path: '/api/recs/:id/decision', pattern: /^\/api\/recs\/[^/]+\/decision$/, example: '/api/recs/no-such-rec/decision', risk: 'low', what: 'accept or decline a Weekly Wrapped suggestion' },
  // away/http.ts: the owner's own edits to his trips and days off. An away day
  // holds back nudges, and agents only propose spans, so the bearer alone must not
  // write one. Accepting an agent's `away` proposal is /api/inbox/resolve, high risk.
  { method: 'POST', path: '/api/away', risk: 'low', what: 'add an away span' },
  { method: 'PATCH', path: '/api/away/:id', pattern: /^\/api\/away\/[^/]+$/, example: '/api/away/no-such-span', risk: 'low', what: 'change an away span' },
  { method: 'DELETE', path: '/api/away/:id', pattern: /^\/api\/away\/[^/]+$/, example: '/api/away/no-such-span', risk: 'low', what: 'remove an away span' },
  // cliproxy/http.ts: the CLIProxy tab changes the subscription logins every agent
  // spends: switch one off, delete it, sign one in, reset a cooldown. The bearer
  // alone must not. Spending a vendor's reset grant or credit uses up something
  // scarce in the owner's name, so it is high.
  { method: 'POST', path: '/api/cliproxy/:change', pattern: /^\/api\/cliproxy\/(accounts\/(status|fields|refresh|cooldown|delete)|login|login\/callback|login\/cancel)$/, example: '/api/cliproxy/accounts/status', risk: 'low', what: 'change a CLIProxy login (switch, edit, refresh, cooldown, delete, sign in)' },
  // home/http.ts: deleting a Home Assistant automation is the owner's to do from the
  // dashboard (docs/home-design.md §3); agents may create and edit them, not delete.
  { method: 'DELETE', path: '/api/home/automations/:id', pattern: /^\/api\/home\/automations\/[^/]+$/, example: '/api/home/automations/no-such-automation', risk: 'low', what: 'delete a Home Assistant automation' },
  { method: 'POST', path: '/api/home/alarms/test-backup', risk: 'low', what: 'ring the alarm backup on the voice satellite as a test' },
  // home/admin-http.ts: Home Assistant's admin (docs/home-design.md §6, invariant 6:
  // agents get no admin). Every write is the owner's, from the dashboard or the app;
  // the handler itself refuses a write that is not in this table.
  { method: 'POST', path: '/api/home/admin/zigbee/permit', risk: 'low', what: 'let Zigbee devices join Home Assistant' },
  { method: 'POST', path: '/api/home/admin/flows', risk: 'low', what: 'start adding an integration to Home Assistant' },
  // A GET, but HA's GET of a flow runs the step again (async_configure) and can move it on.
  { method: 'GET', path: '/api/home/admin/flows/:id', pattern: /^\/api\/home\/admin\/flows\/[^/]+$/, example: '/api/home/admin/flows/nosuchflow', risk: 'low', what: 'read (and so advance) a step of adding an integration' },
  { method: 'POST', path: '/api/home/admin/flows/:id', pattern: /^\/api\/home\/admin\/flows\/[^/]+(\/abort)?$/, example: '/api/home/admin/flows/nosuchflow', risk: 'low', what: 'answer or cancel a step of adding an integration' },
  { method: 'POST', path: '/api/home/admin/areas', risk: 'low', what: 'create a Home Assistant area' },
  { method: 'POST', path: '/api/home/admin/areas/:id', pattern: /^\/api\/home\/admin\/areas\/[^/]+(\/delete)?$/, example: '/api/home/admin/areas/no-such-area', risk: 'low', what: 'rename or delete a Home Assistant area' },
  { method: 'POST', path: '/api/home/admin/devices/:id', pattern: /^\/api\/home\/admin\/devices\/[^/]+$/, example: '/api/home/admin/devices/no-such-device', risk: 'low', what: "rename a device or move it to an area" },
  { method: 'POST', path: '/api/home/admin/entities/:id', pattern: /^\/api\/home\/admin\/entities\/[^/]+$/, example: '/api/home/admin/entities/light.no_such_light', risk: 'low', what: 'rename an entity or move it to an area' },
  { method: 'POST', path: '/api/home/admin/voice/:id', pattern: /^\/api\/home\/admin\/voice\/[^/]+$/, example: '/api/home/admin/voice/no-such-pipeline', risk: 'low', what: "change a voice pipeline's speech and conversation settings" },
  { method: 'POST', path: '/api/home/admin/backup', risk: 'low', what: 'back up Home Assistant now' },
  // hosts/http.ts: a pairing code lets another computer join and run agents for
  // the owner. Work run there is code running on his machine (docs/agent-hosts.md).
  { method: 'POST', path: '/api/hosts/pairings', risk: 'high', what: 'make a code that pairs another computer to run agents' },
  // Removing one only takes authority away, but an agent must not unpair his laptop.
  { method: 'DELETE', path: '/api/hosts/:id', pattern: /^\/api\/hosts\/[a-z0-9][a-z0-9-]{0,63}$/, example: '/api/hosts/no-such-computer', risk: 'low', what: 'remove a paired computer' },
  // feed/extras/http.ts, feed/wrapped/http.ts (docs/feed.md → Extras, → Wrapped): a
  // card saved to the notes repo or as a task, and an accepted Wrapped suggestion
  // carried out, are the owner's taps. The bearer alone must not write them as his.
  { method: 'POST', path: '/api/feed/cards/:id/save', pattern: /^\/api\/feed\/cards\/[^/]+\/(memory|task)$/, example: '/api/feed/cards/no-such-card/memory', risk: 'low', what: 'save a Feed card to memory or as a task' },
  { method: 'POST', path: '/api/feed/wrapped/suggestions/:id/apply', pattern: /^\/api\/feed\/wrapped\/suggestions\/[^/]+\/(apply|decline)$/, example: '/api/feed/wrapped/suggestions/no-such-suggestion/apply', risk: 'low', what: 'accept or decline a Weekly Wrapped suggestion' },
  { method: 'POST', path: '/api/cliproxy/:spend', pattern: /^\/api\/cliproxy\/(grants\/claim|credits\/consume)$/, example: '/api/cliproxy/grants/claim', risk: 'high', what: 'spend a Claude reset grant or a Codex reset credit' },
])

/**
 * The one spelling of a request's path that the gate and every handler see:
 * dot segments resolved, repeated slashes collapsed, no trailing slash, no query.
 * `/api/apple/send/` and `/api/apple//send` once reached a handler that trimmed
 * slashes itself while the gate compared the raw path, and sent with the bearer
 * alone.
 */
export function normalizeApiPath(url) {
  const raw = String(url || '/').split('?')[0].split('#')[0].replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  let path
  try { path = new URL(raw, 'http://x').pathname } catch { path = raw }
  path = path.replace(/\/{2,}/g, '/')
  return path.length > 1 ? path.replace(/\/+$/, '') || '/' : path
}

/** The gated route this request reaches, whatever spelling of its path it used. */
export function approvalRouteFor(method, path) {
  const normalized = normalizeApiPath(path)
  return APPROVAL_ROUTES.find((route) => route.method === method && (route.pattern ? route.pattern.test(normalized) : route.path === normalized)) || null
}

// Kinds whose accept stays in the owner's own stores. Everything else, including
// a kind this list has never heard of, is high risk.
// `linkedin`: accepting sends nothing anywhere; it records that the owner did it
// himself on LinkedIn (bridge.ts still takes it only from the dashboard).
const LOW_RISK_KINDS = new Set(['todo', 'calendar', 'linkedin', 'finance'])

/**
 * How much proof one inbox decision needs. Denying is low: it loses nothing that
 * cannot be staged again. A task that syncs to GitHub or a shared sheet leaves the
 * owner's own data, so it is high like the connector kinds themselves.
 */
export function inboxApprovalRisk(item, action) {
  if (action === 'deny') return 'low'
  if (!item || !LOW_RISK_KINDS.has(item.kind)) return 'high'
  if (item.kind === 'todo' && item.meta?.sync && String(item.meta.sync).toLowerCase() !== 'local') return 'high'
  return 'low'
}
