// The routes the phone sends its approval code on (approvalRoutes.ts), checked
// against the bridge's own table (auth/approval-routes.ts) for the ones the app uses.
import test from 'node:test'
import assert from 'node:assert/strict'
import { isApprovalRoute } from './approvalRoutes.ts'
import { APPROVAL_ROUTES } from '../../../auth/approval-routes.ts'

test('Money sends the approval code for setup, Link and credit entry only', () => {
  for (const action of ['settings', 'link', 'finish', 'score']) {
    assert.equal(isApprovalRoute(`/api/finance/${action}`, 'POST'), true)
  }
  assert.equal(isApprovalRoute('/api/finance/status', 'GET'), false)
  assert.equal(isApprovalRoute('/api/finance/sync', 'POST'), false)
  assert.equal(isApprovalRoute('/api/finance', 'GET'), false)
})

test('deleting a Home Assistant automation carries the code; reading, writing or running one does not', () => {
  assert.equal(isApprovalRoute('/api/home/automations/1700000000001', 'DELETE'), true)
  assert.equal(isApprovalRoute('/api/home/automations/totem_x', 'delete'), true)
  assert.equal(isApprovalRoute('/api/home/automations/1700000000001', 'PUT'), false)
  assert.equal(isApprovalRoute('/api/home/automations/1700000000001', 'GET'), false)
  assert.equal(isApprovalRoute('/api/home/automations/1700000000001/trigger', 'POST'), false)
  assert.equal(isApprovalRoute('/api/home/automations/new', 'PUT'), false)
  assert.equal(isApprovalRoute('/api/home/call', 'POST'), false)
})

test('the bridge lists the delete route as the app matches it', () => {
  const del = APPROVAL_ROUTES.find((r) => r.method === 'DELETE' && String(r.path).startsWith('/api/home/automations'))
  assert.ok(del, 'auth/approval-routes.ts has the delete route')
  assert.equal(isApprovalRoute(del.example, 'DELETE'), true)
})

test('the other routes the app uses still carry it, and reads never do', () => {
  for (const [path, method] of [['/api/inbox/resolve', 'POST'], ['/api/away/abc', 'PUT'], ['/api/feed/wrapped/suggestions/s1/apply', 'POST'], ['/api/feed/wrapped/suggestions/s1/decline', 'POST'], ['/api/chat/approvals', 'POST']]) {
    assert.equal(isApprovalRoute(path, method), true, `${method} ${path}`)
  }
  assert.equal(isApprovalRoute('/api/inbox/resolve', 'GET'), false)
  assert.equal(isApprovalRoute('/api/todos', 'POST'), false)
})

test('a chat that runs on another computer gets the code with every send, steer and queue change', () => {
  for (const path of ['/api/chat', '/api/chat/steer', '/api/chat/queue', '/api/chat/questions', '/api/hosts/pairings']) assert.equal(isApprovalRoute(path, 'POST'), true, path)
  assert.equal(isApprovalRoute('/api/chat/stop', 'POST'), false)
  assert.equal(isApprovalRoute('/api/hosts', 'GET'), false)
})

test('every Home admin write carries the code, as the bridge gates each one; its reads never do', () => {
  const admin = APPROVAL_ROUTES.filter((r) => String(r.path).startsWith('/api/home/admin/'))
  assert.ok(admin.length >= 9)
  for (const route of admin) assert.equal(isApprovalRoute(route.example || route.path, route.method), true, route.path)
  assert.equal(isApprovalRoute('/api/home/admin/areas/bedroom/delete', 'POST'), true)
  assert.equal(isApprovalRoute('/api/home/admin/registry', 'GET'), false)
  // HA's GET of a flow runs its step again: it carries the code too.
  assert.equal(isApprovalRoute('/api/home/admin/flows/01ABC', 'GET'), true)
  assert.equal(isApprovalRoute('/api/home/admin/flows/01ABC', 'HEAD'), false)
  assert.equal(isApprovalRoute('/api/home/admin/voice/voices?engine=tts.piper&language=en', 'GET'), false)
})

test('a Feed card saved to memory or as a task, and an applied Wrapped suggestion, carry it; explain and collapse never do', () => {
  for (const route of APPROVAL_ROUTES.filter((r) => String(r.path).startsWith('/api/feed/'))) assert.equal(isApprovalRoute(route.example, route.method), true, route.path)
  for (const path of ['/api/feed/cards/c1/memory', '/api/feed/cards/c1/task', '/api/feed/wrapped/suggestions/s1/apply']) assert.equal(isApprovalRoute(path, 'POST'), true, path)
  for (const path of ['/api/feed/cards/c1/explain', '/api/feed/cards/c1/collapse', '/api/feed/wrapped', '/api/feed/refresh']) assert.equal(isApprovalRoute(path, 'POST'), false, path)
})
