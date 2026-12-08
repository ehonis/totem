// What the owner had typed in each conversation, kept in this browser so
// switching chats (or reloading) never throws a half-written message away.

const KEY = 'totem.messages.drafts'
const MAX = 50

function readAll(): Record<string, { text: string; at: number }> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}')
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

export function getDraft(chat: number | string): string {
  return readAll()[String(chat)]?.text || ''
}

export function setDraft(chat: number | string, text: string) {
  const all = readAll()
  if (text.trim()) all[String(chat)] = { text, at: Date.now() }
  else delete all[String(chat)]
  // Keep the newest few; an old abandoned draft is not worth unbounded storage.
  const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at)
  for (const k of keys.slice(MAX)) delete all[k]
  try { localStorage.setItem(KEY, JSON.stringify(all)) } catch {}
}

/** Chats with something typed and unsent, for the list's "Draft" line. */
export function draftChats(): Set<string> {
  return new Set(Object.keys(readAll()))
}
