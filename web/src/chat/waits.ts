// What a chat's agent is waiting for (`waits` on the chat, chat/waits.ts on the bridge), in
// the words the chats list, the bar over the composer and a wake's notice use. As in T3 Code,
// a waiting chat counts as working (settle.ts isWaiting) and shows "Waiting" on its row.
import type { ChatMessage, ChatWait } from './types'

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** When it is next looked at, in a few words: "next check 3:40 PM", "wakes 9:00 AM", "running". */
export function waitNext(w: ChatWait, now: number): string {
  if (w.waking) return 'over: wakes the chat when its reply ends'
  if (w.running) return 'running'
  if (w.kind === 'time' && w.nextCheckAt) return `wakes ${dayClock(w.nextCheckAt, now)}`
  if (w.nextCheckAt) return w.nextCheckAt <= now ? 'checking soon' : `next check ${dayClock(w.nextCheckAt, now)}`
  return ''
}

function dayClock(at: number, now: number) {
  const d = new Date(at)
  const today = new Date(now)
  if (d.toDateString() === today.toDateString()) return clock(at)
  const tomorrow = new Date(now + 86_400_000)
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${clock(at)}`
  return `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${clock(at)}`
}

/** The row's tooltip: each wait's label and what it checks. */
export function waitsTitle(waits: ChatWait[] | undefined, now: number): string {
  if (!waits?.length) return ''
  return waits.map((w) => {
    const next = waitNext(w, now)
    return `Waiting on ${w.label}\n${w.describe}${next ? ` · ${next}` : ''}${w.lastError ? `\nLast check failed: ${w.lastError}` : ''}`
  }).join('\n\n')
}

/** Whether the owner's Check now does anything for it (a time passes on its own; a running command reports itself). */
export const checkable = (w: ChatWait) => w.kind !== 'time' && !w.running && !w.waking

const OUTCOME: Record<NonNullable<ChatMessage['wake']>['outcome'], string> = {
  met: 'Woke',
  timeout: 'Wait timed out',
  failed: 'Wait could not be checked',
  lost: 'Wait cut off by a restart',
  owner: 'Woken early',
}

/** A wake's notice in the log: "Woke · Customer reply on T1". */
export const wakeHeading = (wake: NonNullable<ChatMessage['wake']>) => `${OUTCOME[wake.outcome] || 'Woke'} · ${wake.label}`

// chat/waits.ts WAKE_DATA_OPEN / WAKE_DATA_MARK: what the check read, fenced, every line marked.
const DATA_OPEN = '----- What the check reported'
const DATA_MARK = '│ '
const NOTE = 'Your note when you started waiting: '

/**
 * What a wake's notice opens to: what the check reported and the agent's note, not
 * Totem's instructions to the agent. The note is the one above the fence (a quoted line
 * is marked, so it never passes for it). A wake written before the fence shows whole.
 */
export function wakeBody(content: string): string {
  const lines = content.split('\n')
  const open = lines.findIndex((l) => l.startsWith(DATA_OPEN))
  if (open < 0) return content.replace(/^\[[^\]]*\]\n?/, '').trim()
  const data: string[] = []
  for (const l of lines.slice(open + 1)) {
    if (l.startsWith(DATA_MARK)) data.push(l.slice(DATA_MARK.length))
    else if (l === DATA_MARK.trimEnd()) data.push('')
    else break
  }
  const note = lines.slice(0, open).find((l) => l.startsWith(NOTE))
  return [data.join('\n').trim(), note].filter(Boolean).join('\n\n')
}
