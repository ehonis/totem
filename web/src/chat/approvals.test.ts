import { describe, expect, it } from 'vitest'
import { approvalAction, approvalLabel, approvalOptions, approvalOutcome, approvalRequest, pendingApproval } from './approvals'
import type { ApprovalPart, ChatMessage } from './types'

const part = (id: string, status: ApprovalPart['status'], extra: Partial<ApprovalPart> = {}): ApprovalPart => ({ type: 'approval', id, tool: 'Bash', title: 'Ran a command', detail: 'touch x', status, ...extra })
const reply = (id: string, parts: ApprovalPart[], status: ChatMessage['status'] = 'streaming'): ChatMessage => ({ id, role: 'assistant', content: '', createdAt: 0, parts, status })

describe('approvals', () => {
  it('finds the request still waiting in a running reply', () => {
    expect(pendingApproval({ messages: [reply('a', [part('x', 'approved'), part('y', 'pending')])] })?.part.id).toBe('y')
    expect(pendingApproval({ messages: [reply('a', [part('x', 'pending')], 'done')] })).toBeNull()
    expect(pendingApproval(null)).toBeNull()
  })
  it('offers Always allow unless Claude says no standing grant', () => {
    expect(approvalOptions({}).more.map((o) => o.decision)).toEqual(['acceptForSession', 'cancel'])
    expect(approvalOptions({ once: true }).more.map((o) => o.decision)).toEqual(['cancel'])
    expect(approvalOptions({}).primary.map((o) => o.decision)).toEqual(['decline', 'accept'])
  })
  it('says what happened', () => {
    expect(approvalOutcome({ status: 'declined', feedback: 'use tmp' })).toBe('Declined: use tmp')
    expect(approvalOutcome({ status: 'approved', decision: 'acceptForSession' })).toBe('Approved for this chat')
    expect(approvalOutcome({ status: 'approved', decision: 'accept', unsaved: true })).toBe('Approved, but not saved for this chat')
    expect(approvalOutcome({ status: 'expired' })).toMatch(/Expired/)
  })
})

describe('what an approval is called', () => {
  it('names the kind of thing asked', () => {
    const label = (tool: string, app?: string) => approvalLabel({ tool, app })
    expect(label('Bash')).toBe('Command approval')
    expect(label('Edit')).toBe('File change approval')
    expect(label('Read')).toBe('File read approval')
    expect(label('WebFetch')).toBe('Web access approval')
    expect(label('mcp__totem-gateway__drive__sheet_write', 'Drive')).toBe('App access approval')
    expect(label('Something')).toBe('Permission request')
  })
  it('names the action, so trashing a file never reads like opening it', () => {
    expect(approvalAction({ tool: 'mcp__gdrive__trash_file', app: 'Google Drive', title: 'Trash file', detail: 'Taxes.pdf' })).toBe('Trash file')
    expect(approvalAction({ tool: 'mcp__totem-gateway__t3code__delete_thread', title: 'Removed thread', detail: 't1' })).toBe('Delete thread · T3code')
    expect(approvalAction({ tool: 'mcp__claude_ai_Microsoft_365__outlook_send_mail', title: 'Outlook send mail' })).toBe('Outlook send mail · Microsoft 365')
    expect(approvalAction({ tool: 'CronCreate', title: 'Cron create', detail: 'do x' })).toBe('Cron create')
    expect(approvalAction({ tool: 'Bash', title: 'Ran a command', detail: 'touch x' })).toBe('')
  })
  it('shows a command whole and offers what a detail leaves out', () => {
    const input = 'x'.repeat(480) + ' && rm -rf ~/projects'
    expect(approvalRequest({ tool: 'Bash', title: 'Ran a command', detail: input.slice(0, 399) + '…', input })).toEqual({ text: input, more: '', cut: false })
    // Cut by the bridge, then shorter still once a secret in it was masked.
    expect(approvalRequest({ tool: 'Bash', title: 'Ran a command', detail: '', input: `${input}…` }).cut).toBe(true)
    expect(approvalRequest({ tool: 'Write', title: 'Wrote', detail: '/a.ts', input: '{"content":"b"}' }).more).toBe('{"content":"b"}')
    expect(approvalRequest({ tool: 'Bash', title: 'Ran', input: 'x'.repeat(4000) }).cut).toBe(true)
  })
})
