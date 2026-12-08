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
