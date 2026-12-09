// home/voice/outward.ts — what a chat started by voice may call (docs/home.md → Voice).
//
// Voice chats run in Full access (the owner's decision), so nothing waits on an
// approval card. His other rule still holds: an outward send stays an inbox proposal
// he accepts in the dashboard, never something a voice in the room can make happen.
// So a voice run's gateway tools are an allowlist (TOTEM_RUN_VOICE): Totem's own servers
// (their propose_* tools stage), less the few that start another agent or post
// publicly; any other server's tool only when it reads. A Full-access shell can still
// reach what the bridge's user can (AGENTS.md → Gotchas).
import { readOnlyTool, nameSaysWrite } from '../../chat/waits.ts'

/** The environment variable that marks a voice hand-off run for the gateway. */
export const VOICE_RUN_ENV = 'TOTEM_RUN_VOICE'

// Totem's own tools that reach past the voice chat: a run elsewhere (a new chat with
// `start`, a totem asked or invited) carries none of these limits, and Strava posts.
const BUILTIN_REFUSED = new Set(['totems__ask', 'totems__invite', 'strava__create_activity', 'strava__update_activity', 'strava__update_athlete'])

/**
 * Why a voice run may not make this call, or null when it may.
 * `namespaced`: the gateway name (`github__create_pull_request`); `builtin`: the server
 * is one of Totem's own; `tool`: the tool as the target server lists it (annotations).
 */
export function voiceRefusal({ namespaced, builtin, tool = null, args = {} }: { namespaced: string; builtin: boolean; tool?: any; args?: any }) {
  if (builtin) {
    const starts = namespaced === 'threads__create' && String(args?.start ?? '').trim()
    return starts || BUILTIN_REFUSED.has(namespaced) ? refusal(namespaced) : null
  }
  // A server's readOnlyHint is its own word: a name that says it writes is refused anyway.
  return readOnlyTool({ ...(tool || {}), name: namespaced }) && !nameSaysWrite(namespaced) ? null : refusal(namespaced)
}

function refusal(name) {
  return `${name} is not available in a chat started by voice: anyone in the room can speak to the speaker, so anything that sends, posts, changes another service or starts another agent waits for the owner. Stage it instead (propose_email, propose_message) or tell him it is ready to do from Totem.`
}
