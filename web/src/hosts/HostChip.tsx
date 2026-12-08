import React, { useCallback, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import IconDeviceLaptop from '@tabler/icons-react/dist/esm/icons/IconDeviceLaptop.mjs'
import IconDeviceLaptopOff from '@tabler/icons-react/dist/esm/icons/IconDeviceLaptopOff.mjs'
import IconServer from '@tabler/icons-react/dist/esm/icons/IconServer.mjs'
import IconSettings from '@tabler/icons-react/dist/esm/icons/IconSettings.mjs'
import { TI, useDismiss, usePopoverPlacement } from '../chat/ui'
import { IconCheck } from '../chat/icons'
import type { Access } from '../chat/types'
import type { Host, HostDriver } from './api'
import { accessAllowed, DRIVER_NAMES, hostDrivers, hostStatus, useHosts } from './store'

// Where a chat's AI runs (docs/agent-hosts.md): Totem's server, or one of the
// owner's other computers. A chip beside the model chip, shown only once a
// computer is paired, in the same quiet style (the text brightens, no fill); its
// menu is the access menu's shape: a row per place, a line saying how each is,
// and what picking it would change about the chat's model or access.

export interface HostPick {
  host: string | null
  /** The model's CLI is not on that computer: the chat moves to this one instead. */
  driver?: HostDriver
  /** That computer allows less access than the chat has: it drops to this. */
  access?: Access
}

const LEVEL_NAME: Record<Access, string> = { supervised: 'Supervised', edits: 'Auto-accept edits', auto: 'Auto', full: 'Full access' }

/** What picking `host` would change, said in the menu and applied on the pick. */
export function pickFor(host: Host | null, driver: string | undefined, access: Access): HostPick {
  if (!host) return { host: null }
  const pick: HostPick = { host: host.id }
  const there = hostDrivers(host)
  if (driver && !there.includes(driver as HostDriver) && there.length) pick.driver = there[0]
  if (!accessAllowed(host, access)) pick.access = host.maxAccess
  return pick
}

export default function HostChip({ hostId, driver, access, started = false, compact = false, onPick }: {
  hostId: string | null
  /** The driver of the chat's current model (claude, codex, …). */
  driver?: string
  access: Access
  /** The chat has started: moving it hands it over, as switching models does. */
  started?: boolean
  /** Icon only (the composer is busy). */
  compact?: boolean
  onPick: (pick: HostPick) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const hosts = useHosts((s) => s.hosts)
  const loaded = useHosts((s) => s.loaded)
  const serverName = useHosts((s) => s.serverName)
  const close = useCallback((how?: 'outside' | 'escape') => {
    setOpen(false)
    if (how !== 'outside') ref.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [])
  const refs = useMemo(() => [ref, menu], [])
  useDismiss(open, refs, close)
  // Tall enough for every row, the hand-over note and Manage computers: it scrolls only when the window is short.
  const placement = usePopoverPlacement(open, ref, { width: 320, height: 96 + (hosts.length + 1) * 60 + (started ? 52 : 0), gap: 6, align: 'end', narrow: 0, minHeight: 160, fit: true })

  const current = hostId ? hosts.find((h) => h.id === hostId) || null : null
  // A chat whose computer was removed since still says so, until it moves (once the list is in).
  const missing = loaded && !!hostId && !current
  if (!hosts.length && !hostId) return null
  if (hostId && !current && !loaded) return null

  const choose = (h: Host | null) => {
    onPick(pickFor(h, driver, access))
    close()
  }

  const status = current ? hostStatus(current) : null
  const label = current ? current.name : missing ? 'Removed computer' : 'Server'
  const icon = current ? (current.online ? IconDeviceLaptop : IconDeviceLaptopOff) : missing ? IconDeviceLaptopOff : IconServer
  const warn = missing || (status && status.tone !== 'ok')
  const title = current ? `Runs on ${current.name}: ${status?.text}` : missing ? 'The computer this chat ran on is no longer paired. Pick where it runs.' : `Runs on Totem's server${serverName ? ` (${serverName})` : ''}`

  const row = (h: Host | null) => {
    const on = (h?.id || null) === (current?.id || (missing ? hostId : null))
    const st = h ? hostStatus(h) : null
    const blocked = !!h && (!h.online || !hostDrivers(h).length)
    const pick = pickFor(h, driver, access)
    const changes = [
      pick.driver && `switches to ${DRIVER_NAMES[pick.driver]}`,
      pick.access && `${LEVEL_NAME[pick.access]} at most`,
    ].filter(Boolean)
    return (
      <button
        key={h?.id || 'server'}
        type="button"
        role="menuitemradio"
        aria-checked={on}
        aria-disabled={blocked || undefined}
        className={`${on ? 'on' : ''} ${blocked ? 'vc-host-blocked' : ''}`}
        onClick={() => { if (!blocked) choose(h) }}
        title={blocked ? st?.text : undefined}
      >
        <TI icon={h ? (h.online ? IconDeviceLaptop : IconDeviceLaptopOff) : IconServer} size={16} />
        <span className="vc-picker-access-text">
          <span>{h ? h.name : 'Totem server'}</span>
          <small className={st && st.tone !== 'ok' ? `vc-host-${st.tone}` : ''}>
            {h ? [st?.text, ...(blocked ? [] : changes)].filter(Boolean).join(' · ') : `${serverName || 'Always on'} · every account`}
          </small>
        </span>
        <TI icon={IconCheck} size={15} className="vc-picker-effort-check" />
      </button>
    )
  }

  return (
    <div className="vc-picker vc-host" ref={ref}>
      <button
        type="button"
        className={`vc-chip vc-host-chip ${open ? 'on' : ''} ${warn ? 'warn' : ''} ${current || missing ? 'away' : ''}`}
        onClick={() => (open ? close('outside') : setOpen(true))}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Where this chat runs: ${label}`}
        title={title}
      >
        <TI icon={icon} size={16} />
        {!compact && <span className="vc-chip-label">{label}</span>}
      </button>
      {open && placement && createPortal(
        <div ref={menu} className="vc-picker-access-menu vc-host-menu" style={placement.style} role="menu" aria-label="Where this chat runs">
          <div className="vc-host-head">Run this chat on</div>
          {row(null)}
          {hosts.map(row)}
          {started && (
            <p className="vc-host-note">Moving a chat hands it over: the agent there gets what it missed, and its own files and shell.</p>
          )}
          <a className="vc-host-manage" href="/settings/providers#computers" onClick={() => setOpen(false)}>
            <TI icon={IconSettings} size={14} /> Manage computers
          </a>
        </div>,
        document.body,
      )}
    </div>
  )
}
