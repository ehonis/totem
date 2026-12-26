import React, { useEffect, useState } from 'react'
import { api, AuthError } from '../api'
import { Hi, ArrowPathIcon, ChevronDownIcon } from '../icons'
import { displayName } from '../connections/names'
import { claudeMatches } from '../connections/search'

// Claude's own connectors (claude.ai connectors, its MCP servers, plugins) and a
// switch for each server and tool. Pulled from Claude Code itself; whatever is
// on may run in chats without a permission prompt, whatever is off is denied
// (providers/claude-tools.ts).

interface ToolRow { name: string; enabled: boolean }
interface ServerRow {
  name: string
  prefix: string
  source: string
  status: string
  accounts: string[]
  enabled: boolean
  enabledCount: number
  tools: ToolRow[]
}
interface Payload {
  servers: ServerRow[]
  accounts: Record<string, { pulledAt: string | null; error: string | null; servers: number }>
  claudeAccounts: { id: string; name: string }[]
}

const SOURCE_LABEL: Record<string, string> = { claudeai: 'claude.ai connector', plugin: 'Plugin', user: 'MCP server', project: 'Project MCP', local: 'MCP server' }
const STATUS_LABEL: Record<string, string> = { 'needs-auth': 'Needs sign-in', pending: 'Was still connecting', failed: 'Failed' }

const shownName = (s: { name: string }) => displayName(s.name.replace(/^claude\.ai\s+/i, '').replace(/^plugin:[^:]+:/, ''))

/** The connectors a search on the Connections page finds; one found by a tool keeps only the tools that match. */
export const claudeToolMatches = (query: string, servers: ServerRow[] | undefined) => claudeMatches<ServerRow>(query, servers || [], shownName)

function ago(iso: string | null) {
  if (!iso) return 'never'
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`
}

function Switch({ on, disabled, label, onChange }: { on: boolean; disabled?: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button type="button" className={`provider-switch ${on ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(!on)} aria-pressed={on} aria-label={label} title={label}>
      <span />
    </button>
  )
}

interface ClaudeToolsPanelProps {
  onAuthError?: () => void
  /** The page's search. */
  query?: string
  /** Told each time the connectors load, so the page can count what a search finds. */
  onLoad?: (servers: ServerRow[]) => void
}

export default function ClaudeToolsPanel({ onAuthError, query = '', onLoad }: ClaudeToolsPanelProps) {
  const [data, setData] = useState<Payload | null>(null)
  const [pulling, setPulling] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)

  const fail = (e: any) => { if (e instanceof AuthError) onAuthError?.(); else setError(e?.message || String(e)) }
  useEffect(() => { api<Payload>('/api/claude-tools').then(setData).catch((e) => { fail(e); onLoad?.([]) }) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (data) onLoad?.(data.servers) }, [data, onLoad])

  async function pull() {
    setPulling(true); setError('')
    try { setData(await api<Payload>('/api/claude-tools/pull', { method: 'POST' })) } catch (e) { fail(e) } finally { setPulling(false) }
  }
  async function toggle(body: { server?: string; tool?: string; all?: boolean; enabled: boolean }) {
    setBusy(true); setError('')
    try {
      setData(await api<Payload>('/api/claude-tools/toggle', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    } catch (e) { fail(e) } finally { setBusy(false) }
  }

  const servers = claudeToolMatches(query, data?.servers)

  const accounts = data?.claudeAccounts || []
  const pulls = accounts.map((a) => ({ ...a, ...(data?.accounts[a.id] || { pulledAt: null, error: null, servers: 0 }) }))
  const total = (data?.servers || []).reduce((n, s) => n + s.tools.length, 0)
  const on = (data?.servers || []).reduce((n, s) => n + s.enabledCount, 0)
  const pulledAt = pulls.map((a) => a.pulledAt).filter(Boolean).sort().pop() || null
  const pullMeta = !accounts.length ? 'No Claude account'
    : data?.servers.length ? `${on} of ${total} tools on · updated ${ago(pulledAt)}`
    : pulledAt ? `Updated ${ago(pulledAt)}, nothing found` : 'Not loaded yet'

  return (
    <section className="conn-section claude-tools" id="conn-claude" hidden={!!query && !servers.length}>
      <div className="conn-section-head">
        <h2>Claude tools</h2>
        {!query && <span className="conn-section-meta">{pullMeta}</span>}
        <div className="conn-section-actions" hidden={!!query}>
          {data?.servers.length ? (
            <>
              <button className="btn compact" disabled={busy || on === total} onClick={() => toggle({ all: true, enabled: true })}>All on</button>
              <button className="btn compact" disabled={busy || on === 0} onClick={() => toggle({ all: true, enabled: false })}>All off</button>
            </>
          ) : null}
          <button className="btn compact" disabled={pulling || !accounts.length} onClick={pull}>
            <Hi icon={ArrowPathIcon} size={14} className={pulling ? 'spin' : ''} /> {pulling ? 'Loading…' : data?.servers.length ? 'Update' : 'Load tools'}
          </button>
        </div>
      </div>
      {!query && <p className="conn-section-note">The connectors your Claude account brings. On runs in chats without asking; off is always blocked.</p>}

      {!query && !accounts.length && <p className="app-row-hint">No Claude account is set up. Add one in Settings → Providers.</p>}
      {!query && pulls.filter((a) => a.error || (accounts.length > 1 && !a.pulledAt)).map((a) => (
        <p key={a.id} className={`app-row-hint ${a.error ? 'claude-tools-error' : ''}`}>
          {accounts.length > 1 ? <strong>{a.name}: </strong> : null}{a.error ? `Couldn't load its tools: ${a.error}` : 'Not loaded yet.'}
        </p>
      ))}
      {error && <p className="app-row-hint claude-tools-error">{error}</p>}

      {data?.servers.length ? (
          <div className="conn-list">
            {servers.map((s) => {
              const all = data.servers.find((x) => x.prefix === s.prefix)?.tools.length || 0
              // Found by a tool rather than by name: show which.
              const expanded = open === s.prefix || (!!query && s.tools.length < all)
              return (
                <section key={s.prefix} className={`app-row ${expanded ? 'open' : ''} ${s.enabled ? '' : 'disabled'}`}>
                  <div className="claude-tools-row">
                    <button className="app-row-head" onClick={() => setOpen(open === s.prefix ? null : s.prefix)} aria-expanded={expanded}>
                      <span className="app-row-title">
                        <strong>{shownName(s)}</strong>
                        <span>{SOURCE_LABEL[s.source] || s.source || 'MCP server'}{STATUS_LABEL[s.status] ? ` · ${STATUS_LABEL[s.status]}` : ''}</span>
                      </span>
                      <span className="app-row-status">
                        {!s.enabled ? <span className="app-row-chip">Off</span>
                          : all && s.enabledCount < all ? <span className="app-row-count">{s.enabledCount} of {all} on</span> : null}
                      </span>
                      <Hi icon={ChevronDownIcon} size={16} className={`app-row-caret ${expanded ? 'up' : ''}`} />
                    </button>
                    <Switch on={s.enabled} disabled={busy} label={`${s.enabled ? 'Turn off' : 'Turn on'} ${shownName(s)}`} onChange={(v) => toggle({ server: s.name, enabled: v })} />
                  </div>
                  {expanded && (
                    <div className="app-row-body">
                      {s.tools.length ? (
                        <ul className="claude-tools-list">
                          {s.tools.map((t) => (
                            <li key={t.name}>
                              <code>{t.name}</code>
                              <Switch on={t.enabled} disabled={busy} label={`${t.enabled ? 'Turn off' : 'Turn on'} ${t.name}`} onChange={(v) => toggle({ server: s.name, tool: t.name, enabled: v })} />
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="app-row-hint">
                          {s.status === 'needs-auth' ? 'Sign in to this connector in Claude first, then update.' : 'No tools listed yet. The server may still have been connecting; update to list them.'}
                          {s.enabled ? ' While it is on, every tool it offers is allowed.' : ''}
                        </p>
                      )}
                    </div>
                  )}
                </section>
              )
            })}
          </div>
      ) : null}
    </section>
  )
}
