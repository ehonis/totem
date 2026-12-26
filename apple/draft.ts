// "Draft with Totem" reads other people's messages into a prompt, so it runs
// only where the agent can be given no tools at all: a Claude account, with
// every built-in tool off and no MCP server. Kept here so a test pins both.

/** Claude Code's switches for a run with no tools: `--tools ""` (which also covers tools added later) and no MCP servers. */
export const TOOLLESS_CLAUDE_ARGS = Object.freeze(['--tools', '', '--strict-mcp-config'])

/**
 * The account a draft runs on: the default when it is a Claude account, else the
 * first Claude account, else none (the route answers 409; no other CLI is used).
 */
export function pickDraftProvider({ preferred, instances = [], driverOf }) {
  if (preferred && driverOf(preferred) === 'claude') return preferred
  return instances.find((i) => i.driver === 'claude')?.id || null
}

export function draftInstructions(unsentText: string, context: string) {
  if (!context) return unsentText
    ? `What the owner wants the message to say (turn these words into the message): ${unsentText}`
    : 'Reply to the newest messages naturally. Keep it noncommittal if unsure.'
  return [
    "Follow the owner's request even if it starts a new topic. Use the conversation for tone and relevant details.",
    'Use background to shape the message. Do not repeat the instructions, include every detail by default, or invent events.',
    `Request and background from the owner:\n${context}`,
    unsentText && `Unsent text to work from, where it fits the request:\n${unsentText}`,
  ].filter(Boolean).join('\n\n')
}
