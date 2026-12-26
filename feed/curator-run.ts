// How the Curator's agent runs are locked down (docs/feed.md → Editions and the
// Curator). Its prompts carry untrusted text (RSS, HN, and for a prompt the open
// web), so a run gets no tool that could act on what it reads:
//
// - picking, notes and the taste profile: no tools at all (`--tools ""`) and no
//   MCP server, no hooks, no saved session;
// - a prompt from the box: Claude Code's WebSearch and WebFetch only, still no MCP
//   server, no shell, no file writes, no hooks, no saved session.
//
// Only Claude Code can be held to that. Codex's read-only sandbox still loads every
// MCP server in its config.toml (Totem's gateway included, whose read tools can
// send what they read outward), and Grok Build, OpenCode and Antigravity have no
// per-tool switch at all. So the Curator runs on a Claude account or not at all:
// the totem's own account when it is Claude, else the first Claude account, else
// it refuses, and the Feed keeps its free edition ranked without a model.
// Pure, so the policy is tested without the bridge (feed/curator-run.test.ts).

/** Claude Code args for a prompt's web search: two tools, nothing else loaded. */
export const FEED_WEB_CLAUDE_ARGS = Object.freeze([
  '--tools', 'WebSearch,WebFetch',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--settings', '{"disableAllHooks":true}',
])

/** The only tools a web run may use without asking (a print-mode run cannot ask). */
export const FEED_WEB_ALLOWED_TOOLS = Object.freeze(['WebSearch', 'WebFetch'])

export class CuratorUnavailable extends Error {
  code = 'NO_CURATOR_ACCOUNT'
}

/**
 * The account a Curator run uses: the totem's own when it is an enabled Claude
 * account, else the first enabled Claude account. Never another driver, and never
 * an account the owner switched off. `instances` is the enabled accounts.
 */
export function pickCuratorProvider({ preferred, instances = [], driverOf }: {
  preferred: string | null
  instances?: { id: string; driver: string }[]
  driverOf?: (id: string) => string | undefined
}): string {
  const isClaude = (i: { id: string; driver: string }) => (i.driver || driverOf?.(i.id)) === 'claude'
  const claude = (instances.find((i) => i.id === preferred && isClaude(i)) || instances.find(isClaude))?.id
  if (!claude) throw new CuratorUnavailable('The Feed\'s Curator needs a Claude account (Settings → Providers): only Claude Code can be run with no tools, or with web search alone.')
  return claude
}

/**
 * runAgent options for one Curator run. `web`: WebSearch and WebFetch only;
 * otherwise no tools. Both are read-only, never fall back to another CLI, and only
 * a clean finish counts.
 */
export function curatorRunOptions({ provider, model = null, effort = null, web }: { provider: string; model?: string | null; effort?: string | null; web: boolean }) {
  return {
    provider,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    readOnly: true,
    readTools: true,
    ...(web ? { webTools: true } : { toolless: true }),
    noFallback: true,
    timeoutMs: web ? 5 * 60_000 : 3 * 60_000,
  }
}
