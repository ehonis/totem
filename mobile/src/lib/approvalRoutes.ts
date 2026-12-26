// Which requests are approval routes (auth/approval-routes.mjs), so the phone sends
// its approval code with them and with nothing else. Pure, so approvalRoutes.test.ts
// checks it in node; approvalCode.ts adds the code itself.

// Chat sends, steers and queue changes too: the bridge asks for the code when the chat
// runs on another computer (docs/agent-hosts.md), and ignores it otherwise.
const APPROVAL_PATHS = new Set(['/api/inbox/resolve', '/api/approvals/approve', '/api/apple/send', '/api/totems/proposal', '/api/inbox/release', '/api/chat/approvals', '/api/chat/secrets', '/api/home/alarms/test-backup', '/api/hosts/pairings', '/api/chat', '/api/chat/steer', '/api/chat/queue', '/api/chat/questions'])
// Removing a paired computer (DELETE /api/hosts/<id>) is one too.
const APPROVAL_PATTERN = /^\/api\/(away(\/[^/]+)?|hosts\/[a-z0-9-]+|feed\/cards\/[^/]+\/(memory|task)|feed\/wrapped\/suggestions\/[^/]+\/(apply|decline))$/
// Deleting a Home Assistant automation is one; writing one (PUT, same path) is not.
const HOME_AUTOMATION = /^\/api\/home\/automations\/[^/]+$/
// Every write under Home's admin is one (home/admin-http.mjs refuses any other).
const HOME_ADMIN = /^\/api\/home\/admin\/./
const HOME_FLOW_READ = /^\/api\/home\/admin\/flows\/[^/]+$/
const FINANCE = /^\/api\/finance\/(settings|link|finish|score)$/

/** Whether `method path` is an approval route. */
export function isApprovalRoute(path: string, method = 'POST'): boolean {
  const bare = path.split('?')[0]
  // Every one is a write but reading a Home Assistant config flow, which HA answers by
  // running the step again, so it can move the flow on.
  if (/^(GET|HEAD)$/i.test(method)) return /^GET$/i.test(method) && HOME_FLOW_READ.test(bare)
  if (FINANCE.test(bare)) return /^POST$/i.test(method)
  return APPROVAL_PATHS.has(bare) || APPROVAL_PATTERN.test(bare) || (/^DELETE$/i.test(method) && HOME_AUTOMATION.test(bare)) || HOME_ADMIN.test(bare)
}
