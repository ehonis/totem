import React, { useEffect, useMemo, useState } from 'react'
import IconDeviceLaptop from '@tabler/icons-react/dist/esm/icons/IconDeviceLaptop.mjs'
import IconDeviceLaptopOff from '@tabler/icons-react/dist/esm/icons/IconDeviceLaptopOff.mjs'
import IconServer from '@tabler/icons-react/dist/esm/icons/IconServer.mjs'
import IconRefresh from '@tabler/icons-react/dist/esm/icons/IconRefresh.mjs'
import IconDownload from '@tabler/icons-react/dist/esm/icons/IconDownload.mjs'
import IconCopy from '@tabler/icons-react/dist/esm/icons/IconCopy.mjs'
import IconX from '@tabler/icons-react/dist/esm/icons/IconX.mjs'
import IconPlus from '@tabler/icons-react/dist/esm/icons/IconPlus.mjs'
import IconPencil from '@tabler/icons-react/dist/esm/icons/IconPencil.mjs'
import { TI } from '../chat/ui'
import { SettingsRow, SettingsSection, Switch } from '../components/settings/ui'
import { ApiError } from '../api'
import { copyText } from '../clipboard'
import { pushError, pushSuccess } from '../toast'
import { ACCESS_MODES } from '../chat/traits'
import type { Access } from '../chat/types'
import { desktopRunner, desktopRunsAgents, onDesktopRunner, requestDesktopRunner, type DesktopRunner } from '../desktop'
import { createPairing, refreshHost, removeHost, renameHost, HOST_DRIVERS, type Host } from './api'
import { getHostsState, hostStatus, loadHosts, platformName, useHosts, useHostsPolling } from './store'
import './hosts.css'

// Settings → Providers › Computers (docs/agent-hosts.md): the owner's other
// computers that can run a chat's AI, how each is, and how to add one. In the
// desktop app it also has this computer's own switch, "Run AI on this computer",
// which pairs it in one step (the app's runner, desktop/src-tauri/src/runner.rs).

const accessLabel = (a: Access) => ACCESS_MODES.find((m) => m.id === a)?.label || a

function refusal(e: unknown): string {
  if (e instanceof ApiError && /^APPROVAL_/.test(e.code)) return `${e.message}`
  return String((e as Error)?.message || e)
}

function useDesktopRunner(): DesktopRunner | null {
  const [state, setState] = useState(desktopRunner)
  useEffect(() => onDesktopRunner(() => setState(desktopRunner())), [])
  return state
}

const RUNNER_WORDS: Record<string, string> = {
  off: 'Off', starting: 'Starting…', connecting: 'Connecting…', pairing: 'Pairing…', online: 'Connected',
  offline: 'Reconnecting…', unpaired: 'Not paired', removed: 'Removed from Totem', replaced: 'Another copy took over', 'no-node': 'Needs Node 22', error: 'Stopped',
}

function CliLine({ host }: { host: Host }) {
  const parts = HOST_DRIVERS.map((d) => {
    const c = host.clis[d]
    if (!c || c.state === 'missing' || c.state === 'unknown') return null
    const name = d === 'claude' ? 'Claude Code' : 'Codex'
    if (c.state === 'logged-out') return `${name}: not signed in (run \`${d === 'codex' ? 'codex login' : 'claude'}\` there)`
    if (c.state === 'error') return `${name}: ${c.detail || 'not answering'}`
    return `${name} ${c.version.replace(/\s*\(Claude Code\)$/, '').replace(/^codex-cli\s*/, '')}`.trim()
  }).filter(Boolean)
  if (!host.runnerVersion) return null
  return <>{[...parts, host.running ? `${host.running} running` : '', `up to ${accessLabel(host.maxAccess)}`, `runner ${host.runnerVersion}`].filter(Boolean).join(' · ')}</>
}

function HostRow({ host, mine }: { host: Host; mine: boolean }) {
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(host.name)
  const [busy, setBusy] = useState('')
  const status = hostStatus(host)
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what)
    try { await fn(); await loadHosts() } catch (e) { pushError(refusal(e)) } finally { setBusy('') }
  }
  const remove = () => {
    if (!window.confirm(`Remove ${host.name}? Its runner stops, and chats that ran there move to Totem's server with their next message. Pair it again any time.`)) return
    void run('remove', () => removeHost(host.id))
  }
  return (
    <SettingsRow
      id={`computer-${host.id}`}
      title={renaming ? (
        <form className="hs-rename" onSubmit={(e) => { e.preventDefault(); setRenaming(false); if (name.trim() && name.trim() !== host.name) void run('rename', () => renameHost(host.id, name.trim())) }}>
          <input className="s-input" value={name} autoFocus maxLength={40} aria-label="Computer name" onChange={(e) => setName(e.target.value)} onBlur={() => setRenaming(false)} onKeyDown={(e) => { if (e.key === 'Escape') { setName(host.name); setRenaming(false) } }} />
        </form>
      ) : (
        <span className="hs-title">
          <TI icon={host.online ? IconDeviceLaptop : IconDeviceLaptopOff} size={16} />
          <button type="button" className="hs-name" onClick={() => { setName(host.name); setRenaming(true) }} title="Rename" aria-label={`Rename ${host.name}`}>
            {host.name}<TI icon={IconPencil} size={13} className="hs-rename-ico" />
          </button>
          <span className={`hs-dot ${status.tone}`} aria-hidden />
          <span className="hs-meta">{platformName(host.platform)}{mine ? ' · this computer' : ''}</span>
        </span>
      )}
      // Once, not twice: what it runs (with versions) when it can run a chat, else what stops it.
      description={status.tone === 'ok' ? <span className="hs-status ok"><CliLine host={host} /></span> : <span className={`hs-status ${status.tone}`}>{status.text}</span>}
      status={status.tone !== 'ok' && host.runnerVersion ? <CliLine host={host} /> : undefined}
      control={
        <span className="hs-actions">
          {host.online && (
            <button type="button" className="btn compact" disabled={!!busy} onClick={() => void run('refresh', () => refreshHost(host.id))} title="Look again at what it can run" aria-label={`Refresh ${host.name}`}>
              <TI icon={IconRefresh} size={14} className={busy === 'refresh' ? 'spin' : ''} />
            </button>
          )}
          <button type="button" className="btn compact danger" disabled={!!busy} onClick={remove}>Remove</button>
        </span>
      }
    />
  )
}

function ThisComputer({ runner, host, onPair, pairing, address, setAddress }: {
  runner: DesktopRunner | null
  /** This computer's entry on the server, once paired. */
  host: Host | null
  onPair: () => void
  pairing: boolean
  address: string
  setAddress: (v: string) => void
}) {
  const on = !!runner?.enabled
  const paired = !!runner?.paired && runner.state !== 'removed'
  const words = runner ? RUNNER_WORDS[runner.state] || runner.state : 'Starting…'
  const problem = runner && ['no-node', 'error', 'removed'].includes(runner.state)
  const [editAddress, setEditAddress] = useState(false)
  const toggle = (next: boolean) => {
    if (!next) return requestDesktopRunner('off')
    if (paired) return requestDesktopRunner('on')
    onPair()
  }
  return (
    <>
      <SettingsRow
        id="this-computer"
        title="Run AI on this computer"
        description={on || paired
          // A problem says what to do (its detail) in place of its one-word state.
          ? <span className={`hs-status ${problem ? 'warn' : runner?.state === 'online' ? 'ok' : 'off'}`}>{problem && runner?.detail ? runner.detail : `${words}${runner?.detail && runner.state !== 'online' ? ` · ${runner.detail}` : ''}`}</span>
          : 'Chats you point here run Claude Code or Codex on this computer, with its files and shell. Needs Node 22 or later.'}
        status={!paired ? (
          editAddress ? (
            <label className="hs-inline-address">
              <span>Connects to</span>
              <input className="s-input" value={address} onChange={(e) => setAddress(e.target.value)} spellCheck={false} aria-label="Address this computer connects to" />
            </label>
          ) : <button type="button" className="link-btn" onClick={() => setEditAddress(true)}>Connects to {address.replace(/^https?:\/\//, '')}</button>
        ) : undefined}
        control={<Switch checked={on} disabled={pairing || runner?.state === 'pairing'} onChange={toggle} label="Run AI on this computer" />}
      />
      {paired && (
        <SettingsRow
          id="this-computer-access"
          title="Most access here"
          description="The most a chat may do on this computer without asking, whatever it picks."
          control={
            <select className="s-input" value={host?.maxAccess || 'full'} aria-label="Most access on this computer" onChange={(e) => requestDesktopRunner('access', { max: e.target.value })}>
              {ACCESS_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          }
        />
      )}
    </>
  )
}

function PairPanel({ code, expiresAt, address, setAddress, onClose }: { code: string; expiresAt: number; address: string; setAddress: (v: string) => void; onClose: () => void }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const left = Math.max(0, expiresAt - now)
  const expired = left === 0
  const mm = Math.floor(left / 60_000)
  const ss = String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')
  const command = `node totem-runner.mjs pair ${address || '<server address>'} ${code}`
  // This server's own loopback: no other computer reaches it there.
  let loopback = false
  try { loopback = /^(localhost|127\.|\[::1\]$|0\.0\.0\.0$)/.test(new URL(address).hostname) } catch { /* typed half-way */ }
  const copy = (text: string) => copyText(text).then((ok) => (ok ? pushSuccess('Copied') : pushError('Could not copy; select it and copy it by hand')))
  return (
    <div className="hs-pair" role="region" aria-label="Pair a computer">
      <div className="hs-pair-head">
        <strong>Pair a computer</strong>
        <span className={`hs-pair-clock ${expired ? 'warn' : ''}`}>{expired ? 'Expired' : `Expires in ${mm}:${ss}`}</span>
        <button type="button" className="hs-pair-close" onClick={onClose} aria-label="Close"><TI icon={IconX} size={16} /></button>
      </div>
      <div className="hs-pair-code">
        <code className="s-code-big">{code}</code>
        <button type="button" className="btn compact" onClick={() => copy(code)}><TI icon={IconCopy} size={14} /> Copy</button>
      </div>
      <ol className="hs-pair-steps">
        <li><span><strong>With the Totem desktop app:</strong> open Totem on that computer, come to this page and switch on <em>Run AI on this computer</em>. It pairs itself, with no code to type.</span></li>
        <li>
          <span><strong>Anywhere else</strong> (Node 22 or later): download the runner, then run this there.</span>
          <span className="hs-pair-row">
            <a className="btn compact" href="/api/hosts/runner.mjs" download="totem-runner.mjs"><TI icon={IconDownload} size={14} /> totem-runner.mjs</a>
          </span>
          <span className="hs-pair-cmd">
            <code>{command}</code>
            <button type="button" className="btn compact" onClick={() => copy(command)} aria-label="Copy the command"><TI icon={IconCopy} size={14} /></button>
          </span>
          <span className="hs-pair-hint">Then <code>node totem-runner.mjs install</code> starts it at login.</span>
        </li>
      </ol>
      <label className="hs-pair-address">
        <span>Address it connects to</span>
        <input className="s-input" value={address} onChange={(e) => setAddress(e.target.value)} spellCheck={false} aria-label="Address the computer connects to" />
        {loopback
          ? <small className="hs-warn">That is this server's own loopback address: another computer cannot reach it. Use its Tailscale or network address.</small>
          : <small>That computer must reach it directly: its Tailscale address, say. An address behind a sign-in page will not work.</small>}
      </label>
    </div>
  )
}

export default function HostsSection() {
  useHostsPolling(true)
  const hosts = useHosts((s) => s.hosts)
  const loaded = useHosts((s) => s.loaded)
  const serverName = useHosts((s) => s.serverName)
  const error = useHosts((s) => s.error)
  const desktop = desktopRunsAgents()
  const runner = useDesktopRunner()
  const [pair, setPair] = useState<{ code: string; expiresAt: number } | null>(null)
  const [busy, setBusy] = useState(false)
  // Where runners connect: the owner's HOSTS_CONNECT_URL when set (the dashboard may sit
  // behind a sign-in page a runner cannot pass), else this page's own address.
  const connectUrl = useHosts((s) => s.connectUrl)
  const [edited, setEdited] = useState('')
  const address = edited || connectUrl || window.location.origin
  const setAddress = setEdited
  const mine = runner?.hostId || ''

  // While a code is open, look every 3 seconds; a computer that pairs with it closes the panel.
  useEffect(() => {
    if (!pair) return undefined
    const known = new Set(getHostsState().hosts.map((h) => h.id))
    const t = window.setInterval(async () => {
      await loadHosts()
      // New since the code was made; the server's clock never compared with this browser's.
      const fresh = getHostsState().hosts.find((h) => !known.has(h.id))
      if (fresh) {
        setPair(null)
        pushSuccess(fresh.online ? `${fresh.name} is paired and connected` : `${fresh.name} is paired`)
      }
    }, 3000)
    return () => window.clearInterval(t)
  }, [pair])

  async function newCode() {
    setBusy(true)
    try {
      const r = await createPairing()
      setPair(r)
      return r
    } catch (e) {
      pushError(refusal(e))
      return null
    } finally { setBusy(false) }
  }

  // This computer, from its own window: a code made and handed to the app in one step.
  async function pairHere() {
    const r = await newCode()
    if (!r) return
    setPair(null)
    requestDesktopRunner('pair', { code: r.code, server: address })
  }

  // The app's answer to a pairing, and a computer coming online, show up in the list.
  useEffect(() => { if (runner?.state === 'online') void loadHosts() }, [runner?.state])

  const sorted = useMemo(() => [...hosts].sort((a, b) => Number(b.id === mine) - Number(a.id === mine) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)), [hosts, mine])

  return (
    <SettingsSection
      id="computers"
      title="Computers"
      description="Run a chat's AI on one of your other computers, with its own Claude Code or Codex, its files and its shell. The chat, its history and approvals stay here."
      action={<button type="button" className="btn compact" disabled={busy} onClick={() => void newCode()}><TI icon={IconPlus} size={14} /> Add a computer</button>}
    >
      <SettingsRow
        id="computers-server"
        title={<span className="hs-title"><TI icon={IconServer} size={16} /><span className="hs-name static">Totem server</span><span className="hs-dot ok" aria-hidden /><span className="hs-meta">{serverName}</span></span>}
        description="Every account above. Where chats run unless you pick a computer in the composer."
      />
      {sorted.map((h) => <HostRow key={h.id} host={h} mine={h.id === mine} />)}
      {desktop && <ThisComputer runner={runner} host={hosts.find((h) => h.id === mine) || null} pairing={busy} onPair={() => void pairHere()} address={address} setAddress={setAddress} />}
      {loaded && !hosts.length && !desktop && !pair && (
        <SettingsRow title="No computers yet" description="Add one to run a chat's AI on it. In the Totem desktop app, open this page on that computer instead: it pairs itself." />
      )}
      {error && <SettingsRow title="Could not load computers" description={error} />}
      {pair && <PairPanel code={pair.code} expiresAt={pair.expiresAt} address={address} setAddress={setAddress} onClose={() => setPair(null)} />}
    </SettingsSection>
  )
}

