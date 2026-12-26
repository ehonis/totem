// What an inbox card says about its proposal: the accept button's words and the chips
// under its title. Kept apart from the screen so it can be tested.

export const ACTION_LABEL: Record<string, string> = {
  todo: 'Add task', calendar: 'Add event', away: 'Add time away',
  github: 'File issue', agent: 'File issue', command: 'Run command', prompt: 'Open in T3 Code',
  imessage: 'Send message', email: 'Send email', linkedin: 'Mark done', skill: 'Write section',
}

// Chips summarise the line; anything long or verbatim (the issue body, the gh
// command, the raw inbox line) belongs in the details drop-down instead.
// For a drafted message, `recipient` is the chip; `to` (a chat guid) and the text
// file path are noise.
// `thread` and `run` name the chat that staged it (chat/inbox-outcome.mjs), noise on a chip.
// A LinkedIn card's link and file are shown on the card itself.
const CHIP_SKIP = new Set(['when', 'src', 'prompt', 'prompt_ref', 'issue', 'source', 'to', 'message', 'email', 'thread', 'run', 'card', 'target'])

export function metaLabel(key: string, kind: string) {
  if (key === 'recipient') return 'To'
  if (key === 'when' && kind === 'todo') return 'Due'
  return key.charAt(0).toUpperCase() + key.slice(1)
}

export function metaEntries(item: any): [string, string][] {
  const out: [string, string][] = []
  if (item.when) out.push(['when', item.when])
  if (item.src) out.push(['src', item.src])
  if (item.meta?.repo) out.push(['repo', item.meta.repo])
  if (item.meta?.type) out.push(['type', item.meta.type])
  for (const [k, v] of Object.entries(item.meta || {})) {
    if (CHIP_SKIP.has(k) || !v || out.some(([seen]) => seen === k)) continue
    out.push([k, String(v)])
  }
  return out
}
