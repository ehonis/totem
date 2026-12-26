// The owner's other services, reached through Totem's own MCP client. On /mcp only.
import { ANN, S_BOOL, S_LIST, S_NUM, S_OBJ, S_STR, out, type ToolFamily } from './tool.ts'

export const connections: ToolFamily = {
  id: 'connections',
  instructions: [
    'THE OTHER APPS. Totem is also an MCP client to the owner\'s other services — Google',
    'Calendar, Plaud, GitHub and Vercel among them — and totem_list_connections /',
    'totem_call_connection reach all of their tools through this one connection. Those are the',
    'escape hatch for anything the dedicated totem_* tools do not cover; prefer a totem_* tool when',
    'one exists, because it is shaped for his data. Some connection tools write, so read the tool\'s',
    'own description before calling it.',
  ].join('\n'),
  tools: [
    {
      name: 'totem_list_connections',
      title: 'List connected apps',
      description:
        'List the app MCP servers Totem is connected to (Google Calendar, Plaud, GitHub, Vercel, '
        + 'and anything else the owner has wired up) and the tools each one exposes. Returns tool NAMES only by '
        + 'default, because the full set is hundreds of schemas. Pass a server id to get that server\'s full input '
        + 'schemas, then call totem_call_connection. Prefer the dedicated totem_* tools where one exists — '
        + 'they are faster and already shaped for the owner\'s data.',
      inputSchema: {
        type: 'object',
        properties: {
          server: { type: 'string', description: 'A server id from a previous call. Returns full tool schemas for just that server.' },
          refresh: { type: 'boolean', description: 'Reconnect to every downstream instead of using the cached pool. Slow — only when a server was just authorised or is misbehaving.' },
        },
        additionalProperties: false,
      },
      outputSchema: out({
        servers: S_LIST('Per server: server, ok, transport, toolCount, tools[] (names only), needsAuth, timedOut and phase (a server that did not answer initialize or tools/list in time), error.'),
        serverCount: S_NUM, totalTools: S_NUM,
        detail: { ...S_STR, description: 'How to get schemas for one server.' },
        server: { ...S_STR, description: 'Set when a single server was requested.' },
        tools: S_LIST('That server\'s tools WITH input schemas, when a server was named.'),
      }),
      annotations: ANN.readRemote,
    },
    {
      name: 'totem_call_connection',
      // The downstream tool is unknown from here and many of them write, so this
      // has to be marked as the most dangerous thing it could be.
      title: 'Call a connected app',
      description:
        'Call a tool on one of Totem\'s connected app servers. Get the server and tool names from '
        + 'totem_list_connections, and that server\'s input schema before you call — arguments are passed '
        + 'straight through and a wrong shape is the downstream\'s error, not Totem\'s. These reach live '
        + 'third-party accounts and some of them WRITE, so read the tool description before calling it.',
      inputSchema: {
        type: 'object',
        properties: {
          server: { type: 'string', description: 'Server id, e.g. "google-calendar", "plaud", "github". Required.' },
          tool: { type: 'string', description: 'Tool name on that server, unnamespaced, e.g. "list-events". Required.' },
          arguments: { type: 'object', description: 'Arguments object for that tool, matching its input schema.' },
        },
        required: ['server', 'tool'],
        additionalProperties: false,
      },
      outputSchema: out({
        ok: { ...S_BOOL, description: 'False when the downstream refused or the tool name was wrong.' },
        server: S_STR, tool: S_STR,
        result: { ...S_OBJ, description: 'The downstream tool\'s own MCP result, passed through unchanged.' },
        error: S_STR,
        availableTools: { type: 'array', items: S_STR, description: 'On an unknown tool name, that server\'s real tool list.' },
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      audit: 'connection.call',
    },
  ],
}
