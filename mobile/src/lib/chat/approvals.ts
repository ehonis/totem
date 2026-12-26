// Tool calls waiting on the owner's approval (chat/approvals.mjs on the bridge).
// T3 Code's pending approvals: the request shows in the reply where it was asked
// (features/chat/ApprovalRow.tsx) with Decline and Approve, and "Always allow in this chat" and
// "Cancel turn" under More. While one waits, a message sent from the composer
// declines it and tells the agent why (T3's "send feedback to decline").
import type { ApprovalDecision, ApprovalPart, ChatMessage, ChatThread } from './types'

/** The oldest request still waiting in a chat, and the reply it belongs to. */
export function pendingApproval(t: Pick<ChatThread, 'messages'> | null | undefined): { message: ChatMessage; part: ApprovalPart } | null {
  for (const message of t?.messages || []) {
    if (message.role !== 'assistant' || message.status !== 'streaming') continue
    const part = message.parts?.find((p): p is ApprovalPart => p.type === 'approval' && p.status === 'pending')
    if (part) return { message, part }
  }
  return null
}

/** What kind of thing is being asked, in T3 Code's words: the tool's own title is written for a call that ran. */
export function approvalLabel(part: Pick<ApprovalPart, 'tool' | 'app'>): string {
  if (part.app || part.tool.startsWith('mcp__')) return 'App access approval'
  if (/^(Bash|BashOutput|PowerShell|KillShell|KillBash)$/.test(part.tool)) return 'Command approval'
  if (part.tool === 'Write') return 'File write approval'
  if (/^(Edit|MultiEdit|NotebookEdit)$/.test(part.tool)) return 'File change approval'
  if (/^(Read|Glob|Grep|LS)$/.test(part.tool)) return 'File read approval'
  if (/^Web(Fetch|Search)$/.test(part.tool)) return 'Web access approval'
  return 'Permission request'
}

/**
 * The action asked for, beside the label: "Trash file" and "Read file" must never look alike. Left
 * out where the label and the detail say it (a command, a file edit). An app's call goes by the
 * tool's own name and its app's: the title is written for a card that ran, and reads "Removed
 * thread" for archive_thread and delete_thread alike.
 */
export function approvalAction(part: Pick<ApprovalPart, 'tool' | 'app' | 'title' | 'detail'>): string {
  const label = approvalLabel(part)
  if (part.tool.startsWith('mcp__')) {
    const words = (s: string) => s.replace(/^claude_ai_/, '').replace(/[_-]+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase())
    const [name, app] = part.tool.split('__').slice(1).reverse()
    return [words(name), part.app ? '' : words(app || '')].filter(Boolean).join(' · ')
  }
  const says = part.detail && part.detail !== part.title && label !== 'App access approval' && label !== 'Permission request'
  return says || part.title === label ? '' : part.title || ''
}

/** What is asked for: `text` at once, and `more` when the call holds something the text leaves out. The bridge cuts a command's `detail` short, so its `input` is the one shown. */
export function approvalRequest(part: Pick<ApprovalPart, 'tool' | 'app' | 'title' | 'detail' | 'input'>): { text: string; more: string; cut: boolean } {
  const detail = part.detail && part.detail !== part.title ? part.detail : ''
  const input = part.input || ''
  const command = approvalLabel(part) === 'Command approval'
  const text = command ? input || detail : detail || input
  const more = !command && detail && input && input !== detail ? input : ''
  return { text, more, cut: input.length >= INPUT_MAX || input.endsWith('…') }
}
/** The bridge keeps this much of a call and ends a cut one in "…"; masking a secret can shorten it after that. */
const INPUT_MAX = 4000
export const CUT_NOTE = 'This is only the start: the call is too long to show whole.'

export interface ApprovalOption { decision: ApprovalDecision; label: string }

/** Decline and Approve as buttons; the rest under More. No standing grant when Claude says so. */
export function approvalOptions(part: Pick<ApprovalPart, 'once'>): { primary: ApprovalOption[]; more: ApprovalOption[] } {
  return {
    primary: [{ decision: 'decline', label: 'Decline' }, { decision: 'accept', label: 'Approve' }],
    more: [
      ...(part.once ? [] : [{ decision: 'acceptForSession' as const, label: 'Always allow in this chat' }]),
      { decision: 'cancel', label: 'Cancel turn' },
    ],
  }
}

/** What happened to a request, in a few words, for the transcript. */
export function approvalOutcome(part: Pick<ApprovalPart, 'status' | 'decision' | 'feedback' | 'unsaved'>): string {
  switch (part.status) {
    case 'pending': return 'Waiting for approval'
    case 'approved': return part.unsaved ? 'Approved, but not saved for this chat' : part.decision === 'acceptForSession' ? 'Approved for this chat' : 'Approved'
    case 'declined': return part.feedback ? `Declined: ${part.feedback}` : 'Declined'
    case 'cancelled': return 'Cancelled'
    default: return 'Expired: the reply that asked has ended'
  }
}

/** The composer's hint while a request waits: what sending a message will do. */
export const DECLINE_PLACEHOLDER = 'Send feedback to decline this request'
