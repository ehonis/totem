// home/voice/outward.ts — what a chat started by voice may call (docs/home.md → Voice).
//
// Voice chats run in Full access (the owner's decision), so nothing waits on an
// approval card. His other rule still holds: an outward send stays an inbox proposal
// he accepts in the dashboard, never something a voice in the room can make happen.
// So a voice run's gateway tools are an allowlist (TOTEM_RUN_VOICE): Totem's own tools
// whose registry entry says `voice.chat` (mcp/registry/; not those that start another
// agent, which would carry none of these limits, or post publicly); any other server's
// tool only when it reads. A Full-access shell can still
// reach what the bridge's user can (AGENTS.md → Gotchas).
import { readOnlyTool, nameSaysWrite } from '../../chat/waits.ts'
import { gatewayTool } from '../../mcp/registry/index.ts'

/** The environment variable that marks a voice hand-off run for the gateway. */
export const VOICE_RUN_ENV = 'TOTEM_RUN_VOICE'

/**
 * Why a voice run may not make this call, or null when it may.
 * `name`: the gateway's listed name (`github__create_pull_request`), never an old one: the
 * gateway has resolved it (`canonicalName`). `builtin`: the server is one of Totem's own.
 * `tool`: the tool the call would reach, under its server's own name (`targetTool`), which
 * is the one judged: the listed name may have lost the word that says it writes.
 */
export function voiceRefusal({ name, builtin, tool = null, args = {} }: { name: string; builtin: boolean; tool?: any; args?: any }) {
  if (builtin) {
    const rule = gatewayTool(name)?.voice?.chat
    return rule === true || (typeof rule === 'function' && rule(args)) ? null : refusal(name)
  }
  // A server's readOnlyHint is its own word: a name that says it writes is refused anyway.
  return readOnlyTool(tool) && !nameSaysWrite(tool.name) ? null : refusal(name)
}

function refusal(name) {
  return `${name} is not available in a chat started by voice: anyone in the room can speak to the speaker, so anything that sends, posts, changes another service or starts another agent waits for the owner. Stage it instead (propose_email, propose_message) or tell him it is ready to do from Totem.`
}
