// The bridge as the Connections page sees it, for its tests: a few servers in every
// state, two accounts, a source, built-in data and a Claude connector.
const http = (id: string, name: string, url: string, enabled = true) => ({ id, name, transport: 'http', url, enabled })
const source = (id: string, label: string) => ({
  source: id, kind: id, instance: null, label, via: null, state: 'ok', lastRunAt: null, lastOkAt: null, lastErrorAt: null, failures: 0, failingSince: null, error: null, rows: null,
})

export const CONNECTIONS = [
  http('vercel', 'Vercel', 'https://mcp.vercel.com/'),
  http('krakatoa', 'krakatoa', 'https://krakatoa.example.com/mcp'),
  http('team-wiki', 'team-wiki', 'https://wiki.example.com/mcp', false),
]

/** GET answers by path; a function answers each time it is asked. */
export function bridgeAnswers(): Record<string, any> {
  return {
    '/api/mcp': { mcpMode: 'gateway', connections: CONNECTIONS, providers: [] },
    '/api/mcp/catalog': { catalog: [
      { id: 'vercel', name: 'Vercel', category: 'Developer', description: 'Deployments and logs.', transport: 'http', url: 'https://mcp.vercel.com/', auth: 'oauth' },
      { id: 'canva', name: 'Canva', category: 'Design', description: 'Designs and exports.', transport: 'http', url: 'https://mcp.canva.com/mcp', auth: 'oauth' },
      { id: 'slack', name: 'Slack', category: 'Communication', description: 'Channels and messages.', transport: 'stdio', auth: 'apikey', fields: [] },
    ], categories: [] },
    '/api/mcp/gateway/status': { ok: true, totalTools: 17, servers: [
      { id: 'vercel', ok: false, needsAuth: true }, { id: 'krakatoa', ok: true, toolCount: 12 }, { id: 'tasks', ok: true, builtin: true, toolCount: 5 },
    ] },
    '/api/sources': { generatedAt: '2026-12-01T12:00:00.000Z', disabled: null, sources: [source('weather', 'Weather')] },
    '/api/gmail/accounts': { configured: true, accounts: [{ label: 'home', email: 'sam@example.com', status: 'ok' }] },
    '/api/drive/accounts': { configured: true, accounts: [{ label: 'home', email: 'sam@example.com', status: 'ok' }] },
    '/api/calendar/accounts': { configured: true, accounts: [] },
    '/api/whoop/status': { configured: true, connected: true, state: 'ready', scopes: [], missingScopes: [] },
    '/api/strava/status': { configured: true, connected: true, state: 'ready', scopes: [], missingScopes: [] },
    '/api/finance/status': { configured: false, environment: 'production', itemsUsed: 0, institutions: [] },
    '/api/home/status': { configured: true, connected: true, haVersion: '2026.11.2', error: null },
    '/api/studio': { dataConnections: [{ id: 'news', name: 'News', provider: 'Google News', description: '', enabled: true }] },
    '/api/claude-tools': {
      servers: [{ name: 'claude.ai Figma', prefix: 'mcp__figma', source: 'claudeai', status: 'connected', accounts: ['claude'], enabled: true, enabledCount: 2, tools: [{ name: 'get_design', enabled: true }, { name: 'export_frame', enabled: true }] }],
      accounts: { claude: { pulledAt: '2026-12-01T12:00:00.000Z', error: null, servers: 1 } }, claudeAccounts: [{ id: 'claude', name: 'Claude' }],
    },
    '/api/connections/icons': { icons: {} },
  }
}
