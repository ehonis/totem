// Only the sign-in the Feed reads X with: nothing reads, posts, likes or follows on X from a
// chat. Listed only where there is a browser (x/mcp.ts).
import { ANN, S_BOOL, S_NUM, S_STR, output, type ToolFamily } from './tool.ts'

const NULLABLE_S = { type: ['string', 'null'] }
const STATUS = {
  connected: S_BOOL,
  state: { ...S_STR, description: 'connected, not-signed-in, signed-out (X ended the session) or unavailable (no browser).' },
  nextStep: { ...NULLABLE_S, description: 'What to do when not connected.' },
}
const NONE = { type: 'object', properties: {}, additionalProperties: false }

export const x: ToolFamily = {
  id: 'x',
  gateway: 'bridge',
  about: 'The Feed\'s read-only X sign-in, via the Totem bridge',
  gatewayInstructions: 'x__* (when present) only save or forget the X sign-in the Feed reads a few profiles with: '
    + 'nothing posts, likes, follows or replies on X.',
  tools: [
    {
      name: 'totem_x_get_status',
      title: 'X connection status',
      description: 'Whether Totem is signed in to the owner\'s X account for the Feed\'s read-only X source, and how many of the hour\'s page reads are left.',
      inputSchema: NONE,
      annotations: ANN.readLocal,
      voice: { chat: true, speaker: true, live: true },
      outputSchema: output({ ...STATUS, signedInAt: NULLABLE_S, lastReadAt: NULLABLE_S, lastError: NULLABLE_S, pagesLastHour: S_NUM, pageLimit: S_NUM }, ['connected', 'state']),
    },
    {
      name: 'totem_x_sign_in',
      title: 'Save the X sign-in from this chat\'s browser',
      description:
        'Connect X for the Feed using the sign-in in this chat\'s browser. Only works in a chat: first open https://x.com/i/flow/login '
        + 'with preview_open and call preview_handoff so the owner signs in himself in the browser panel (never type his password), '
        + 'then call this. It copies only X\'s cookies, keeps them on this machine, and checks them with one read of a profile page. '
        + 'Totem only ever reads X; it never likes, posts, follows or replies.',
      inputSchema: NONE,
      annotations: ANN.editRemote,
      voice: { chat: true, live: true },
      outputSchema: output({ ...STATUS, signedInAt: NULLABLE_S, checked: S_STR }, ['connected', 'state']),
    },
    {
      name: 'totem_x_sign_out',
      title: 'Forget the X sign-in',
      description: 'Delete the X sign-in Totem keeps. Only when the owner asks.',
      inputSchema: NONE,
      annotations: ANN.replaceLocal,
      voice: { chat: true, live: true },
      outputSchema: output(STATUS, ['connected', 'state']),
    },
  ],
}
