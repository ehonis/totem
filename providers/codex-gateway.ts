// What Totem tells Codex about its MCP gateway, beyond the command that starts it.
//
// Codex waits 10 s for a server's start and tool list by default, which the gateway's
// list can outlast while a downstream connects (mcp-gateway.ts, listMs). So the gateway
// gets a minute, and lists after 50 s: Codex may not list again on list_changed, so it
// waits for every server that connects inside the gateway's own 45 s budget. The cost:
// while a downstream hangs, a Codex turn (each starts its own gateway) waits up to that
// budget for its tools, where before it gave up after 10 s and ran with none.
export const CODEX_GATEWAY_STARTUP_SEC = 60
export const CODEX_GATEWAY_LIST_MS = '50000'

/**
 * The `-c` overrides every Totem Codex run adds for each gateway id its config.toml
 * defines (`servers`, as parsed from it; an override on an undefined server stops Codex
 * starting: "invalid transport"). Codex merges them into the configured server:
 * - the start-up wait and list deadline, so a config synced before they were written
 *   still waits for the gateway's list;
 * - with `approve`: `codex exec` runs with approval_policy "never", so it refuses every
 *   MCP tool not marked read-only ("MCP tool call requires approval, but approval policy
 *   is never"): a chat could read Krakatoa but not log a meal. Approve the gateway's tools
 *   for Totem's own runs, leaving the owner's interactive Codex prompting as before. And
 *   name the run token, since Codex hands a stdio server only a few environment variables
 *   and the gateway says which chat run is calling (x-totem-run). Never `env_vars` on a
 *   url server: Codex refuses to start ("env_vars is not supported for streamable_http").
 * With `off`, it is switched off instead (`-c mcp_servers={}` merges and leaves it on).
 */
export function codexGatewayArgs(servers: Record<string, any>, ids: string[], { approve, runEnv, off = false }: { approve: boolean; runEnv: string[]; off?: boolean }): string[] {
  return ids
    .filter((id) => servers[id]?.command || servers[id]?.url)
    .flatMap((id) => {
      // A run that takes no tools (a chat's title) does not start the gateway at all.
      if (off) return ['-c', `mcp_servers.${id}.enabled=false`]
      const stdio = Boolean(servers[id]?.command)
      return [
        ...(stdio ? ['-c', `mcp_servers.${id}.startup_timeout_sec=${CODEX_GATEWAY_STARTUP_SEC}`, '-c', `mcp_servers.${id}.env.MCP_GATEWAY_LIST_MS="${CODEX_GATEWAY_LIST_MS}"`] : []),
        ...(approve ? ['-c', `mcp_servers.${id}.default_tools_approval_mode="approve"`] : []),
        ...(approve && stdio ? ['-c', `mcp_servers.${id}.env_vars=${JSON.stringify(runEnv)}`] : []),
      ]
    })
}
