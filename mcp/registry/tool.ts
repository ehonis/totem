// mcp/registry/tool.ts — what one registry entry is, and the pieces entries share.
//
// Everything an MCP client, the gateway or a voice lane needs to know about a tool is
// in its entry; how it runs is a handler bound to that name at boot (bind.ts). Data and
// rules only: the gateway, a process of its own, loads this too.

/**
 * The four hints of the 2025-06-18 spec, always stated. A client assumes the worst of any
 * it is not told (readOnly false, destructive and openWorld true), so a plain read with no
 * hints was shown as "PUBLIC WRITE · OPEN WORLD · DESTRUCTIVE".
 *   readOnlyHint    — the tool cannot change any state.
 *   destructiveHint — it may overwrite or destroy, rather than only adding.
 *   idempotentHint  — calling it twice with the same arguments changes nothing more.
 *   openWorldHint   — it reaches a third-party system rather than staying local.
 */
export type ToolHints = { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }

/**
 * Where a voice may use the tool. Saying nothing refuses it: anyone in the room can speak
 * to a speaker, so each lane is opened on purpose.
 *   chat    — a chat the speaker handed over, through the gateway (home/voice/outward.ts).
 *             A function decides by the call's arguments.
 *   speaker — the speaker's own quick reads (home/voice/connectors.ts); read-only tools only.
 *   live    — the dashboard's Realtime voice (chat/voice.ts), which lists and runs these.
 */
export type VoiceRule = { chat?: true | ((args: any) => boolean); speaker?: true; live?: true }

export type ToolEntry = {
  name: string
  title: string
  description: string
  inputSchema: any
  outputSchema: any
  annotations: ToolHints
  /** Action-log verb for a tool whose whole effect is one write. Absent when a service or a
   *  stager records its own richer entry: a second line would be noise. */
  audit?: string
  voice?: VoiceRule
}

/** A tool of a chat run's /agent-mcp: its definition depends on what the run was granted. */
export type RunToolEntry = {
  name: string
  /** The tool as this run sees it, or null when the run has no use of it. */
  describe: (access: any) => any | null
  /** False keeps it off the gateway's `browser` app. */
  gateway?: false
  voice?: VoiceRule
}

export type ToolFamily = {
  id: string
  /** How the gateway serves it: in its own process, or from the bridge's /mcp. Absent: only
   *  /mcp has it. */
  gateway?: 'process' | 'bridge'
  /** The gateway's one-line label for the app. */
  about?: string
  /** Its part of the /mcp server's instructions. */
  instructions?: string
  /** Its part of the gateway's. */
  gatewayInstructions?: string
  tools: readonly ToolEntry[]
}

/** The chat run's tools. They are not on /mcp, so they are a family of their own kind. */
export type RunFamily = { id: string; about: string; tools: readonly RunToolEntry[] }

export const ANN = {
  // Local files and in-process state only: habits, the brain, the inbox, logs.
  readLocal: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  // Reads that leave the box — Google, GitHub, and other connected apps.
  readRemote: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  // Creates something new in a third-party account. Additive, so not destructive,
  // but NOT idempotent: calling it twice makes two of them.
  addRemote: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  // Overwrites fields on something that already exists in a third-party account.
  editRemote: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  // Appends to a local file. Never overwrites — that mode does not exist — so
  // this is honestly non-destructive.
  appendLocal: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  // Overwrites local state (a habit day's count).
  editLocal: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  // Sets or removes something local by name: doing it twice changes nothing more.
  replaceLocal: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  // Writes a confirm-only proposal. Nothing runs, nothing external is touched.
  stageLocal: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
}

// Small reusable schema pieces. Third-party object shapes are described but left
// open (`additionalProperties` unset) rather than pinned: declaring an
// outputSchema obliges the server to CONFORM to it, and inventing an exact shape
// for a third-party object is how you promise something you cannot keep.
export const S_STR = { type: 'string' }
// The sentence to relay to the owner.
export const S_TELL_OWNER = { type: 'string', description: 'One sentence to pass on to the owner, as written.' }
export const S_NUM = { type: 'number' }
export const S_BOOL = { type: 'boolean' }
export const S_OBJ = { type: 'object' }
export const S_LIST = (desc: string) => ({ type: 'array', items: S_OBJ, description: desc })
// Present on every result, because mcpResult stamps it. The one field it is
// always safe to mark required.
export const out = (properties: Record<string, any>, { required = ['fetchedAt'] }: { required?: string[] } = {}) => ({
  type: 'object',
  properties: { fetchedAt: { type: 'string', description: 'ISO timestamp of this read. Use it to tell a fresh result from one seen earlier.' }, ...properties },
  required,
})

/** The same promise for services that stamp `fetchedAt` themselves: it and `required` are always there. */
export const output = (properties: Record<string, any>, required: string[] = []) => ({
  type: 'object', properties: { fetchedAt: S_STR, ...properties }, required: ['fetchedAt', ...required],
})

/** The part of an entry a client is sent. Voice rules and audit verbs stay here. */
export const descriptor = ({ name, title, description, inputSchema, outputSchema, annotations }: ToolEntry) =>
  ({ name, title, description, inputSchema, outputSchema, annotations })
