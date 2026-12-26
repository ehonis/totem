import { test } from 'node:test'
import assert from 'node:assert/strict'
import { approvalAction, approvalRequest } from './approvals.ts'

test('an approval names the action: trashing a file never reads like opening it', () => {
  const app = { tool: 'mcp__gdrive__trash_file', app: 'Google Drive', title: 'Trash file', detail: 'Taxes.pdf' }
  assert.equal(approvalAction(app), 'Trash file')
  assert.equal(approvalAction({ tool: 'mcp__totem-gateway__t3code__delete_thread', title: 'Removed thread', detail: 't1' }), 'Delete thread · T3code')
  assert.equal(approvalAction({ tool: 'mcp__claude_ai_Microsoft_365__outlook_send_mail', title: 'Outlook send mail' }), 'Outlook send mail · Microsoft 365')
  assert.equal(approvalAction({ tool: 'CronCreate', title: 'Cron create', detail: 'do x' }), 'Cron create')
  assert.equal(approvalAction({ tool: 'Bash', title: 'Ran a command', detail: 'touch x' }), '')
  assert.equal(approvalAction({ tool: 'Bash', title: 'Ran a command' }), 'Ran a command')
})

test('a command is shown whole, and what a detail leaves out is offered', () => {
  const input = 'x'.repeat(480) + ' && rm -rf ~/projects'
  assert.deepEqual(approvalRequest({ tool: 'Bash', title: 'Ran a command', detail: input.slice(0, 399) + '…', input }), { text: input, more: '', cut: false })
  // Cut by the bridge, then shorter still once a secret in it was masked.
  assert.equal(approvalRequest({ tool: 'Bash', title: 'Ran a command', detail: '', input: `${input}…` }).cut, true)
  assert.deepEqual(approvalRequest({ tool: 'Write', title: 'Wrote', detail: '/a.ts', input: '{"content":"b"}' }), { text: '/a.ts', more: '{"content":"b"}', cut: false })
  assert.equal(approvalRequest({ tool: 'Bash', title: 'Ran', input: 'x'.repeat(4000) }).cut, true)
})
