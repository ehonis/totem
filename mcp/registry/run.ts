// The tools of one chat run, on its own /agent-mcp: the chat's browser, questions and
// private input for the owner, charts, waiting, marking the chat done, changing Totem, and
// Totem's files for a run on another computer. Each is defined beside the code that answers
// it (bridge.ts dispatches them by hand, since most hold the run open); what a run was
// granted decides whether it is offered and how it reads.
//
// Claude and Codex get /agent-mcp directly. Grok Build and OpenCode take no per-run MCP
// flag and reach the same tools through the gateway's `browser` app.
import { browserToolDescriptors } from '../../browser/tools.ts'
import { HANDOFF_TOOL_DESCRIPTOR } from '../../browser/handoff.ts'
import { ASK_TOOL_DESCRIPTOR } from '../../chat/questions.ts'
import { SECRET_DESCRIPTOR } from '../../chat/secrets.ts'
import { CHANGE_TOOL_DESCRIPTORS } from '../../dev/change.ts'
import { PREVIEW_TOOL_DESCRIPTOR, RENDER_TOOL_DESCRIPTOR } from '../../chat/visuals.ts'
import { DONE_TOOL_DESCRIPTOR } from '../../chat/done.ts'
import { WAIT_TOOL_NAMES, waitToolDescriptors } from '../../chat/waits.ts'
import { SERVER_FILE_DESCRIPTORS } from '../../hosts/server-files.ts'
import type { RunFamily, RunToolEntry } from './tool.ts'

/** A tool with one fixed definition, offered to a run whose access has `grant`. */
const offered = (grant: string, definitions: readonly { name: string }[], rest: Partial<RunToolEntry> = {}): RunToolEntry[] =>
  definitions.map((d) => ({ name: d.name, describe: (access) => (access[grant] ? d : null), ...rest }))

// A chat the speaker handed over may use what carries this: never `secrets` or `change`.
const voice = { chat: true } as const

export const run: RunFamily = {
  id: 'browser',
  about: "The chat's browser, questions for the owner, waiting for something then waking the chat, inline charts and changes to Totem itself, via the Totem bridge",
  tools: [
    ...offered('browser', browserToolDescriptors(), { voice }),
    ...offered('handoff', [HANDOFF_TOOL_DESCRIPTOR], { voice }),
    ...offered('ask', [ASK_TOOL_DESCRIPTOR], { voice }),
    ...offered('secrets', [SECRET_DESCRIPTOR]),
    ...offered('change', CHANGE_TOOL_DESCRIPTORS),
    ...offered('visual', [PREVIEW_TOOL_DESCRIPTOR, RENDER_TOOL_DESCRIPTOR], { voice }),
    ...offered('done', [DONE_TOOL_DESCRIPTOR], { voice }),
    // What may be waited on depends on the chat's access, and the description says so.
    ...WAIT_TOOL_NAMES.map((name): RunToolEntry => ({
      name,
      voice,
      describe: ({ wait }) => (wait ? waitToolDescriptors({ command: !!wait.command, reads: wait.reads !== false }).find((d) => d.name === name) : null),
    })),
    // A run on another computer gets /agent-mcp through its runner, never the gateway's copy.
    ...offered('serverFiles', SERVER_FILE_DESCRIPTORS, { gateway: false }),
  ],
}

/** The tools this run's /agent-mcp lists. */
export const runTools = (access: any) => run.tools.map((t) => t.describe(access)).filter(Boolean)
