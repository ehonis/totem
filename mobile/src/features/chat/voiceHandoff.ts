// The voice lane in the app (docs/home.md → Voice): the words the web shows
// (web/src/chat/ModelPicker.tsx VOICE_ACCESS_WHY / VOICE_CLAUDE_NOTE) for a chat a voice
// hand-off started, which stays Supervised on Claude, and for the read-only Voice chat.
export const VOICE_ACCESS_LABEL = 'Supervised (voice hand-off)'
export const VOICE_ACCESS_WHY = 'You started this chat by voice, through the speaker at home. Anyone in the room can speak to it, so it stays Supervised: every connector, browser step or file change waits for your approval here. "Always allow" rules you grant in this chat still apply.'
export const VOICE_CLAUDE_NOTE = 'A chat started by voice runs on Claude, which asks before every step. Whichever account you pick, the reply comes from Claude.'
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
