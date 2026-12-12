export const VOICE_ACCESS_LABEL = 'Full access (voice hand-off)'
export const VOICE_ACCESS_WHY = 'Chats started on the home speaker run commands and edit files without asking for approval. Full access also applies when you type here.'
export const VOICE_CHAT_TITLE = 'What you said to the speaker at home'
export const VOICE_CHAT_NOTE = 'Spoken transcripts and Totem’s answers, kept for 30 days. Read-only: ask by voice, or start a chat to follow up.'

// What the bridge refuses for the Voice chat (bridge.mjs `isVoiceChat`): delete, a new
// title, a move into a project (its filing is dropped) and totems brought in. Menus
// leave them out rather than offer what comes back refused.
const VOICE_REFUSED = new Set(['delete', 'retitle', 'move'])

type MenuItem = { id?: string; title?: string; subactions?: MenuItem[] }

/** `actions` for chat `t`, without what the bridge refuses for the Voice chat. */
export function voiceChatActions<A extends MenuItem>(t: { kind?: string } | null | undefined, actions: A[]): A[] {
  if (t?.kind !== 'voice') return actions
  const out: A[] = []
  for (const a of actions) {
    if (a.id && VOICE_REFUSED.has(a.id)) continue
    if (!a.subactions) { out.push(a); continue }
    const subactions = voiceChatActions(t, a.subactions as A[])
    // An inline group left with nothing in it goes too.
    if (!subactions.length && !a.title) continue
    out.push({ ...a, subactions })
  }
  return out
}
