// /home/admin: Home Assistant's own settings, from Totem (docs/home.md § Admin):
// updates and backups, Zigbee pairing, integrations, areas with their devices and
// entities, and the voice pipelines. Every change is the owner's (an approval
// route: this session, or the approval code); agents have no way here.
// Phone first, in this order; from 980px two columns.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Hi } from '../../icons'
import { pushToast } from '../../toast'
import { ApiError } from '../../api'
import { Switch } from '../../components/settings/ui'
import { agoWords } from '../state'
import {
  backupNow, createArea, deleteArea, getAdminRegistry, getIntegrations, getSystem, getVoice, getVoices, getZigbee,
  permitZigbee, renameArea, updateDevice, updateEntity, updatePipeline,
} from './api'
import { AddIntegration } from './FlowPanel'
import { areaUse, backingUp, backupOutcome, secondsLeft, sizeWords } from './flowModel'
import {
  ArrowPathIcon, ChevronLeftIcon, ChevronRightIcon, CloudArrowUpIcon, MapIcon, MicrophoneIcon, PencilSquareIcon, PlusIcon,
  PuzzlePieceIcon, SignalIcon, TrashIcon,
} from './icons'
import type { DiscoveredFlow, AdminDevice, AdminPipeline, AdminRegistry, Integrations, PipelineChange, SystemStatus, TtsVoice, VoiceSettings, ZigbeeState } from './types'
import './admin.css'

/** Devices shown before "Show all", as the integrations list folds. */
const FIRST_DEVICES = 8
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** How often a running backup is looked at (exported for tests). */
export let BACKUP_POLL_MS = 3000
export const setBackupPollMs = (ms: number) => { BACKUP_POLL_MS = ms }

/** One read with its loading and error state, read again on demand. */
function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const v = await load()
      if (alive.current) { setData(v); setError(null) }
    } catch (e) {
      if (alive.current) setError(message(e))
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [load])
  useEffect(() => { void reload() }, [reload])
  return { data, error, loading, reload, setData }
}

export default function AdminView({ onBack, disabled }: { onBack: () => void; disabled: boolean }) {
  const [adding, setAdding] = useState(false)
  const [opening, setOpening] = useState<DiscoveredFlow | null>(null)
  const [inFlow, setInFlow] = useState(false)
  const integrations = useLoad(getIntegrations)
  const registry = useLoad(getAdminRegistry)
  const leaveAdding = () => { setAdding(false); setOpening(null); setInFlow(false); void integrations.reload(); void registry.reload() }

  return (
    <div className="pk-page hm-view hm-admin">
      <div className="pk-card hm-ed-head">
        <button type="button" className="pk-icon-btn pk-ghost" onClick={adding ? leaveAdding : onBack} aria-label={adding ? 'Back to admin' : 'Back to Home'} title="Back"><Hi icon={ChevronLeftIcon} size={20} /></button>
        <div className="hm-ed-title">
          <h1 className="pk-title">{adding ? 'Add an integration' : 'Admin'}</h1>
          {!(adding && inFlow) && <span className="pk-sub">{adding
            ? 'Search what Home Assistant can add, or carry on with something it found.'
            : "Home Assistant's own settings. Only you change these, from here or the app."}</span>}
        </div>
      </div>
      {adding ? (
        <AddIntegration
          available={integrations.data?.available ?? []} discovered={integrations.data?.discovered ?? []}
          loading={integrations.loading} error={integrations.error} open={opening} onFlow={setInFlow}
          onDone={leaveAdding}
        />
      ) : (
        <div className="hm-ad-grid">
          <SystemCard />
          <PairingCard registry={registry.data} onRegistry={registry.setData} disabled={disabled} />
          <IntegrationsCard state={integrations} onAdd={() => setAdding(true)} onOpen={(d) => { setOpening(d); setAdding(true) }} disabled={disabled} />
          <AreasCard state={registry} disabled={disabled} />
          <VoiceCard disabled={disabled} />
        </div>
      )}
    </div>
  )
}

function CardHead({ icon, title, count, children }: { icon: React.ComponentType<React.SVGProps<SVGSVGElement>>; title: string; count?: string; children?: React.ReactNode }) {
  return (
    <div className="hm-card-head">
      <span className="hm-ad-icon" aria-hidden><Hi icon={icon} size={16} /></span>
      <h2 className="hm-h">{title}</h2>
      <span className="hm-count">{count ?? ''}</span>
      {children}
    </div>
  )
}

function Failed({ what, error, retry }: { what: string; error: string; retry: () => void }) {
  return (
    <div className="hm-ad-failed" role="alert">
      <span className="hm-error">Couldn't read {what}: {error}</span>
      <button type="button" className="pk-btn pk-compact" onClick={retry}><Hi icon={ArrowPathIcon} size={14} /> Try again</button>
    </div>
  )
}

// ---- updates and backups ----------------------------------------------------------

function SystemCard() {
  const system = useLoad(getSystem)
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  const [backing, setBacking] = useState(false)
  const s = system.data
  const backup = async () => {
    setBacking(true)
    const before = s?.backup ?? null
    try {
      await backupNow()
      pushToast('Backing up Home Assistant…', 'info')
      // A backup takes a while: look until HA is idle again (ten minutes at most), and stop
      // looking once this page is left.
      let outcome: 'done' | 'failed' | 'running' = 'running'
      let sawBusy = false
      for (let i = 0; i < 200 && outcome === 'running' && mounted.current; i += 1) {
        await new Promise((r) => setTimeout(r, BACKUP_POLL_MS))
        if (!mounted.current) return
        const next = await getSystem().catch(() => null)
        if (!next) continue
        system.setData(next)
        sawBusy = sawBusy || backingUp(next)
        outcome = backupOutcome(before, next, sawBusy)
      }
      if (!mounted.current) return
      if (outcome === 'done') pushToast('Home Assistant is backed up', 'success')
      else if (outcome === 'failed') pushToast("The backup didn't finish: see Home Assistant's backups page", 'error')
      else pushToast('Still backing up; check again in a while', 'info')
    } catch (e) {
      pushToast(`Couldn't back up: ${message(e)}`, 'error')
    } finally {
      setBacking(false)
    }
  }
  return (
    <section className="pk-card hm-card hm-ad-system" aria-label="Updates and backups">
      <CardHead icon={CloudArrowUpIcon} title="Updates and backups">
        <button type="button" className="pk-icon-btn pk-compact pk-ghost" onClick={() => void system.reload()} aria-label="Check again" title="Check again" disabled={system.loading}><Hi icon={ArrowPathIcon} size={16} /></button>
      </CardHead>
      {!s && system.loading && <p className="hm-empty-line" aria-busy>Checking versions…</p>}
      {!s && system.error && <Failed what="versions" error={system.error} retry={() => void system.reload()} />}
      {s && (
        <>
          <ul className="hm-ad-rows">
            {s.components.map((c) => (
              <li key={`${c.kind}-${c.name}`} className="hm-ad-line">
                <span className="hm-light-text"><span className="hm-name">{c.name}</span><span className="hm-meta">{c.version ? `Version ${c.version}` : 'Version unknown'}</span></span>
                {c.updateAvailable
                  ? <span className="hm-ad-badge warn">Update{c.latest ? ` to ${c.latest}` : ''}</span>
                  : <span className="hm-ad-badge">Up to date</span>}
              </li>
            ))}
            {s.updates.map((u) => (
              <li key={u.entityId} className="hm-ad-line">
                <span className="hm-light-text"><span className="hm-name">{u.title}</span><span className="hm-meta">{u.installed ? `Version ${u.installed}` : ''}</span></span>
                <span className="hm-ad-badge warn">Update{u.latest ? ` to ${u.latest}` : ''}</span>
              </li>
            ))}
          </ul>
          {s.components.some((c) => c.updateAvailable) || s.updates.length
            ? <p className="hm-ad-help">Updates are installed in Home Assistant, or on the host it runs on: Totem only says when one is out.</p>
            : null}
          <div className="hm-ad-backup">
            <span className="hm-light-text">
              <span className="hm-name">Last backup</span>
              <span className="hm-meta">
                {s.backup.error ? `Couldn't read backups: ${s.backup.error}`
                  : s.backup.last ? [agoWords(s.backup.last.at).replace(/^Ran /, ''), sizeWords(s.backup.last.size), s.backup.last.failed ? 'some copies failed' : null].filter(Boolean).join(' · ')
                  : 'No backup yet'}
              </span>
            </span>
            <button type="button" className="pk-btn pk-compact" onClick={() => void backup()} disabled={backing || backingUp(s)}>{backing || backingUp(s) ? 'Backing up…' : 'Back up now'}</button>
          </div>
        </>
      )}
    </section>
  )
}

// ---- Zigbee pairing ----------------------------------------------------------------

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [active])
  return now
}
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

function PairingCard({ registry, onRegistry, disabled }: { registry: AdminRegistry | null; onRegistry: (r: AdminRegistry) => void; disabled: boolean }) {
  const zigbee = useLoad(getZigbee)
  const z = zigbee.data
  const [busy, setBusy] = useState(false)
  const open = Boolean(z?.until)
  const now = useNow(open)
  // Counted from the seconds the bridge says are left, not its clock against this one.
  const [deadline, setDeadline] = useState<number | null>(null)
  useEffect(() => {
    setDeadline(z?.until ? Date.now() + (z.secondsLeft ?? secondsLeft(z.until, Date.now())) * 1000 : null)
  }, [z])
  const left = deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : 0
  // While open, joined devices are looked for every two seconds. (The countdown
  // redraws every second, so this depends only on the stable setter.)
  const { setData: setZigbee, reload: reloadZigbee } = zigbee
  useEffect(() => {
    if (!open) return
    const t = window.setInterval(() => { getZigbee().then(setZigbee, () => {}) }, 2000)
    return () => window.clearInterval(t)
  }, [open, setZigbee])
  useEffect(() => { if (open && left === 0) void reloadZigbee() }, [open, left, reloadZigbee])

  const permit = async (seconds: number) => {
    setBusy(true)
    try {
      const r = await permitZigbee(seconds)
      zigbee.setData({ ...(z ?? { available: true, joined: [] }), until: r.until, secondsLeft: r.secondsLeft, joined: seconds ? [] : z?.joined ?? [] })
    } catch (e) {
      pushToast(`Couldn't ${seconds ? 'open pairing' : 'stop pairing'}: ${message(e)}`, 'error')
    } finally { setBusy(false) }
  }
  const saved = (r: AdminRegistry) => { onRegistry(r); void zigbee.reload() }

  return (
    <section className="pk-card hm-card hm-ad-pair" aria-label="Zigbee pairing">
      <CardHead icon={SignalIcon} title="Pair Zigbee devices" />
      {!z && zigbee.loading && <p className="hm-empty-line" aria-busy>Checking Zigbee…</p>}
      {!z && zigbee.error && <Failed what="Zigbee" error={zigbee.error} retry={() => void zigbee.reload()} />}
      {z && !z.available && (
        <p className="hm-empty-line">{z.zha === 'not_loaded'
          ? `Zigbee (ZHA) is in Home Assistant but isn't running (${z.zhaDetail || 'not loaded'}). Check the dongle is plugged in, then reload ZHA in Home Assistant.`
          : 'Zigbee (ZHA) isn\'t set up in Home Assistant. Add “Zigbee Home Automation” under Integrations with the dongle plugged in.'}</p>
      )}
      {z?.available && (
        open ? (
          <div className="hm-ad-permit on" role="status" aria-live="polite">
            <span className="hm-ad-count" aria-label={`${left} seconds left`}>{clock(left)}</span>
            <span className="hm-light-text"><span className="hm-name">Looking for new devices</span><span className="hm-meta">Reset the device or put it in pairing mode now.</span></span>
            <button type="button" className="pk-btn pk-compact" onClick={() => void permit(0)} disabled={busy || disabled}>Stop</button>
          </div>
        ) : (
          <div className="hm-ad-permit">
            <span className="hm-light-text"><span className="hm-name">Let a device join</span><span className="hm-meta">Home Assistant listens for new Zigbee devices for a while.</span></span>
            <div className="hm-seg">
              <button type="button" className="pk-btn pk-compact pk-primary" onClick={() => void permit(60)} disabled={busy || disabled}>1 minute</button>
              <button type="button" className="pk-btn pk-compact" onClick={() => void permit(240)} disabled={busy || disabled}>4 minutes</button>
            </div>
          </div>
        )
      )}
      {z && z.joined.length > 0 && (
        <>
          <h3 className="hm-eyebrow">Just joined</h3>
          <ul className="hm-ad-rows">
            {z.joined.map((d) => <JoinedDevice key={d.id} device={d} areas={registry?.areas ?? []} onSaved={saved} disabled={disabled} />)}
          </ul>
        </>
      )}
    </section>
  )
}

function JoinedDevice({ device, areas, onSaved, disabled }: { device: AdminDevice; areas: AdminRegistry['areas']; onSaved: (r: AdminRegistry) => void; disabled: boolean }) {
  const [name, setName] = useState(device.ownName ?? '')
  const [area, setArea] = useState(device.areaId ?? '')
  const [busy, setBusy] = useState(false)
  const dirty = name.trim() !== (device.ownName ?? '') || area !== (device.areaId ?? '')
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const r = await updateDevice(device.id, { name: name.trim(), areaId: area || null })
      onSaved(r)
      pushToast(`Saved ${name.trim() || device.name}`, 'success')
    } catch (err) { pushToast(`Couldn't save: ${message(err)}`, 'error') } finally { setBusy(false) }
  }
  return (
    <li className="hm-ad-joined">
      <form onSubmit={save} className="hm-ad-joined-form">
        <span className="hm-meta">{[device.manufacturer, device.model].filter(Boolean).join(' ') || device.name}</span>
        <input className="hm-input" value={name} placeholder={device.name} onChange={(e) => setName(e.target.value)} aria-label={`Name for ${device.name}`} disabled={disabled} />
        <select className="hm-select" value={area} onChange={(e) => setArea(e.target.value)} aria-label={`Area for ${device.name}`} disabled={disabled}>
          <option value="">No area</option>
          {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <button type="submit" className="pk-btn pk-compact pk-primary" disabled={busy || !dirty || disabled}>Save</button>
      </form>
    </li>
  )
}

// ---- integrations -------------------------------------------------------------------

function IntegrationsCard({ state, onAdd, onOpen, disabled }: { state: ReturnType<typeof useLoad<Integrations>>; onAdd: () => void; onOpen: (d: DiscoveredFlow) => void; disabled: boolean }) {
  const [all, setAll] = useState(false)
  const configured = state.data?.configured ?? []
  const discovered = state.data?.discovered ?? []
  const shown = all ? configured : configured.slice(0, 6)
  return (
    <section className="pk-card hm-card" aria-label="Integrations">
      <CardHead icon={PuzzlePieceIcon} title="Integrations" count={configured.length ? String(configured.length) : ''}>
        <button type="button" className="pk-btn pk-compact" onClick={onAdd} disabled={disabled}><Hi icon={PlusIcon} size={14} /> Add</button>
      </CardHead>
      {!state.data && state.loading && <p className="hm-empty-line" aria-busy>Reading integrations…</p>}
      {!state.data && state.error && <Failed what="integrations" error={state.error} retry={() => void state.reload()} />}
      {discovered.length > 0 && (
        <ul className="hm-ad-rows hm-ad-found" aria-label="Found by Home Assistant">
          {discovered.map((d) => (
            <li key={d.flowId} className="hm-ad-line">
              <span className="hm-light-text"><span className="hm-name">{d.title ? `${d.name}: ${d.title}` : d.name}</span><span className="hm-meta">Found by Home Assistant</span></span>
              <button type="button" className="pk-btn pk-compact pk-primary" onClick={() => onOpen(d)} disabled={disabled}>Set up</button>
            </li>
          ))}
        </ul>
      )}
      {state.data && !configured.length && <p className="hm-empty-line">Nothing added yet.</p>}
      {shown.length > 0 && (
        <ul className="hm-ad-rows">
          {shown.map((i) => (
            <li key={i.id} className={`hm-ad-line${i.disabled ? ' off' : ''}`}>
              <span className="hm-light-text"><span className="hm-name">{i.title || i.name}</span><span className="hm-meta">{i.title && i.title !== i.name ? i.name : i.domain}</span></span>
              {i.needsReauth ? <span className="hm-ad-badge warn" title="Finish signing in again in Home Assistant">Needs signing in again</span> : i.disabled ? <span className="hm-ad-badge">Off</span> : i.state && i.state !== 'loaded' ? <span className="hm-ad-badge warn">{i.state.replace(/_/g, ' ')}</span> : null}
            </li>
          ))}
        </ul>
      )}
      {configured.length > 6 && <button type="button" className="pk-btn pk-compact pk-ghost hm-ad-more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${configured.length}`}</button>}
    </section>
  )
}

// ---- areas, devices, entities ------------------------------------------------------------

function AreasCard({ state, disabled }: { state: ReturnType<typeof useLoad<AdminRegistry>>; disabled: boolean }) {
  const reg = state.data
  const [newArea, setNewArea] = useState('')
  const [busy, setBusy] = useState(false)
  const [filter, setFilter] = useState<string | null | undefined>(undefined) // undefined: every area
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn(); await state.reload() } catch (e) { pushToast(`Couldn't ${what}: ${message(e)}`, 'error') } finally { setBusy(false) }
  }
  const add = (e: React.FormEvent) => {
    e.preventDefault()
    const name = newArea.trim()
    if (!name) return
    void run(`add ${name}`, async () => { await createArea(name); setNewArea('') })
  }
  const [allDevices, setAllDevices] = useState(false)
  const devicesHere = reg ? reg.devices.filter((d) => filter === undefined || d.areaId === filter).sort((a, b) => a.name.localeCompare(b.name)) : []
  const devices = allDevices ? devicesHere : devicesHere.slice(0, FIRST_DEVICES)

  return (
    <section className="pk-card hm-card hm-ad-areas" aria-label="Areas and devices">
      <CardHead icon={MapIcon} title="Areas and devices" count={reg ? `${reg.areas.length} area${reg.areas.length === 1 ? '' : 's'} · ${reg.devices.length} device${reg.devices.length === 1 ? '' : 's'}` : ''} />
      {!reg && state.loading && <p className="hm-empty-line" aria-busy>Reading areas…</p>}
      {!reg && state.error && <Failed what="areas" error={state.error} retry={() => void state.reload()} />}
      {reg && (
        <>
          <ul className="hm-ad-rows">
            {reg.areas.map((a) => <AreaRow key={a.id} area={a} use={areaUse(a, reg)} busy={busy || disabled} run={run} />)}
          </ul>
          <form className="hm-ad-inline" onSubmit={add}>
            <input className="hm-input" value={newArea} onChange={(e) => setNewArea(e.target.value)} placeholder="New area" aria-label="New area name" disabled={disabled} />
            <button type="submit" className="pk-btn pk-compact" disabled={busy || disabled || !newArea.trim()}><Hi icon={PlusIcon} size={14} /> Add</button>
          </form>
          <h3 className="hm-eyebrow">Devices</h3>
          <div className="hm-rooms" role="group" aria-label="Show devices in">
            <button type="button" className="pk-chip" aria-pressed={filter === undefined} onClick={() => setFilter(undefined)}>All</button>
            {reg.areas.map((a) => <button key={a.id} type="button" className="pk-chip" aria-pressed={filter === a.id} onClick={() => setFilter(a.id)}>{a.name}</button>)}
            <button type="button" className="pk-chip" aria-pressed={filter === null} onClick={() => setFilter(null)}>No area</button>
          </div>
          {!devices.length && <p className="hm-empty-line">No devices here.</p>}
          <ul className="hm-ad-rows">
            {devices.map((d) => <DeviceRow key={d.id} device={d} reg={reg} disabled={disabled} onSaved={(r) => state.setData(r)} />)}
          </ul>
          {devicesHere.length > FIRST_DEVICES && <button type="button" className="pk-btn pk-compact pk-ghost hm-ad-more" onClick={() => setAllDevices(!allDevices)}>{allDevices ? 'Show fewer' : `Show all ${devicesHere.length}`}</button>}
        </>
      )}
    </section>
  )
}

function AreaRow({ area, use: { used, words }, busy, run }: { area: { id: string; name: string }; use: { used: number; words: string }; busy: boolean; run: (what: string, fn: () => Promise<unknown>) => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(area.name)
  const [confirm, setConfirm] = useState(false)
  if (editing) {
    return (
      <li className="hm-ad-line">
        <form className="hm-ad-inline" onSubmit={(e) => { e.preventDefault(); void run(`rename ${area.name}`, () => renameArea(area.id, name)).then(() => setEditing(false)) }}>
          <input className="hm-input" value={name} onChange={(e) => setName(e.target.value)} aria-label={`New name for ${area.name}`} autoFocus />
          <button type="submit" className="pk-btn pk-compact pk-primary" disabled={busy || !name.trim()}>Save</button>
          <button type="button" className="pk-btn pk-compact" onClick={() => { setEditing(false); setName(area.name) }}>Cancel</button>
        </form>
      </li>
    )
  }
  return (
    <li className="hm-ad-line">
      <span className="hm-light-text"><span className="hm-name">{area.name}</span><span className="hm-meta">{words}</span></span>
      {confirm ? (
        <span className="hm-confirm">Delete?
          <button type="button" className="pk-btn pk-compact pk-danger" onClick={() => void run(`delete ${area.name}`, () => deleteArea(area.id))} disabled={busy}>Delete</button>
          <button type="button" className="pk-btn pk-compact" onClick={() => setConfirm(false)}>Keep</button>
        </span>
      ) : (
        <>
          <button type="button" className="pk-icon-btn pk-compact pk-ghost" onClick={() => setEditing(true)} disabled={busy} aria-label={`Rename ${area.name}`} title="Rename"><Hi icon={PencilSquareIcon} size={16} /></button>
          <button
            type="button" className="pk-icon-btn pk-compact pk-ghost" onClick={() => setConfirm(true)} disabled={busy || used > 0}
            aria-label={`Delete ${area.name}`} title={used ? 'Move what is in it out first (hidden items in Home Assistant itself)' : 'Delete'}
          ><Hi icon={TrashIcon} size={16} /></button>
        </>
      )}
    </li>
  )
}

function DeviceRow({ device, reg, disabled, onSaved }: { device: AdminDevice; reg: AdminRegistry; disabled: boolean; onSaved: (r: AdminRegistry) => void }) {
  const [open, setOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(device.ownName ?? '')
  const [busy, setBusy] = useState(false)
  const entities = reg.entities.filter((e) => e.deviceId === device.id)
  const save = async (what: string, fn: () => Promise<AdminRegistry>) => {
    setBusy(true)
    try { onSaved(await fn()) } catch (e) { pushToast(`Couldn't ${what}: ${message(e)}`, 'error') } finally { setBusy(false) }
  }
  return (
    <li className="hm-ad-device">
      <div className="hm-ad-line">
        <button type="button" className="hm-ad-expand" onClick={() => setOpen(!open)} aria-expanded={open} disabled={!entities.length}>
          <span className="hm-light-text">
            <span className="hm-name">{device.name}</span>
            <span className="hm-meta">{[device.manufacturer, device.model].filter(Boolean).join(' ') || device.integration || ''}{entities.length ? ` · ${entities.length} entit${entities.length === 1 ? 'y' : 'ies'}` : ''}</span>
          </span>
          {entities.length > 0 && <Hi icon={ChevronRightIcon} size={16} className={`hm-chev${open ? ' open' : ''}`} />}
        </button>
        <select
          className="hm-select hm-ad-area-pick" value={device.areaId ?? ''} disabled={busy || disabled} aria-label={`Area for ${device.name}`}
          onChange={(e) => void save('move it', () => updateDevice(device.id, { areaId: e.target.value || null }))}
        >
          <option value="">No area</option>
          {reg.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <button type="button" className="pk-icon-btn pk-compact pk-ghost" onClick={() => setRenaming(!renaming)} aria-label={`Rename ${device.name}`} title="Rename" disabled={disabled}><Hi icon={PencilSquareIcon} size={16} /></button>
      </div>
      {renaming && (
        <form className="hm-ad-inline hm-ad-indent" onSubmit={(e) => { e.preventDefault(); void save('rename it', () => updateDevice(device.id, { name: name.trim() })).then(() => setRenaming(false)) }}>
          <input className="hm-input" value={name} onChange={(e) => setName(e.target.value)} placeholder={device.name} aria-label={`New name for ${device.name}`} autoFocus />
          <button type="submit" className="pk-btn pk-compact pk-primary" disabled={busy}>Save</button>
        </form>
      )}
      {open && (
        <ul className="hm-ad-rows hm-ad-indent">
          {entities.map((e) => <EntityRow key={e.id} entity={e} reg={reg} disabled={disabled} onSaved={onSaved} />)}
        </ul>
      )}
    </li>
  )
}

function EntityRow({ entity, reg, disabled, onSaved }: { entity: AdminRegistry['entities'][number]; reg: AdminRegistry; disabled: boolean; onSaved: (r: AdminRegistry) => void }) {
  const [name, setName] = useState(entity.ownName ?? '')
  const [busy, setBusy] = useState(false)
  const save = async (change: { name?: string; areaId?: string | null }) => {
    setBusy(true)
    try { onSaved(await updateEntity(entity.id, change)) } catch (e) { pushToast(`Couldn't save ${entity.name}: ${message(e)}`, 'error') } finally { setBusy(false) }
  }
  return (
    <li className="hm-ad-entity">
      <form className="hm-ad-inline" onSubmit={(e) => { e.preventDefault(); void save({ name: name.trim() }) }}>
        <input className="hm-input" value={name} onChange={(e) => setName(e.target.value)} placeholder={entity.name} aria-label={`Name for ${entity.id}`} disabled={disabled} title={entity.id} />
        {name.trim() !== (entity.ownName ?? '') && <button type="submit" className="pk-btn pk-compact pk-primary" disabled={busy || disabled}>Save</button>}
        <select className="hm-select hm-ad-area-pick" value={entity.areaId ?? ''} disabled={busy || disabled} aria-label={`Area for ${entity.name}`} onChange={(e) => void save({ areaId: e.target.value || null })}>
          <option value="">{entity.deviceId ? 'Same as device' : 'No area'}</option>
          {reg.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </form>
      <span className="hm-meta hm-ad-id">{entity.id}</span>
    </li>
  )
}

// ---- voice -----------------------------------------------------------------------------

function VoiceCard({ disabled }: { disabled: boolean }) {
  const voice = useLoad(getVoice)
  const v = voice.data
  const change = async (p: AdminPipeline, c: PipelineChange) => {
    // Shown at once, put back if HA refuses.
    const before = v
    if (v) voice.setData({ ...v, pipelines: v.pipelines.map((x) => (x.id === p.id ? { ...x, ...c } : x)) })
    try { voice.setData(await updatePipeline(p.id, c)) } catch (e) {
      // One of the fallback's two pipelines: the bridge asks first, in its own words.
      if (e instanceof ApiError && e.code === 'confirm_fallback' && window.confirm(e.message)) {
        try { voice.setData(await updatePipeline(p.id, { ...c, confirm: true })); return } catch (again) { e = again }
      }
      if (before) voice.setData(before)
      if (!(e instanceof ApiError && e.code === 'confirm_fallback')) pushToast(`Couldn't change ${p.name}: ${message(e)}`, 'error')
    }
  }
  return (
    <section className="pk-card hm-card hm-ad-voice" aria-label="Voice">
      <CardHead icon={MicrophoneIcon} title="Voice" count={v ? `${v.pipelines.length} pipeline${v.pipelines.length === 1 ? '' : 's'}` : ''} />
      {!v && voice.loading && <p className="hm-empty-line" aria-busy>Reading the voice pipelines…</p>}
      {!v && voice.error && <Failed what="the voice pipelines" error={voice.error} retry={() => void voice.reload()} />}
      {v && !v.pipelines.length && <p className="hm-empty-line">No voice pipelines in Home Assistant yet.</p>}
      {v?.pipelines.map((p) => <PipelineRows key={p.id} pipeline={p} settings={v} preferred={v.preferred === p.id} change={(c) => void change(p, c)} disabled={disabled} />)}
      {v && v.pipelines.length > 0 && <p className="hm-ad-help">Pipelines keep their names: the speech-to-text fallback finds “Totem” and “Local only” by name.</p>}
    </section>
  )
}

function PipelineRows({ pipeline: p, settings, preferred, change, disabled }: { pipeline: AdminPipeline; settings: VoiceSettings; preferred: boolean; change: (c: PipelineChange) => void; disabled: boolean }) {
  const [voices, setVoices] = useState<TtsVoice[] | null>(null)
  const language = p.ttsLanguage || p.language || 'en'
  useEffect(() => {
    if (!p.ttsEngine) { setVoices([]); return }
    let live = true
    getVoices(p.ttsEngine, language).then((r) => { if (live) setVoices(r.voices) }, () => { if (live) setVoices([]) })
    return () => { live = false }
  }, [p.ttsEngine, language])
  const id = `pl-${p.id}`
  return (
    <div className="hm-ad-pipeline">
      <div className="hm-ad-pl-head">
        <span className="hm-name">{p.name}</span>
        {preferred && <span className="hm-ad-badge">Preferred</span>}
        {p.role && <span className="hm-ad-badge" title="The voice fallback moves the satellites between Totem and Local only when whisper is down">{p.role === 'main' ? 'Fallback: main' : 'Fallback: local'}</span>}
      </div>
      <div className="hm-step-grid">
        {p.role === 'local'
          ? <span id={`${id}-conv-l`} className="hm-step-kind">Conversation</span>
          : <label htmlFor={`${id}-conv`} className="hm-step-kind">Conversation</label>}
        {p.role === 'local' ? (
          <span id={`${id}-conv`} className="hm-ad-fixed" role="group" aria-labelledby={`${id}-conv-l`}>
            <span className="hm-name">{settings.conversation.find((a) => a.id === p.conversationEngine)?.name ?? 'Home Assistant'}</span>
            <span className="hm-meta">Local only always uses Home Assistant's own agent, so it works with Totem down.</span>
          </span>
        ) : (
          <select id={`${id}-conv`} className="hm-select" value={p.conversationEngine ?? ''} disabled={disabled} onChange={(e) => change({ conversationEngine: e.target.value })}>
            {settings.conversation.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        )}
        <label htmlFor={`${id}-stt`} className="hm-step-kind">Speech to text</label>
        <select id={`${id}-stt`} className="hm-select" value={p.sttEngine ?? ''} disabled={disabled} onChange={(e) => change({ sttEngine: e.target.value || null })}>
          {(!p.role || !p.sttEngine) && <option value="">None</option>}
          {settings.stt.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        {settings.tts.length > 1 && (
          <>
            <label htmlFor={`${id}-tts`} className="hm-step-kind">Text to speech</label>
            <select id={`${id}-tts`} className="hm-select" value={p.ttsEngine ?? ''} disabled={disabled} onChange={(e) => change({ ttsEngine: e.target.value || null, ttsVoice: null })}>
              <option value="">None</option>
              {settings.tts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </>
        )}
        <label htmlFor={`${id}-voice`} className="hm-step-kind">Voice</label>
        <select id={`${id}-voice`} className="hm-select" value={p.ttsVoice ?? ''} disabled={disabled || !p.ttsEngine || !voices} onChange={(e) => change({ ttsVoice: e.target.value || null })}>
          <option value="">{!p.ttsEngine ? 'No text to speech' : voices === null ? 'Loading…' : 'Engine default'}</option>
          {p.ttsVoice && voices && !voices.some((x) => x.id === p.ttsVoice) && <option value={p.ttsVoice}>{p.ttsVoice}</option>}
          {voices?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <label className="hm-ad-switch-row">
          <span className="hm-step-kind">Prefer local commands</span>
          <Switch checked={p.preferLocalIntents} onChange={(on) => change({ preferLocalIntents: on })} label={`Prefer handling commands locally on ${p.name}`} disabled={disabled} />
        </label>
      </div>
    </div>
  )
}
