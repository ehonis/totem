import React, { useEffect, useRef, useState, useCallback, useLayoutEffect } from 'react'
import {
  getMcpSettings, getMcpCatalog, addMcpConnection, toggleMcpConnection, setMcpOnDemand,
  removeMcpConnection, setMcpMode, getGatewayStatus, resetGatewayOAuth, AuthError,
  getCalendarAccounts, renameCalendarAccount, removeCalendarAccount, startCalendarAccountAuth,
  getGmailAccounts, renameGmailAccount, removeGmailAccount, startGmailAccountAuth,
  getDriveAccounts, renameDriveAccount, removeDriveAccount, startDriveAccountAuth,
  type SignInKind,
} from '../api'
import { Hi, ArrowPathIcon, CheckCircleIcon, ExclamationTriangleIcon, TrashIcon, WrenchScrewdriverIcon, ChevronDownIcon, CubeIcon, MagnifyingGlassIcon, SquaresPlusIcon, XMarkIcon } from '../icons'
import DataConnectionsPanel, { dataMatches } from './DataConnectionsPanel'
import SourceHealthPanel, { SourceRuns, sourceMatches } from '../sources/SourceHealthPanel'
import { isMcpSource, since, type SourceHealthPayload } from '../sources/health'
import { SERVER_STATES, attentionItems, isRemote, serverState, sortServers, type AttentionItem, type ServerState } from '../connections/state'
import ClaudeToolsPanel, { claudeToolMatches } from './ClaudeToolsPanel'
import { WhoopConnectionRow } from './WhoopConnection'
import { StravaConnectionRow } from './StravaConnection'
import { FinanceConnection } from '../finance/FinanceConnection'
import { pushError, useErrorToast } from '../toast'
import ConnectionIcon from '../connections/ConnectionIcon'
import ConnectionSignIn from '../connections/ConnectionSignIn'
import { displayName } from '../connections/names'
import PasteBack from '../connections/PasteBack'
import { finishesAlone } from '../connections/signin'
import { ACCOUNTS, accountMatches, appFields, customFrom, hostOf, matches } from '../connections/search'
import { CONNECTION_ICON_CHOICES, loadConnectionIcons, resetConnectionIcon, setConnectionFavicon, setConnectionIcon, useConnectionIcon } from '../connections/icons'
import { THREAD_ICONS } from '../chat/threadIcons.gen'
import { uploadFile } from '../chat/api'
import { TI } from '../chat/ui'
import { IconUpload, IconWorld } from '../chat/icons'
import { IntegrationFieldRow, useIntegrations } from './IntegrationsSettings'
import { getHomeStatus } from '../home/api'
import type { HomeStatus } from '../home/types'
// What adding a catalog app will ask for. An app you just sign in to asks for nothing up front.
function addNeeds(auth: string) {
  if (auth === 'apikey') return 'Needs an API key'
  if (auth === 'advanced') return 'Needs setup'
  return ''
}

const ICON_CHOICES = CONNECTION_ICON_CHOICES.filter((name) => THREAD_ICONS[name])

// A connection's icon, as a chat folder's: its own logo, one of the chat icons, an
// uploaded picture, or a website's icon.
function IconField({ id, name }: { id: string; name: string }) {
  const picked = useConnectionIcon(id)
  const [site, setSite] = useState('')
  const [busy, setBusy] = useState(false)
  const input = React.useRef<HTMLInputElement>(null)
  async function run(what: string, fn: () => Promise<void>) {
    setBusy(true)
    try { await fn() } catch (e: any) { pushError(`${what}: ${e.message}`) } finally { setBusy(false) }
  }
  const upload = (file?: File) => file && run("Couldn't use that picture", async () => {
    const up = await uploadFile(file, file.name)
    if (up.kind !== 'image' && !/icon$/.test(up.mime)) throw new Error('that is not a PNG, JPEG, GIF, WebP or ICO image')
    await setConnectionIcon(id, { image: up.id })
  })
  function fetchIcon(e: React.FormEvent) {
    e.preventDefault()
    if (!site.trim()) return
    void run("Couldn't get that site's icon", async () => { await setConnectionFavicon(id, site.trim()); setSite('') })
  }
  const own = !picked
  return (
    <div className="conn-icon-field">
      <span className="server-checks-label">Icon</span>
      <div className="conn-icon-grid" role="radiogroup" aria-label={`Icon for ${name}`}>
        <button type="button" role="radio" aria-checked={own} className={own ? 'on' : ''} disabled={busy} onClick={() => !own && run("Couldn't reset the icon", () => resetConnectionIcon(id))} title={`${name}'s own logo`}>
          <ConnectionIcon id={id} name={name} size={24} own />
        </button>
        {ICON_CHOICES.map((icon) => {
          const on = !picked?.image && picked?.icon === icon
          return (
            <button key={icon} type="button" role="radio" aria-checked={on} className={on ? 'on' : ''} disabled={busy} onClick={() => !on && run("Couldn't set the icon", () => setConnectionIcon(id, { icon }))} title={icon}>
              <TI icon={THREAD_ICONS[icon]} size={18} />
            </button>
          )
        })}
      </div>
      <div className="conn-icon-picture">
        {picked?.imageUrl && <span className="conn-icon-now"><ConnectionIcon id={id} name={name} size={26} />Picture in use</span>}
        <button type="button" className="btn compact" disabled={busy} onClick={() => input.current?.click()}><TI icon={IconUpload} size={15} />Upload image</button>
        <input ref={input} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/x-icon,.ico" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = '' }} />
        <form className="gcal-add-form conn-icon-site" onSubmit={fetchIcon}>
          <input value={site} onChange={(e) => setSite(e.target.value)} placeholder="example.com" aria-label={`Website to take ${name}'s icon from`} disabled={busy} />
          <button type="submit" className="btn compact" disabled={busy || !site.trim()}><TI icon={IconWorld} size={15} />Use site icon</button>
        </form>
      </div>
    </div>
  )
}

const EMPTY_CUSTOM = { id: '', name: '', transport: 'http', url: '', command: '', args: '', env: '', headers: '' }

// Parse "KEY=value" lines into a {key,value}[] list for env/header inputs.
function parsePairs(text = '') {
  return text.split('\n').map((line) => {
    const i = line.indexOf('=')
    if (i < 0) return null
    return { key: line.slice(0, i).trim(), value: line.slice(i + 1).trim() }
  }).filter((p) => p && p.key)
}

interface ConnectFormProps {
  app: any
  busy?: boolean
  onAdd: (app: any, values: any) => void
}

// Inline form to enable a catalog app (endpoint URL + any required secret fields).
function ConnectForm({ app, busy, onAdd }: ConnectFormProps) {
  const [values, setValues] = useState<any>(() => ({ url: app.url || '' }))
  function submit(e: React.FormEvent) {
    e.preventDefault()
    onAdd(app, values)
  }
  return (
    <form className="catalog-form" onSubmit={submit}>
      {isRemote(app) && (
        <label className="catalog-field">
          <span>Endpoint URL</span>
          <input value={values.url || ''} onChange={(e) => setValues((v: any) => ({ ...v, url: e.target.value }))} />
        </label>
      )}
      {(app.fields || []).map((f: any) => (
        <label className="catalog-field" key={f.key}>
          <span>{f.label}</span>
          <input
            type={f.secret ? 'password' : 'text'}
            autoComplete="off"
            placeholder={f.placeholder || ''}
            value={values[f.key] || ''}
            onChange={(e) => setValues((v: any) => ({ ...v, [f.key]: e.target.value }))}
          />
          {f.help && <em>{f.help}</em>}
        </label>
      ))}
      <button type="submit" className="btn compact primary" disabled={busy}>
        {busy ? 'Connecting…' : 'Connect'}
      </button>
    </form>
  )
}

// The four calls behind a set of Google accounts. Calendar, Gmail and Drive each keep
// their own token store, so each passes its own.
interface GoogleAccountsApi {
  list: () => Promise<any>
  rename: (from: string, to: string) => Promise<any>
  remove: (label: string) => Promise<any>
  start: (label: string) => Promise<any>
  kind: SignInKind
  /** What stops working when an account is disconnected, for the confirm. */
  removes: string
}

const CALENDAR_ACCOUNTS: GoogleAccountsApi = {
  list: getCalendarAccounts, rename: renameCalendarAccount, remove: removeCalendarAccount, start: startCalendarAccountAuth, kind: 'calendar',
  removes: 'Its calendar stops syncing here.',
}

const GMAIL_ACCOUNTS: GoogleAccountsApi = {
  list: getGmailAccounts, rename: renameGmailAccount, remove: removeGmailAccount, start: startGmailAccountAuth, kind: 'gmail',
  removes: 'Agents lose access to its mail, and Totem asks Google to revoke the grant.',
}

const DRIVE_ACCOUNTS: GoogleAccountsApi = {
  list: getDriveAccounts, rename: renameDriveAccount, remove: removeDriveAccount, start: startDriveAccountAuth, kind: 'drive',
  removes: 'Agents lose access to its files, and Totem asks Google to revoke the grant.',
}

interface GoogleAccountsPanelProps {
  onAuthError: () => void
  accountsApi?: GoogleAccountsApi
}

// Manage a set of saved Google accounts (Calendar's, Gmail's or Drive's): see each login's
// real email, rename its label, disconnect it, or add another via Google sign-in.
// Loads the account list when first shown.
function GoogleAccountsPanel({ onAuthError, accountsApi = CALENDAR_ACCOUNTS }: GoogleAccountsPanelProps) {
  const [accounts, setAccounts] = useState<any[] | null>(null)
  const [edits, setEdits] = useState<Record<string, string>>({})       // label -> draft label
  const [newLabel, setNewLabel] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')          // label (or '__add__') being mutated
  const [err, setErr] = useState('')
  const [authMsg, setAuthMsg] = useState<{ label: string; alone: boolean; returns: boolean } | null>(null)  // once its sign-in page has opened

  const apply = useCallback((list: any[]) => {
    setAccounts(list)
    setEdits(Object.fromEntries(list.map((a) => [a.label, a.label])))
  }, [])

  const load = useCallback(async () => {
    setLoading(true); setErr('')
    try { apply((await accountsApi.list()).accounts) }
    catch (e: any) { if (e instanceof AuthError) return onAuthError?.(); setErr(e.message || 'Failed to load accounts') }
    finally { setLoading(false) }
  }, [apply, onAuthError, accountsApi])

  useEffect(() => { load() }, [load])

  // Back from Google's page: take the account in once it is there. Until then nothing
  // here moves, a label being typed least of all.
  useEffect(() => {
    if (!authMsg) return
    const look = async () => {
      const list = (await accountsApi.list().catch(() => null))?.accounts
      if (list?.some((a: any) => a.label === authMsg.label)) { apply(list); setAuthMsg(null) }
    }
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [authMsg, accountsApi, apply])

  async function run(label: string, fn: () => Promise<any>) {
    setBusy(label); setErr('')
    try { apply((await fn()).accounts) }
    catch (e: any) { if (e instanceof AuthError) return onAuthError?.(); setErr(e.message || 'Something went wrong') }
    finally { setBusy('') }
  }

  function doRename(label: string) {
    const to = (edits[label] || '').trim()
    if (!to || to === label) return
    return run(label, () => accountsApi.rename(label, to))
  }

  function doRemove(label: string) {
    if (!window.confirm(`Disconnect Google account "${label}"? ${accountsApi.removes}`)) return
    return run(label, () => accountsApi.remove(label))
  }

  async function doAdd(e: React.FormEvent) {
    e.preventDefault()
    const label = newLabel.trim()
    if (!label) return
    setBusy('__add__'); setErr('')
    try {
      const res = await accountsApi.start(label)
      window.open(res.authUrl, '_blank', 'noopener')
      setAuthMsg({ label, alone: finishesAlone(res, window.location.host), returns: res.returns === true })
      setNewLabel('')
    } catch (e: any) {
      if (e instanceof AuthError) return onAuthError?.()
      setErr(e.message || 'Could not start sign-in')
    } finally { setBusy('') }
  }

  return (
    <div className="gcal-accounts">
      <div className="gcal-accounts-head">
        <strong>Signed-in Google accounts</strong>
        <button className="icon-btn small" disabled={loading || Boolean(busy)} onClick={load} title="Refresh accounts">
          <Hi icon={ArrowPathIcon} size={14} />
        </button>
      </div>

      {loading && !accounts ? (
        <div className="app-row-loading">Loading accounts…</div>
      ) : (
        <div className="gcal-account-list">
          {accounts?.length ? accounts.map((a, index) => (
            <div className="gcal-account-row" key={a.label}>
              <span className={`gcal-acct-dot acct-${index % 4} ${a.status === 'error' ? 'bad' : ''}`} />
              <div className="gcal-account-fields">
                <input
                  className="gcal-label-input"
                  value={edits[a.label] ?? a.label}
                  disabled={busy === a.label}
                  onChange={(e) => setEdits((m) => ({ ...m, [a.label]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter') doRename(a.label) }}
                  aria-label={`Label for ${a.email || a.label}`}
                />
                <span className="gcal-acct-email" title={a.error || a.email}>
                  {a.status === 'error' ? (a.error || 'Its sign-in stopped working. Add this account again.') : (a.email || 'Loading…')}
                </span>
              </div>
              {(edits[a.label] ?? a.label).trim() !== a.label && (edits[a.label] ?? '').trim() && (
                <button className="btn compact" disabled={busy === a.label} onClick={() => doRename(a.label)}>Save</button>
              )}
              <button className="icon-btn small danger" disabled={busy === a.label} onClick={() => doRemove(a.label)} title="Disconnect this account">
                <Hi icon={TrashIcon} size={14} />
              </button>
            </div>
          )) : <p className="app-row-hint">No Google accounts connected yet. Add one below.</p>}
        </div>
      )}

      {authMsg && (
        <div className="gcal-auth-note">
          <p>A Google sign-in tab opened for <strong>{authMsg.label}</strong>. {authMsg.alone ? 'Approve access there, then come back here.' : 'Approve access there. The last page then won’t open: copy its address and paste it here.'}</p>
          <PasteBack key={authMsg.label} kind={accountsApi.kind} id={authMsg.label} folded={authMsg.alone} returns={authMsg.returns} onAuthError={onAuthError} onDone={() => { setAuthMsg(null); void load() }} />
        </div>
      )}

      <form className="gcal-add-form" onSubmit={doAdd}>
        <input
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          placeholder="Label for the new account (e.g. work)"
          aria-label="New account label"
        />
        <button type="submit" className="btn compact primary" disabled={busy === '__add__' || !newLabel.trim()}>
          {busy === '__add__' ? 'Opening…' : 'Add account'}
        </button>
      </form>

      {err && <div className="error settings-error">{err}</div>}
    </div>
  )
}


interface GoogleServiceRowProps {
  onAuthError: () => void
  /** Told whether the row needs the owner (a grant to reconnect, an error). */
  onProblem: (name: string, problem: boolean) => void
  /** Changing it reads the accounts again (the page's refresh). */
  reloadKey?: number
  id: string
  name: string
  summary: string
  accountsApi: GoogleAccountsApi
  children: React.ReactNode
}

// A Google service the bridge serves itself (Gmail, Drive). Not a manifest server:
// the bridge holds the grant and serves the tools (gmail__*, drive__* through the
// gateway), so the row only manages accounts.
function GoogleServiceRow({ onAuthError, onProblem, reloadKey, id, name, summary, accountsApi, children }: GoogleServiceRowProps) {
  const [expanded, setExpanded] = useState(false)
  const [info, setInfo] = useState<any>(null)
  useEffect(() => {
    accountsApi.list().then(setInfo).catch((e) => { if (e instanceof AuthError) onAuthError(); else setInfo({ error: e.message }) })
  }, [onAuthError, expanded, accountsApi, reloadKey])
  const count = info?.accounts?.length || 0
  const broken = info?.accounts?.some((a: any) => a.status === 'error')
  const chip = !info ? '' : info.error ? 'Not working' : !info.configured ? 'Not set up' : !count ? 'Not signed in' : broken ? 'Reconnect needed' : ''
  const tone = broken || info?.error ? 'bad' : ''
  useEffect(() => { if (info) onProblem(name, tone === 'bad') }, [info, tone, name, onProblem])
  return (
    <section className={`app-row ${expanded ? 'open' : ''} ${info && !info.configured ? 'disabled' : ''}`}>
      <button className="app-row-head" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
        <ConnectionIcon id={id} name={name} />
        <span className="app-row-title">
          <strong>{name}</strong>
          <span>{summary}</span>
        </span>
        <span className="app-row-status">
          {chip ? <span className={`app-row-chip ${tone}`}>{chip}</span> : count > 1 ? <span className="app-row-count">{count} accounts</span> : null}
        </span>
        <Hi icon={ChevronDownIcon} size={16} className={`app-row-caret ${expanded ? 'up' : ''}`} />
      </button>
      {expanded && (
        <div className="app-row-body">
          <p className="app-row-desc">{children}</p>
          {info && !info.configured ? (
            <p className="app-row-hint">No Google OAuth client yet. Set one up as for Calendar, then come back.</p>
          ) : (
            <GoogleAccountsPanel onAuthError={onAuthError} accountsApi={accountsApi} />
          )}
          <IconField id={id} name={name} />
        </div>
      )}
    </section>
  )
}

// Gmail: sending is never a tool; see docs/gmail.md.
function GmailConnectionRow({ onAuthError, onProblem, reloadKey }: { onAuthError: () => void; onProblem: (name: string, problem: boolean) => void; reloadKey?: number }) {
  return (
    <GoogleServiceRow
      onAuthError={onAuthError} onProblem={onProblem} reloadKey={reloadKey} id="gmail" name="Gmail" accountsApi={GMAIL_ACCOUNTS}
      summary="Search, read, label and draft. Never sends."
    >
      Agents get <code>gmail__*</code> tools for every account here. An email they write waits in your Inbox for
      you to send. The same sign-in adds the account's calendar. Uses Calendar's Google OAuth client with the Gmail
      API enabled (<code>docs/gmail.md</code>).
    </GoogleServiceRow>
  )
}

// Google Drive: no sharing, no permanent delete; see docs/drive.md.
function DriveConnectionRow({ onAuthError, onProblem, reloadKey }: { onAuthError: () => void; onProblem: (name: string, problem: boolean) => void; reloadKey?: number }) {
  return (
    <GoogleServiceRow
      onAuthError={onAuthError} onProblem={onProblem} reloadKey={reloadKey} id="google-drive" name="Google Drive" accountsApi={DRIVE_ACCOUNTS}
      summary="Find, read and organise files. Edit Sheets and Docs."
    >
      Agents get <code>drive__*</code> tools for every account here, shared drives included. They cannot share a
      file or delete one for good. Uses Calendar's Google OAuth client with the Drive, Sheets and Docs APIs enabled
      and the <code>drive</code> scope (<code>docs/drive.md</code>).
    </GoogleServiceRow>
  )
}

// Home Assistant: Totem's own connection (home/), not an MCP server. The URL and
// a long-lived token live in data/home-tokens.json; the token never reaches an
// agent (docs/home.md).
const HOME_PLACEHOLDERS: Record<string, string> = {
  HA_URL: 'http://homeassistant.local:8123',
  HA_TOKEN: 'A long-lived access token',
  HOME_SATELLITE_ENTITY: 'e.g. assist_satellite.voice_pe',
  HOME_SPEAKER_ENTITY: 'e.g. media_player.voice_pe',
}

function HomeAssistantConnectionRow({ onAuthError, onProblem, reloadKey }: { onAuthError: () => void; onProblem: (name: string, problem: boolean) => void; reloadKey?: number }) {
  const [expanded, setExpanded] = useState(false)
  const [status, setStatus] = useState<HomeStatus | null>(null)
  const { data, saving, save, error } = useIntegrations(onAuthError)
  const info = data?.integrations.find((i) => i.id === 'home')
  const load = useCallback(() => {
    getHomeStatus().then(setStatus).catch((e) => { if (e instanceof AuthError) onAuthError() })
  }, [onAuthError])
  useEffect(() => { load() }, [load, reloadKey, data])
  // A save reconnects in the background; look again once it has had a moment.
  useEffect(() => {
    if (!status?.configured || status.connected) return
    const t = setTimeout(load, 3000)
    return () => clearTimeout(t)
  }, [status, load])
  const chip = !status ? '' : !status.configured ? 'Not set up' : status.connected ? '' : 'Not connected'
  const tone = status?.configured && !status.connected ? 'bad' : ''
  useEffect(() => { if (status) onProblem('Home Assistant', tone === 'bad') }, [status, tone, onProblem])
  return (
    <section className={`app-row ${expanded ? 'open' : ''} ${status && !status.configured ? 'disabled' : ''}`} id="home-assistant">
      <button className="app-row-head" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
        <ConnectionIcon id="home-assistant" name="Home Assistant" />
        <span className="app-row-title">
          <strong>Home Assistant</strong>
          <span>Lights, scenes, speakers and automations.</span>
        </span>
        <span className="app-row-status">{chip && <span className={`app-row-chip ${tone}`}>{chip}</span>}</span>
        <Hi icon={ChevronDownIcon} size={16} className={`app-row-caret ${expanded ? 'up' : ''}`} />
      </button>
      {expanded && (
        <div className="app-row-body">
          <p className="app-row-desc">
            Totem talks to your Home Assistant with a long-lived access token (your HA profile → Security). Agents get{' '}
            <code>home__*</code> tools to control devices and edit automations, never to administer Home Assistant, and
            never see the token (<code>docs/home.md</code>).
          </p>
          {status?.connected && status.haVersion && <p className="app-row-hint">Running Home Assistant {status.haVersion}.</p>}
          {status?.configured && !status.connected && status.error && <p className="app-row-hint">{status.error}</p>}
          {data?.notice && <p className="app-row-hint">{data.notice}</p>}
          {info?.fields.map((f) => (
            <IntegrationFieldRow
              key={f.name}
              id={`home-${f.name.toLowerCase()}`}
              field={f}
              description={f.name === 'HA_URL' ? 'Changing it removes the saved token, so the token only ever goes to the address it was saved for.' : undefined}
              placeholder={f.source ? undefined : HOME_PLACEHOLDERS[f.name]}
              saving={saving}
              onSave={(v) => save({ [f.name]: v })}
            />
          ))}
          {error && <p className="s-error">{error}</p>}
          <IconField id="home-assistant" name="Home Assistant" />
        </div>
      )}
    </section>
  )
}

interface ServerRowProps {
  app: any
  state: ServerState
  health?: any
  /** "failing since 3h ago" from the run log, for a server that keeps failing. */
  failingFor?: string | null
  gatewayLoading?: boolean
  busy?: boolean
  expanded?: boolean
  onToggleExpand: () => void
  onToggle: (app: any, enabled: boolean) => void
  onOnDemand: (app: any, onDemand: boolean) => void
  onRemove: (app: any) => void
  onAuthenticate: (app: any) => void
  onDeauth: (app: any) => void
  onAuthError: () => void
}

// One installed MCP server. Its health is the gateway's (every provider reaches it
// there), so a sign-in happens once, here, and the button sits on the row itself. Its
// state shows only when it needs the owner or is off (docs/connections.md).
function ServerRow({ app, state, health, failingFor, gatewayLoading, busy, expanded, onToggleExpand, onToggle, onOnDemand, onRemove, onAuthenticate, onDeauth, onAuthError }: ServerRowProps) {
  const remote = isRemote(app)
  const name = displayName(app.name, app.id)
  // A working server says nothing; its line already has its tools and its address.
  const chip = { signin: 'Needs sign-in', error: 'Not working', checking: gatewayLoading ? 'Checking…' : 'Not checked', live: '', off: 'Off' }[state]
  const sub = state === 'error' && health?.error && !expanded
    ? [health.error, failingFor].filter(Boolean).join(' · ')
    : state === 'live' ? `${health.toolCount} tool${health.toolCount === 1 ? '' : 's'} · ${hostOf(app)}` : hostOf(app)
  return (
    <section className={`app-row server-row ${expanded ? 'open' : ''} ${state === 'off' ? 'disabled' : ''}`}>
      <div className="app-row-line">
        <button className="app-row-head" data-conn-row={app.id} onClick={onToggleExpand} aria-expanded={expanded}>
          <ConnectionIcon id={app.id} name={app.name} />
          <span className="app-row-title">
            <strong>{name}</strong>
            <span className={state === 'error' && !expanded ? 'bad' : ''}>{sub}</span>
          </span>
          {state === 'signin' && remote ? null : (
            <span className="app-row-status">{chip && <span className={`app-row-chip ${SERVER_STATES[state].chip}`}>{chip}</span>}</span>
          )}
          {state === 'signin' && remote ? null : <Hi icon={ChevronDownIcon} size={16} className={`app-row-caret ${expanded ? 'up' : ''}`} />}
        </button>
        {state === 'signin' && remote && (
          <>
            <button className="btn compact primary row-action" onClick={() => onAuthenticate(app)} aria-label={`Sign in to ${name}`}>Sign in</button>
            {/* A larger target for the mouse; the row's head is the toggle for everyone else. */}
            <span className="row-caret" onClick={onToggleExpand} aria-hidden="true">
              <Hi icon={ChevronDownIcon} size={16} className={`app-row-caret ${expanded ? 'up' : ''}`} />
            </span>
          </>
        )}
      </div>

      {expanded && (
        <div className="app-row-body">
          {state === 'error' && health?.error && <p className="source-error in-body">{health.error}</p>}
          <div className="connection-meta">
            <code>{app.url || `${app.command || ''}${app.package ? ` ${app.package}` : ''}`}</code>
            {app.envKeys?.length ? <code>Env: {app.envKeys.join(', ')}</code> : null}
            {app.headerKeys?.length ? <code>Headers: {app.headerKeys.join(', ')}</code> : null}
          </div>
          {app.id === 'google-calendar' && <GoogleAccountsPanel onAuthError={onAuthError} />}
          {state !== 'off' && (
            <div className="server-checks">
              <span className="server-checks-label">Recent checks</span>
              <SourceRuns source={`mcp:${app.id}`} onAuthError={onAuthError} />
            </div>
          )}
          <IconField id={app.id} name={name} />
          {typeof app.onDemand === 'boolean' && state !== 'off' && (
            <div className="server-demand">
              <span>
                <strong id={`demand-${app.id}`}>Load tools on demand</strong>
                <span id={`demand-why-${app.id}`}>Agents search {name}’s tools instead of listing them all, so chats start lighter. For Claude Code on Full access.</span>
              </span>
              <button
                type="button"
                className={`provider-switch ${app.onDemand ? 'on' : ''}`}
                disabled={busy}
                onClick={() => onOnDemand(app, !app.onDemand)}
                role="switch"
                aria-checked={app.onDemand}
                aria-labelledby={`demand-${app.id}`}
                aria-describedby={`demand-why-${app.id}`}
              >
                <span />
              </button>
            </div>
          )}
          <div className="app-row-controls">
            {remote && state !== 'off' && (state === 'live' ? (
              <>
                <button className="btn compact" onClick={() => onAuthenticate(app)} aria-label={`Sign in to ${name} again`}>Sign in again</button>
                <button className="btn compact danger" disabled={busy} onClick={() => onDeauth(app)} aria-label={`Sign out of ${name}`}>Sign out</button>
              </>
            ) : state !== 'signin' ? (
              <button className="btn compact" onClick={() => onAuthenticate(app)} aria-label={`Sign in to ${name}${state === 'error' ? ' again' : ''}`}>{state === 'error' ? 'Sign in again' : 'Sign in'}</button>
            ) : null)}
            <span className="server-switch-label">{state === 'off' ? 'Off' : 'On'}</span>
            <button
              className={`provider-switch ${app.enabled ? 'on' : ''}`}
              disabled={busy}
              onClick={() => onToggle(app, !app.enabled)}
              title={app.enabled ? 'Switch off for every agent' : 'Switch on for every agent'}
              role="switch"
              aria-checked={Boolean(app.enabled)}
              aria-label={`${name} for every agent`}
            >
              <span />
            </button>
            <button className="icon-btn small danger" disabled={busy} onClick={() => onRemove(app)} title="Remove this server" aria-label={`Remove ${name}`}>
              <Hi icon={TrashIcon} size={14} />
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

interface CatalogRowProps {
  app: any
  busy?: boolean
  expanded?: boolean
  onToggleExpand: () => void
  onAdd: (app: any, values: any) => void
}

// A catalog app not added yet: its description, and the form that adds it.
function CatalogRow({ app, busy, expanded, onToggleExpand, onAdd }: CatalogRowProps) {
  return (
    <section className={`app-row catalog-row ${expanded ? 'open' : ''}`}>
      <button className="app-row-head" onClick={onToggleExpand} aria-expanded={expanded}>
        <ConnectionIcon id={app.id} name={app.name} />
        <span className="app-row-title">
          <strong>{app.name}</strong>
          {!expanded && <span>{app.description}</span>}
        </span>
        <span className="app-row-status">{addNeeds(app.auth) && <span className="app-row-count">{addNeeds(app.auth)}</span>}</span>
        <Hi icon={ChevronDownIcon} size={16} className={`app-row-caret ${expanded ? 'up' : ''}`} />
      </button>
      {expanded && (
        <div className="app-row-body">
          <p className="app-row-desc">{app.description}</p>
          <ConnectForm app={app} busy={busy} onAdd={onAdd} />
        </div>
      )}
    </section>
  )
}

interface CatalogFoldProps {
  apps: any[]
  /** The page's search: only matching apps, in the open. */
  query: string
  busyAdd: string | null
  expanded: string | null
  onExpand: (id: string) => void
  onAdd: (app: any, values: any) => void
}

// Every catalog app not yet added, folded into one row until asked for or searched.
function CatalogFold({ apps, query, busyAdd, expanded, onExpand, onAdd }: CatalogFoldProps) {
  const [unfolded, setUnfolded] = useState(false)
  const open = unfolded || !!query
  const shown = apps.filter((a) => matches(query, appFields(a, a.name, true)))
  const groups: Record<string, any[]> = {}
  for (const app of shown) (groups[app.category || 'Other'] ||= []).push(app)
  if (!apps.length) return null
  return (
    <section className={`app-row catalog-fold ${open ? 'open' : ''}`}>
      <button className="app-row-head catalog-fold-head" hidden={!!query} onClick={() => setUnfolded((v) => !v)} aria-expanded={open}>
        <span className="connection-icon fallback catalog-fold-icon" style={{ width: 30, height: 30 }}>
          <Hi icon={SquaresPlusIcon} size={16} />
        </span>
        <span className="app-row-title">
          <strong>Browse the catalog</strong>
          <span>{apps.length} apps ready to add: {apps.slice(0, 4).map((a) => a.name).join(', ')}{apps.length > 4 ? '…' : ''}</span>
        </span>
        <Hi icon={ChevronDownIcon} size={16} className={`app-row-caret ${open ? 'up' : ''}`} />
      </button>
      {open && (
        <div className="catalog-fold-body">
          {Object.keys(groups).sort().map((cat) => (
            <div key={cat} className="catalog-fold-group">
              <div className="conn-list-label" hidden={!!query}>{cat}</div>
              {groups[cat].map((app) => (
                <CatalogRow key={app.id} app={app} busy={busyAdd === app.id} expanded={expanded === app.id} onToggleExpand={() => onExpand(app.id)} onAdd={onAdd} />
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

// Totem's own tool sets (tasks, lists, …). Always there, so one row, folded.
const builtinMatches = (query: string, s: any) => matches(query, ['Built into Totem', displayName(s.id), s.id])

function BuiltinFold({ servers, query }: { servers: any[]; query: string }) {
  const [unfolded, setUnfolded] = useState(false)
  const open = unfolded || !!query
  if (!servers.length) return null
  const tools = servers.reduce((n, s) => n + (s.toolCount || 0), 0)
  const down = servers.filter((s) => !s.ok)
  const shown = servers.filter((s) => builtinMatches(query, s))
  return (
    <section className={`app-row ${open ? 'open' : ''}`}>
      <button className="app-row-head" onClick={() => setUnfolded((v) => !v)} aria-expanded={open}>
        <span className="connection-icon fallback builtin-icon" style={{ width: 30, height: 30 }}>
          <Hi icon={CubeIcon} size={16} />
        </span>
        <span className="app-row-title">
          <strong>Built into Totem</strong>
          <span>{tools} tools: {servers.slice(0, 5).map((s) => displayName(s.id)).join(', ')}{servers.length > 5 ? '…' : ''}</span>
        </span>
        <span className="app-row-status">
          {down.length > 0 && <span className="app-row-chip bad">{down.length} not working</span>}
        </span>
        <Hi icon={ChevronDownIcon} size={16} className={`app-row-caret ${open ? 'up' : ''}`} />
      </button>
      {open && (
        <div className="app-row-body">
          <ul className="builtin-sets">
            {shown.map((s) => (
              <li key={s.id} title={s.error || undefined}>
                <strong>{displayName(s.id)}</strong>
                <span className={s.ok ? '' : 'bad'}>{s.ok ? `${s.toolCount} tool${s.toolCount === 1 ? '' : 's'}` : 'Not working'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

// The line at the top: what needs the owner, each a jump to its section. Says all is
// well only once the gateway and the source log have both answered.
// One live region stays mounted across states, so a change is announced.
function AttentionSummary({ items, checking }: { items: AttentionItem[]; checking: boolean }) {
  const jump = (id: string) => {
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    document.getElementById(id)?.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' })
  }
  const heading = items.length ? 'Needs you' : checking ? 'Checking your connections…' : 'Everything is working.'
  return (
    <div className={`conn-summary ${items.length ? 'attention' : ''}`}>
      <span className="sr-only" role="status">{items.length ? `Needs you: ${items.map((it) => it.text).join(', ')}.` : heading}</span>
      {items.length > 0 && <Hi icon={ExclamationTriangleIcon} size={16} />}
      <span aria-hidden="true">{heading}</span>
      {items.length > 0 && (
        <div className="conn-summary-items">
          {items.map((it) => (
            <button key={it.text} className={`conn-summary-item ${it.tone}`} onClick={() => jump(it.target)}>{it.text}</button>
          ))}
        </div>
      )}
    </div>
  )
}

// The page's one search. `data-pane-search` is how Settings finds it for "/" and
// leaves Escape to it while it holds something (SettingsView.tsx).
function ConnectionSearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="conn-search">
      <Hi icon={MagnifyingGlassIcon} size={16} />
      <input
        ref={input} data-pane-search type="text" role="searchbox" value={value} placeholder="Search connections" aria-label="Search connections"
        autoComplete="off" spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape' && value && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); onChange('') } }}
      />
      {value
        ? <button type="button" className="icon-btn small" aria-label="Clear search" onClick={() => { onChange(''); input.current?.focus() }}><Hi icon={XMarkIcon} size={15} /></button>
        : <kbd aria-hidden="true">/</kbd>}
    </div>
  )
}

interface CustomConnectionFormProps {
  busy?: boolean
  /** A search that found nothing, turned into the start of a server; a new object opens the form on it. */
  seed: { id: string; name: string; url: string } | null
  onAdd: (custom: any, onDone: () => void) => void
}

function CustomConnectionForm({ busy, seed, onAdd }: CustomConnectionFormProps) {
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState(EMPTY_CUSTOM)
  const idField = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!seed) return
    setForm({ ...EMPTY_CUSTOM, ...seed })
    setOpen(true)
  }, [seed])
  useEffect(() => {
    if (!seed || !open) return
    idField.current?.scrollIntoView?.({ block: 'center' })
    idField.current?.focus({ preventScroll: true })
  }, [seed, open])
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [k]: e.target.value }))

  function submit(e: React.FormEvent) {
    e.preventDefault()
    const custom = {
      id: form.id.trim(),
      name: form.name.trim() || form.id.trim(),
      transport: form.transport,
      url: form.transport === 'http' ? form.url.trim() : '',
      command: form.transport === 'stdio' ? form.command.trim() : '',
      args: form.args.trim(),
      env: parsePairs(form.env),
      headers: parsePairs(form.headers),
    }
    onAdd(custom, () => { setForm(EMPTY_CUSTOM); setOpen(false) })
  }

  return (
    <section className={`app-row custom-row ${open ? 'open' : ''}`}>
      <button className="app-row-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="connection-icon fallback" style={{ width: 30, height: 30 }}>
          <Hi icon={WrenchScrewdriverIcon} size={15} />
        </span>
        <span className="app-row-title">
          <strong>Custom server</strong>
          <span>Any URL or local command</span>
        </span>
        <Hi icon={ChevronDownIcon} size={16} className={`app-row-caret ${open ? 'up' : ''}`} />
      </button>
      {open && (
        <div className="app-row-body">
          <form className="catalog-form" onSubmit={submit}>
            <label className="catalog-field">
              <span>ID</span>
              <input ref={idField} value={form.id} onChange={set('id')} placeholder="my-server" />
              <em>Letters, numbers, dashes and underscores.</em>
            </label>
            <label className="catalog-field">
              <span>Display name</span>
              <input value={form.name} onChange={set('name')} placeholder="My Server" />
            </label>
            <label className="catalog-field">
              <span>Transport</span>
              <select className="model-select" value={form.transport} onChange={set('transport')}>
                <option value="http">Remote (HTTP / SSE)</option>
                <option value="stdio">Local (stdio command)</option>
              </select>
            </label>
            {form.transport === 'http' ? (
              <label className="catalog-field">
                <span>Endpoint URL</span>
                <input value={form.url} onChange={set('url')} placeholder="https://mcp.example.com/mcp" />
              </label>
            ) : (
              <>
                <label className="catalog-field">
                  <span>Command</span>
                  <input value={form.command} onChange={set('command')} placeholder="npx" />
                </label>
                <label className="catalog-field">
                  <span>Arguments</span>
                  <input value={form.args} onChange={set('args')} placeholder="-y @scope/mcp-server" />
                </label>
              </>
            )}
            <label className="catalog-field">
              <span>{form.transport === 'http' ? 'Headers' : 'Environment'} (KEY=value per line)</span>
              <textarea
                rows={3}
                value={form.transport === 'http' ? form.headers : form.env}
                onChange={set(form.transport === 'http' ? 'headers' : 'env')}
                placeholder={form.transport === 'http' ? 'Authorization=Bearer …' : 'API_KEY=…'}
              />
            </label>
            <button type="submit" className="btn compact primary" disabled={busy || !form.id.trim()}>
              {busy ? 'Connecting…' : 'Connect'}
            </button>
          </form>
        </div>
      )}
    </section>
  )
}

interface McpSettingsViewProps {
  onAuthError: () => void
  /** A jump to one of this page's sections (a Settings search hit, a link); a new object each time. */
  landing?: { target?: string }
}

export default function McpSettingsView({ onAuthError, landing }: McpSettingsViewProps) {
  const [data, setData] = useState<any>(null)        // settings payload (verify:false - fast)
  const [catalog, setCatalog] = useState<any>(null)
  const [gateway, setGateway] = useState<any>(null)  // live gateway --status report
  const [gatewayLoading, setGatewayLoading] = useState(false)
  // undefined until Data sources first answers, null if it could not be read.
  const [sources, setSources] = useState<SourceHealthPayload | null | undefined>(undefined)
  const [sourcesKey, setSourcesKey] = useState(0)    // bumped to make Data sources check again
  const [expanded, setExpanded] = useState<string | null>(null)        // an installed server
  const [catalogOpen, setCatalogOpen] = useState<string | null>(null)  // a catalog app's add form
  const [accountIssues, setAccountIssues] = useState<Record<string, boolean>>({})  // Accounts rows that need the owner
  const reportAccount = useCallback((name: string, problem: boolean) => {
    setAccountIssues((m) => (m[name] === problem ? m : { ...m, [name]: problem }))
  }, [])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [busyMode, setBusyMode] = useState(false)
  const [busyAdd, setBusyAdd] = useState<string | null>(null)
  const [busyConn, setBusyConn] = useState<string | null>(null)
  const [signIn, setSignIn] = useState<{ id: string; name: string; again: boolean } | null>(null)  // the open sign-in dialog
  const [query, setQuery] = useState('')
  // A section the search hides can't be landed on. Before paint, so Settings finds it showing.
  useLayoutEffect(() => { if (landing?.target) setQuery('') }, [landing])
  const [dataConns, setDataConns] = useState<any[] | undefined>(undefined)       // Built-in data, once loaded
  const [claudeServers, setClaudeServers] = useState<any[] | undefined>(undefined)  // Claude tools, once loaded
  const [seed, setSeed] = useState<ReturnType<typeof customFrom> | null>(null)
  const [error, setError] = useState<string | null>(null)
  useErrorToast(data ? error : null)  // with nothing loaded the page itself says so

  const mcpOn = data?.mcpMode === 'gateway'

  // Checks can overlap (a check takes seconds); only the newest one's answer counts.
  const gatewayCheck = useRef(0)
  const loadGateway = useCallback((force = false) => {
    const mine = ++gatewayCheck.current
    setGatewayLoading(true)
    getGatewayStatus({ force })
      .then((g) => { if (mine === gatewayCheck.current) setGateway(g) })
      .catch((e) => {
        if (mine !== gatewayCheck.current) return
        if (e instanceof AuthError) onAuthError?.()
        else setGateway((g: any) => ({ servers: [], totalTools: 0, ...g, ok: false, error: e?.message || 'The gateway status check failed.' }))
      })
      .finally(() => { if (mine === gatewayCheck.current) setGatewayLoading(false) })
  }, [onAuthError])

  // Fast load only - catalog (static) + manifest/providers (no CLI probes). The
  // gateway is probed up front so every server row can show its live health,
  // whether or not MCP is currently switched on.
  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    void loadConnectionIcons()
    Promise.all([getMcpCatalog(), getMcpSettings({ verify: false })])
      .then(([cat, settings]) => {
        setCatalog(cat)
        setData(settings)
        loadGateway(false)
      })
      .catch((e) => e instanceof AuthError ? onAuthError?.() : setError(e.message || String(e)))
      .finally(() => setLoading(false))
  }, [onAuthError, loadGateway])

  useEffect(() => { load() }, [load])

  const reloadAll = () => { load(); setSourcesKey((k) => k + 1) }

  const connections = data?.connections || []
  const connById = Object.fromEntries(connections.map((c: any) => [c.id, c]))
  const syncResults = data?.synced || []
  const gatewayServers: any[] = gateway?.servers || []
  const gatewayHealthById = Object.fromEntries(gatewayServers.map((s: any) => [s.id, s]))
  const builtins = gatewayServers.filter((s) => s.builtin)

  // Installed servers (the manifest, catalog entries merged in for their icon and
  // category) apart from the catalog apps not added yet.
  const installed: any[] = []
  const available: any[] = []
  for (const entry of (catalog?.catalog || [])) {
    const conn = connById[entry.id]
    if (conn) installed.push({ ...entry, ...conn, enabled: conn.enabled !== false, custom: false })
    else available.push(entry)
  }
  const catalogIds = new Set((catalog?.catalog || []).map((c: any) => c.id))
  for (const conn of connections) {
    if (catalogIds.has(conn.id)) continue
    installed.push({ ...conn, enabled: conn.enabled !== false, custom: true, category: conn.category || 'Custom' })
  }
  const rows = sortServers(installed.map((app) => ({ app, state: serverState(app, gatewayHealthById[app.id]) })))
  const tools = gateway?.totalTools
  const failingFor = (id: string) => {
    const s = sources?.sources.find((x) => x.source === `mcp:${id}`)
    return s?.state === 'failing' && s.failingSince ? `failing since ${since(s.failingSince)}` : null
  }

  const attention = attentionItems({
    sources, mcpOn, gateway, states: rows.map((r) => r.state),
    accounts: Object.keys(accountIssues).filter((k) => accountIssues[k]),
  })
  const checking = !gateway || sources === undefined

  // One search over every section. Each keeps its rows mounted while they are filtered
  // out, so an open row or a half-filled form is still there when the search is cleared.
  const q = query.trim()
  const shownRows = rows.filter(({ app }) => matches(q, appFields(app, displayName(app.name, app.id))))
  const shownBuiltins = mcpOn ? builtins.filter((s) => builtinMatches(q, s)) : []
  const showsAccount = (key: string) => accountMatches(q, key)
  // WHOOP and Strava draw nothing until their status loads.
  const accountLoaded = (key: string) => !['WHOOP', 'Strava'].includes(key) || key in accountIssues
  const hits = {
    sources: sourceMatches(q, sources ?? null, isMcpSource).length,
    servers: shownRows.length + shownBuiltins.length,
    accounts: ACCOUNTS.filter((a) => a.key !== 'Google Calendar' && accountLoaded(a.key) && showsAccount(a.key)).length,
    data: dataMatches(q, dataConns).length,
    claude: claudeToolMatches(q, claudeServers).length,
    catalog: available.filter((a) => matches(q, appFields(a, a.name, true))).length,
  }
  const found = Object.values(hits).reduce((n, x) => n + x, 0)
  const stillLoading = !gateway || sources === undefined || !dataConns || !claudeServers
  const hiddenBy = (n: number) => !!q && !n

  function addAsCustom() {
    setSeed(customFrom(q))
    setQuery('')
  }

  const serverList = rows.map(({ app, state }) => (
    <div key={app.id} hidden={!shownRows.some((r) => r.app === app)}>
      <ServerRow
        app={app}
        state={state}
        health={gatewayHealthById[app.id]}
        failingFor={failingFor(app.id)}
        gatewayLoading={gatewayLoading}
        busy={busyAdd === app.id || busyConn === app.id}
        expanded={expanded === app.id}
        onToggleExpand={() => setExpanded(expanded === app.id ? null : app.id)}
        onToggle={toggleConnection}
        onOnDemand={changeOnDemand}
        onRemove={removeConnection}
        onAuthenticate={(a) => setSignIn({ id: a.id, name: displayName(a.name, a.id), again: state === 'live' })}
        onDeauth={deauth}
        onAuthError={onAuthError}
      />
    </div>
  ))

  async function switchMode(mode: string) {
    setBusyMode(true)
    setError(null)
    try {
      const next = await setMcpMode(mode)
      setData(next)
      loadGateway(true)
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError?.()
      else setError(e.message || String(e))
    } finally {
      setBusyMode(false)
    }
  }

  async function deauth(app: any) {
    if (!window.confirm(`Sign out of ${displayName(app.name, app.id)}? Your agents can't use it until you sign in again.`)) return
    setBusyConn(app.id)
    setError(null)
    try {
      setData(await resetGatewayOAuth(app.id))
      loadGateway(true)
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError?.()
      else setError(e.message || String(e))
    } finally {
      setBusyConn(null)
    }
  }

  async function addConnection(app: any, values: any) {
    setBusyAdd(app.id)
    setError(null)
    try {
      const next = await addMcpConnection({ id: app.id, values })
      setData(next)
      setCatalog(await getMcpCatalog())
      setCatalogOpen(null)
      setExpanded(app.id)
      // Found by what it is for ("design"), it would be hidden the moment it is a server.
      if (!matches(query, appFields(app, app.name))) setQuery('')
      loadGateway(true)
      // The next thing it needs, so it does not have to be found in the list above.
      if (app.auth === 'oauth') setSignIn({ id: app.id, name: app.name, again: false })
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError?.()
      else setError(e.message || String(e))
    } finally {
      setBusyAdd(null)
    }
  }

  async function addCustom(custom: any, onDone?: () => void) {
    setBusyAdd('custom')
    setError(null)
    try {
      const next = await addMcpConnection({ custom })
      setData(next)
      setCatalog(await getMcpCatalog())
      onDone?.()
      setExpanded(custom.id)
      loadGateway(true)
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError?.()
      else setError(e.message || String(e))
    } finally {
      setBusyAdd(null)
    }
  }

  async function toggleConnection(app: any, enabled: boolean) {
    setBusyConn(app.id)
    setError(null)
    try {
      const next = await toggleMcpConnection(app.id, enabled)
      setData(next)
      loadGateway(true)
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError?.()
      else setError(e.message || String(e))
    } finally {
      setBusyConn(null)
    }
  }

  async function changeOnDemand(app: any, onDemand: boolean) {
    setBusyConn(app.id)
    setError(null)
    try { setData(await setMcpOnDemand(app.id, onDemand)) } catch (e: any) {
      if (e instanceof AuthError) onAuthError?.()
      else setError(e.message || String(e))
    } finally { setBusyConn(null) }
  }

  async function removeConnection(app: any) {
    if (!window.confirm(`Remove ${displayName(app.name, app.id)}? Your agents lose it, and its settings here are deleted.`)) return
    setBusyConn(app.id)
    setError(null)
    try {
      const next = await removeMcpConnection(app.id)
      setData(next)
      setCatalog(await getMcpCatalog())
      setExpanded(null)
      loadGateway(true)
      // The bridge dropped its icon with it.
      void loadConnectionIcons()
    } catch (e: any) {
      if (e instanceof AuthError) onAuthError?.()
      else setError(e.message || String(e))
    } finally {
      setBusyConn(null)
    }
  }

  // Re-push the current MCP config to every provider (re-applies the gateway entry
  // when on, re-strips it when off).
  async function runSync() {
    setBusy('sync')
    setError(null)
    try {
      setData(await setMcpMode(mcpOn ? 'gateway' : 'off'))
      loadGateway(true)
    }
    catch (e: any) { if (e instanceof AuthError) onAuthError?.(); else setError(e.message || String(e)) }
    finally { setBusy(null) }
  }

  const closeSignIn = useCallback(() => setSignIn(null), [])
  const signedIn = useCallback(() => loadGateway(true), [loadGateway])

  return (
    <div className="view connections-view">
      <div className="settings-shell connections-shell">
        <header className="settings-top connections-top">
          <div>
            <h1>Connections</h1>
            <p>The apps and data your agents can reach.</p>
          </div>
          <div className="settings-actions">
            <button className="icon-btn small" onClick={reloadAll} title="Check everything again" aria-label="Refresh connections">
              <Hi icon={ArrowPathIcon} size={16} className={loading ? 'spin' : ''} />
            </button>
          </div>
        </header>

        {(loading || data) && <ConnectionSearch value={query} onChange={setQuery} />}
        {loading && !data ? (
          <p className="conn-loading" role="status">Loading your connections…</p>
        ) : !data ? (
          // Nothing below can be told truthfully without the settings: MCP would read as off.
          <div className="conn-none" role="alert">
            <p>Totem couldn’t load your connections.</p>
            {error && <p className="conn-none-why">{error}</p>}
            <button className="btn" onClick={reloadAll}>Try again</button>
          </div>
        ) : (
          <>
            <p className="conn-found" role="status" hidden={!q || !found}>
              {q && found ? `${found} match${found === 1 ? '' : 'es'}${stillLoading ? ', still checking the rest…' : ''}` : ''}
            </p>
            {q && !found && (
              <div className="conn-none" role="status">
                {stillLoading ? <p>Still checking your connections…</p> : (
                  <>
                    <p className="conn-none-query">Nothing matches “{q}”.</p>
                    <button className="btn" onClick={addAsCustom}>Add it as a custom server</button>
                  </>
                )}
              </div>
            )}

            {!q && <AttentionSummary items={attention} checking={checking} />}

            {!q && syncResults.length ? (
              <div className="mcp-sync-strip">{syncResults.map((r: any, i: number) => <SyncResult key={`${r.provider}-${i}`} result={r} />)}</div>
            ) : null}

            {signIn && (
              <ConnectionSignIn
                key={signIn.id}
                id={signIn.id}
                name={signIn.name}
                again={signIn.again}
                gateway={gatewayLoading ? null : gateway}
                mcpOff={!mcpOn}
                onSignedIn={signedIn}
                onClose={closeSignIn}
                onAuthError={onAuthError}
              />
            )}

            <SourceHealthPanel reloadKey={sourcesKey} onAuthError={onAuthError} exclude={isMcpSource} onLoad={setSources} query={q} />

            <section className="conn-section" id="conn-mcp" hidden={hiddenBy(hits.servers)}>
              <div className="conn-section-head">
                <h2>MCP servers</h2>
                {!q && (
                  <>
                    <span className="conn-section-meta">
                      {mcpOn ? [installed.length ? `${installed.length} server${installed.length === 1 ? '' : 's'}` : '', tools != null ? `${tools} tools` : ''].filter(Boolean).join(' · ') : 'Off'}
                    </span>
                    <div className="conn-section-actions">
                      <button className="icon-btn small" disabled={gatewayLoading} onClick={() => loadGateway(true)} title="Check every server again" aria-label="Check servers again">
                        <Hi icon={ArrowPathIcon} size={14} className={gatewayLoading ? 'spin' : ''} />
                      </button>
                      <button className="btn compact" disabled={busy === 'sync' || !installed.length} onClick={runSync} title="Send this list to every agent again">
                        {busy === 'sync' ? 'Syncing…' : 'Re-sync'}
                      </button>
                      <button
                        className={`provider-switch ${mcpOn ? 'on' : ''}`}
                        disabled={busyMode}
                        onClick={() => switchMode(mcpOn ? 'off' : 'gateway')}
                        title={mcpOn ? 'Turn MCP off for every agent' : 'Turn MCP on for every agent'}
                        role="switch"
                        aria-label="MCP for every agent"
                        aria-checked={mcpOn}
                      >
                        <span />
                      </button>
                    </div>
                  </>
                )}
              </div>
              {!mcpOn && <p className="conn-section-note">MCP is off, so no agent can reach these servers.</p>}
              {!q && gateway && gateway.ok === false && <div className="error settings-error">{gateway.error || 'Totem could not check these servers.'}</div>}
              <div className={`conn-list ${mcpOn ? '' : 'muted'}`}>
                {serverList}
                {!installed.length && !q && <p className="app-row-hint conn-list-empty">No servers yet. Add one from the catalog below.</p>}
                {mcpOn && <div hidden={!shownBuiltins.length}><BuiltinFold servers={builtins} query={q} /></div>}
              </div>
            </section>

            <section className="conn-section" id="conn-accounts" hidden={hiddenBy(hits.accounts)}>
              <div className="conn-section-head">
                <h2>Accounts</h2>
              </div>
              <div className="conn-list">
                <div hidden={!showsAccount('Gmail')}><GmailConnectionRow onAuthError={onAuthError} onProblem={reportAccount} reloadKey={sourcesKey} /></div>
                <div hidden={!showsAccount('Google Drive')}><DriveConnectionRow onAuthError={onAuthError} onProblem={reportAccount} reloadKey={sourcesKey} /></div>
                <div hidden={!accountLoaded('WHOOP') || !showsAccount('WHOOP')}><WhoopConnectionRow onProblem={reportAccount} reloadKey={sourcesKey} /></div>
                <div hidden={!accountLoaded('Strava') || !showsAccount('Strava')}><StravaConnectionRow onProblem={reportAccount} reloadKey={sourcesKey} /></div>
                <div hidden={!showsAccount('Money')}><FinanceConnection onAuthError={onAuthError} onProblem={reportAccount} reloadKey={sourcesKey} /></div>
                <div hidden={!showsAccount('Home Assistant')}><HomeAssistantConnectionRow onAuthError={onAuthError} onProblem={reportAccount} reloadKey={sourcesKey} /></div>
              </div>
            </section>

            <DataConnectionsPanel onAuthError={onAuthError} query={q} onLoad={setDataConns} />

            <ClaudeToolsPanel onAuthError={onAuthError} query={q} onLoad={setClaudeServers} />

            <section className="conn-section" id="conn-add" hidden={hiddenBy(hits.catalog)}>
              <div className="conn-section-head">
                <h2>Add a connection</h2>
              </div>
              <div className="conn-list">
                <CatalogFold apps={available} query={q} busyAdd={busyAdd} expanded={catalogOpen} onExpand={(id) => setCatalogOpen(catalogOpen === id ? null : id)} onAdd={addConnection} />
                <div hidden={!!q}><CustomConnectionForm busy={busyAdd === 'custom'} seed={seed} onAdd={addCustom} /></div>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  )
}

interface SyncResultProps {
  result: any
}

function SyncResult({ result }: SyncResultProps) {
  if (!result) return null
  return (
    <div className={`mcp-sync-result ${result.ok ? 'ok' : 'bad'}`}>
      <Hi icon={result.ok ? CheckCircleIcon : ExclamationTriangleIcon} size={16} />
      <div>
        <strong>{result.provider}</strong>
        <span>{result.message || (result.ok ? 'Synced' : 'Failed')}</span>
        {result.details?.length ? <code>{result.details.join('\n')}</code> : null}
      </div>
    </div>
  )
}
