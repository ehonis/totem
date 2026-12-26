import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  getFleet, getFleetDevice, setFleetSettings, setFleetDevice, forgetFleetDevice, getFleetAgent, rotateFleetToken,
  type FleetStatus, type FleetDevice, type FleetDeviceDetail, type FleetProcess, type Point, type Health,
} from './api'
import { bytes, rate, duration, uptimeSince, money, pct, watts, heat, splitDevices, MEASURED_LABEL } from './format'
import { AuthError } from '../api'
import { pushToast } from '../toast'
import { Hi, ChevronLeftIcon, ChevronRightIcon, ClipboardDocumentIcon, WarnIcon } from '../icons'
import './fleet.css'
import ChatAbout from '../chat/about/ChatAbout'
import { fleetDeviceContext } from '../chat/about/context'
import { NAV_ICONS } from '../navIcons'
import { Switch } from '../components/settings/ui'

// The Fleet tab: the owner's machines as a health page — up or down, how long,
// what they are doing, what they draw and what that costs. The machine Totem runs
// on reports itself; others run fleet/agent.ts. A machine's detail (/fleet#<id>)
// shows its cores, memory, disks, network and the process list, which
// the machine only sends while the page is open. docs/fleet.md.

const LIST_MS = 5000
const DETAIL_MS = 3000
/** While the window is not focused (another app in front), every poll here slows to this. */
const UNFOCUSED_MS = 15_000

const HEALTH_LABEL: Record<Health, string> = { ok: 'Healthy', warn: 'Needs a look', bad: 'Trouble', down: 'Offline', absent: 'Not connected' }

function usePoll(fn: () => Promise<void>, ms: number, key: unknown) {
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    // The armed wait is the unfocused one: focus coming back reads at once instead.
    let slow = false
    const tick = async () => {
      slow = false
      if (!document.hidden) await fn().catch(() => {})
      if (stopped) return
      slow = !document.hasFocus() && ms < UNFOCUSED_MS
      timer = setTimeout(tick, slow ? UNFOCUSED_MS : ms)
    }
    tick()
    const onShow = () => { if (!document.hidden) fn().catch(() => {}) }
    const onFocus = () => { if (slow && !stopped) { clearTimeout(timer); slow = false; timer = setTimeout(tick, 0) } }
    document.addEventListener('visibilitychange', onShow)
    window.addEventListener('focus', onFocus)
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onShow); window.removeEventListener('focus', onFocus) }
  }, [ms, key]) // eslint-disable-line react-hooks/exhaustive-deps
}

function Spark({ points, field, max, className = '' }: { points: Point[]; field: 'cpu' | 'mem' | 'w' | 'rx' | 'tx'; max?: number; className?: string }) {
  const values = points.map((p) => Number(p[field]) || 0)
  if (values.length < 2) return <svg className={`fl-spark ${className}`} viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden />
  const top = max ?? Math.max(1, ...values) * 1.15
  const step = 100 / (values.length - 1)
  const line = values.map((v, i) => `${(i * step).toFixed(2)},${(24 - (v / top) * 23).toFixed(2)}`).join(' ')
  return (
    <svg className={`fl-spark ${className}`} viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden>
      <polygon points={`0,24 ${line} 100,24`} className="fl-spark-fill" />
      <polyline points={line} className="fl-spark-line" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/** `stacked` puts the label and figure over the bar, for labels too long to sit beside one (a disk's mount). */
function Bar({ value, label, right, thin, stacked }: { value: number; label?: React.ReactNode; right?: React.ReactNode; thin?: boolean; stacked?: boolean }) {
  const v = Math.max(0, Math.min(100, value || 0))
  return (
    <div className={`fl-bar-row${thin ? ' thin' : ''}${stacked ? ' stacked' : ''}`}>
      {label != null && <span className="fl-bar-label" title={typeof label === 'string' ? label : undefined}>{label}</span>}
      <span className="fl-bar"><span className={`fl-bar-fill ${heat(v)}`} style={{ width: `${v}%` }} /></span>
      {right != null && <span className="fl-bar-right">{right}</span>}
    </div>
  )
}

const Dot = ({ level }: { level: Health }) => <span className={`fl-dot fl-dot-${level}`} title={HEALTH_LABEL[level]} aria-label={HEALTH_LABEL[level]} />

function rateLabel(s: FleetStatus) {
  const r = s.rate
  const where = r.source === 'custom' ? 'your rate' : r.source === 'state' ? `${r.state} average` : 'US average'
  return `${r.centsPerKwh.toFixed(2)}¢/kWh, ${where}`
}

export default function FleetView({ onAuthError, deviceId, onOpen, onOpenScreen }: {
  onAuthError: () => void
  deviceId: string | null
  onOpen: (id: string | null) => void
  /** Opens the Screen page (this machine's desktop); absent when the screen is off or on a phone. */
  onOpenScreen?: () => void
}) {
  const [status, setStatus] = useState<FleetStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)

  const fail = useCallback((e: any) => {
    if (e instanceof AuthError) onAuthError()
    else setError(e.message)
  }, [onAuthError])

  const load = useCallback(async () => {
    try { setStatus(await getFleet()); setError(null) } catch (e) { fail(e) }
  }, [fail])
  usePoll(load, LIST_MS, deviceId ? 'detail' : 'list')

  if (deviceId) return <DeviceView id={deviceId} status={status} onBack={() => onOpen(null)} onAuthError={onAuthError} onChanged={load} onOpenScreen={onOpenScreen} />

  const { shown, absent, hidden } = splitDevices(status?.devices || [])

  return (
    <div className="view fleet-view">
      <div className="view-head">
        <div>
          <h1 style={{ marginBottom: 2 }}>Fleet</h1>
          <div className="muted" style={{ fontSize: 13 }}>Your machines: health, uptime, power and what it costs</div>
        </div>
        <div className="view-head-actions">
          <button className="btn" onClick={() => setShowSettings((v) => !v)}>{showSettings ? 'Done' : 'Settings'}</button>
        </div>
      </div>

      {error && <div className="muted inline-warn"><WarnIcon /> {error}</div>}
      {!status ? (
        !error && <div className="spinner">Reading machines…</div>
      ) : (
        <>
          {(showSettings || !status.enabled) && <FleetSettings status={status} onStatus={setStatus} onError={fail} />}
          {status.enabled && (
            <>
              <section className="fl-totals" aria-label="All machines">
                <Figure label="Drawing now" value={watts(status.totals.watts)} />
                <Figure label="Today" value={money(status.totals.todayCost)} />
                <Figure label="This month" value={money(status.totals.monthCost)} />
                <Figure label="Projected month" value={money(status.totals.projectedMonthCost)} />
                <Figure label="Projected year" value={money(status.totals.projectedYearCost)} />
              </section>
              <p className="fl-totals-rate muted">Costs are estimates at {rateLabel(status)}.</p>
              {shown.length === 0 && absent.length === 0 && <div className="muted dev-none">No readings yet. This machine reports within a few seconds.</div>}
              <div className="fl-grid">
                {shown.map((d) => <DeviceCard key={d.id} d={d} onOpen={() => onOpen(d.id)} onOpenScreen={d.local ? onOpenScreen : undefined} />)}
              </div>
              <OffGrid label="Not connected" devices={absent} onOpen={onOpen} />
              <OffGrid label="Hidden" devices={hidden} onOpen={onOpen} />
            </>
          )}
        </>
      )}
    </div>
  )
}

/** Machines without a card, by name: each opens its page. */
function OffGrid({ label, devices, onOpen }: { label: string; devices: FleetDevice[]; onOpen: (id: string) => void }) {
  if (!devices.length) return null
  return (
    <div className="muted fl-hidden">
      {label}: {devices.map((d, i) => (
        <React.Fragment key={d.id}>{i > 0 && ', '}<button className="link-btn" onClick={() => onOpen(d.id)}>{d.name}</button></React.Fragment>
      ))}
    </div>
  )
}

const lastSeen = (d: FleetDevice) => `last seen ${d.lastSeen ? `${duration((Date.now() - d.lastSeen) / 1000)} ago` : '–'}`

const TemporaryTag = ({ d }: { d: FleetDevice }) => (d.temporary ? <span className="pill fl-tag">Temporary</span> : null)

// The Screen page (the desktop of the machine Totem runs on) is opened from that
// machine's card and page, not the rail.
function ScreenButton({ onOpen, className = '' }: { onOpen: () => void; className?: string }) {
  return (
    <button type="button" className={`btn ${className}`.trim()} onClick={onOpen} title="Remote desktop of this machine">
      <Hi icon={NAV_ICONS.screen} size={15} /> Screen
    </button>
  )
}

function DeviceCard({ d, onOpen, onOpenScreen }: { d: FleetDevice; onOpen: () => void; onOpenScreen?: () => void }) {
  const card = <DeviceCardBody d={d} onOpen={onOpen} screen={!!onOpenScreen} />
  if (!onOpenScreen) return card
  // A sibling over the card's head, not inside it: a button can't hold a button.
  return (
    <div className="fl-card-wrap">
      {card}
      <ScreenButton onOpen={onOpenScreen} className="compact fl-card-screen" />
    </div>
  )
}

/** A figure and what it is, stacked: the label above, as the rest of the page has it. */
function Figure({ label, value, note }: { label: string; value: React.ReactNode; note?: React.ReactNode }) {
  return <div className="fl-figure"><span>{label}</span><b>{value}</b>{note != null && <small>{note}</small>}</div>
}

/** A percentage now and its recent run, in the ramp's colour once it is high. */
function Meter({ label, value, points, field }: { label: string; value: number; points: Point[]; field: 'cpu' | 'mem' }) {
  return (
    <div className="fl-meter">
      <div><span>{label}</span><b className={heat(value)}>{pct(value)}</b></div>
      <Spark points={points} field={field} max={100} className={heat(value)} />
    </div>
  )
}

function DeviceCardBody({ d, onOpen, screen }: { d: FleetDevice; onOpen: () => void; screen: boolean }) {
  const n = d.now
  const memPct = n?.mem.total ? (n.mem.used / n.mem.total) * 100 : 0
  return (
    <button type="button" className={`fl-card fl-${d.health.level}${screen ? ' fl-has-screen' : ''}`} onClick={onOpen}>
      <div className="fl-card-head">
        <Dot level={d.health.level} />
        <div className="fl-card-name">
          <span className="fl-name-row"><span className="fl-name">{d.name}</span><TemporaryTag d={d} /></span>
          <span className="fl-os">{d.os} · {d.online ? `up ${uptimeSince(d.bootedAt)}` : lastSeen(d)}</span>
        </div>
        <ChatAbout of={() => fleetDeviceContext(d)} host=".fl-card" />
      </div>
      {d.health.issues.length > 0 && (
        <ul className="fl-issues">{d.health.issues.map((i) => <li key={i.text} className={`fl-issue-${i.level}`}>{i.text}</li>)}</ul>
      )}
      {n && (
        <div className="fl-card-meters">
          <Meter label="CPU" value={n.cpu} points={d.series} field="cpu" />
          <Meter label="Memory" value={memPct} points={d.series} field="mem" />
        </div>
      )}
      {!d.temporary && (
        <div className="fl-card-up">
          <Figure label="Up, 24 hours" value={pct(d.uptime.pct24h, 1)} />
          <Figure label="7 days" value={pct(d.uptime.pct7d, 1)} />
          <Figure label="30 days" value={pct(d.uptime.pct30d, 1)} />
        </div>
      )}
      <div className="fl-card-power">
        <Figure label="Now" value={watts(n?.watts)} note={n && n.measured !== 'measured' ? MEASURED_LABEL[n.measured] : undefined} />
        <Figure label="Today" value={money(d.energy.todayCost)} />
        <Figure label="This month" value={money(d.energy.monthCost)} />
        <Figure label="Projected month" value={money(d.energy.projectedMonthCost)} />
      </div>
    </button>
  )
}

function FleetSettings({ status, onStatus, onError }: { status: FleetStatus; onStatus: (s: FleetStatus) => void; onError: (e: unknown) => void }) {
  const [zip, setZip] = useState(status.zip || '')
  const [cents, setCents] = useState(status.rate.source === 'custom' ? String(status.rate.centsPerKwh) : '')
  const [agent, setAgent] = useState<{ token: string; url: string | null } | null>(null)
  const [url, setUrl] = useState('')
  const save = async (patch: Parameters<typeof setFleetSettings>[0]) => {
    try { onStatus(await setFleetSettings(patch)) } catch (e: any) { onError(e); pushToast(e.message) }
  }
  const showAgent = async () => {
    try {
      const a = await getFleetAgent()
      setAgent(a)
      setUrl(a.url || window.location.origin)
    } catch (e) { onError(e) }
  }
  const rotate = async () => {
    if (!window.confirm('Make a new token? Machines using the old one stop reporting until reinstalled.')) return
    try { setAgent(await rotateFleetToken()) } catch (e) { onError(e) }
  }
  const command = agent ? `node fleet/agent.ts --install --url ${url} --token ${agent.token}` : ''
  const copy = async () => {
    try { await navigator.clipboard.writeText(command); pushToast('Copied.', 'success', { duration: 2000 }) } catch { pushToast('Could not copy; select the line instead.') }
  }

  return (
    <section className="card dev-card fl-settings">
      <div className="dev-card-head">
        <h2>Fleet</h2>
        <label className="dev-switch-label">
          {status.enabled ? 'On' : 'Off'}
          <button type="button" role="switch" aria-checked={status.enabled} className={`switch ${status.enabled ? 'on' : ''}`} onClick={() => save({ enabled: !status.enabled })}><span /></button>
        </label>
      </div>
      {!status.enabled && (
        <p className="muted">
          When on, Totem reads this machine every few seconds and keeps an hourly record of its uptime and energy.
          Other machines report with a small agent.
        </p>
      )}
      <h3>Electricity price</h3>
      <div className="fl-form">
        <label>ZIP code
          <input className="input" inputMode="numeric" value={zip} placeholder="e.g. 10001" onChange={(e) => setZip(e.target.value)} onBlur={() => zip !== (status.zip || '') && save({ zip })} />
        </label>
        <label>Your rate, ¢/kWh
          <input className="input" inputMode="decimal" value={cents} placeholder="from your bill (optional)" onChange={(e) => setCents(e.target.value)} onBlur={() => save({ rateCents: cents.trim() ? Number(cents) : null })} />
        </label>
      </div>
      <p className="muted">
        Using {rateLabel(status)}{status.rate.asOf && status.rate.source !== 'custom' ? ` (EIA, ${status.rate.asOf})` : ''}.
        State averages include delivery charges on average, not your utility's tiers or time-of-use pricing.
      </p>
      <h3>Add a machine</h3>
      {!agent ? (
        <button className="btn compact" onClick={showAgent}>Show install command</button>
      ) : (
        <>
          <p className="muted">On the other machine (Linux, Node 22.18 or later: the agent is TypeScript that older Node cannot run), from a Totem checkout. It installs a systemd user service that reports here.</p>
          <div className="fl-form">
            <label>Address it reaches Totem at
              <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} />
            </label>
          </div>
          <div className="dev-setup-command">
            <code>{command}</code>
            <button type="button" className="btn compact" onClick={copy}><Hi icon={ClipboardDocumentIcon} size={13} /> Copy</button>
            <button type="button" className="btn compact" onClick={rotate}>New token</button>
          </div>
        </>
      )}
    </section>
  )
}

// ---- one machine ------------------------------------------------------------

type SortKey = 'cpu' | 'mem' | 'pid' | 'name'

function DeviceView({ id, status, onBack, onAuthError, onChanged, onOpenScreen }: {
  id: string
  status: FleetStatus | null
  onBack: () => void
  onAuthError: () => void
  onChanged: () => void
  onOpenScreen?: () => void
}) {
  const [d, setD] = useState<FleetDeviceDetail | null>(null)
  const [missing, setMissing] = useState(false)
  const load = useCallback(async () => {
    try { setD(await getFleetDevice(id)); setMissing(false) } catch (e: any) {
      if (e instanceof AuthError) onAuthError()
      else if (e.status === 404) setMissing(true)
    }
  }, [id, onAuthError])
  usePoll(load, DETAIL_MS, id)
  const merge = (next: FleetDevice) => { setD((cur) => cur && { ...cur, ...next }); onChanged() }

  return (
    <div className="view fleet-view fl-detail">
      <div className="view-head">
        <div className="fl-detail-title">
          <button className="btn compact" onClick={onBack} aria-label="All machines"><Hi icon={ChevronLeftIcon} size={14} /> Fleet</button>
          {d && <><Dot level={d.health.level} /><h1>{d.name}</h1><TemporaryTag d={d} /></>}
        </div>
        {d && <span className="muted fl-sub">{d.os} · {d.cpuModel} · {d.cores} cores</span>}
        {d?.local && onOpenScreen && <ScreenButton onOpen={onOpenScreen} />}
        {d && <ChatAbout of={() => fleetDeviceContext(d)} host=".fl-detail" />}
      </div>
      {missing ? <div className="muted">No machine called {id}.</div> : !d ? <div className="spinner">Reading {id}…</div> : (
        <>
          {d.health.issues.length > 0 && (
            <ul className="fl-issues fl-issues-wide">{d.health.issues.map((i) => <li key={i.text} className={`fl-issue-${i.level}`}>{i.text}</li>)}</ul>
          )}
          <div className="fl-panels">
            <CpuPanel d={d} />
            <MemPanel d={d} />
            <PowerPanel d={d} status={status} onChanged={merge} />
            <UptimePanel d={d} />
            <DiskNetPanel d={d} />
            <EnergyPanel d={d} />
          </div>
          <ProcessPanel procs={d.detail?.processes ?? null} offlineLabel={d.online ? null : HEALTH_LABEL[d.health.level]} />
          <DeviceAdmin d={d} onBack={onBack} onSaved={merge} onChanged={onChanged} />
        </>
      )}
    </div>
  )
}

function Panel({ title, right, children, className = '' }: { title: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`fl-panel ${className}`}>
      <header><h2>{title}</h2>{right != null && <span className="fl-panel-right">{right}</span>}</header>
      {children}
    </section>
  )
}

function CpuPanel({ d }: { d: FleetDeviceDetail }) {
  const c = d.detail?.cpu
  const t = d.detail?.temps
  return (
    <Panel title="CPU" right={<>{c ? pct(c.total) : '–'}{t?.cpu != null && <> · {Math.round(t.cpu)}°C</>}</>}>
      <Spark points={d.series} field="cpu" max={100} className="tall" />
      <div className="fl-cores">
        {c?.cores.map((v, i) => <Bar key={i} thin label={`C${i}`} value={v} right={`${Math.round(v)}%`} />)}
      </div>
      {c && <div className="fl-kv"><span>Load, 1 / 5 / 15 min</span><b>{c.load.map((l) => l.toFixed(2)).join('  ')}</b></div>}
    </Panel>
  )
}

function MemPanel({ d }: { d: FleetDeviceDetail }) {
  const m = d.detail?.memory
  const gpu = d.detail?.gpu
  const fans = d.detail?.fans || []
  return (
    <Panel title={gpu ? 'Memory and GPU' : 'Memory'} right={m ? `${bytes(m.used)} / ${bytes(m.total)}` : '–'}>
      <Spark points={d.series} field="mem" max={100} />
      {m && <Bar label="Used" value={(m.used / m.total) * 100} right={bytes(m.used)} />}
      {m && m.swapTotal > 0 && <Bar label="Swap" value={(m.swapUsed / m.swapTotal) * 100} right={`${bytes(m.swapUsed)} / ${bytes(m.swapTotal)}`} />}
      {gpu && (
        <>
          <Bar label="GPU" value={gpu.usage} right={`${Math.round(gpu.usage)}% · ${watts(gpu.watts)}`} />
          {gpu.memTotal ? <Bar label="VRAM" value={((gpu.memUsed || 0) / gpu.memTotal) * 100} right={`${bytes(gpu.memUsed)} / ${bytes(gpu.memTotal)}`} /> : null}
        </>
      )}
      {fans.map((f) => <div className="fl-kv" key={f.name}><span>{f.name}</span><b>{f.rpm} rpm</b></div>)}
      {d.detail?.temps.gpu != null && <div className="fl-kv"><span>GPU temperature</span><b>{Math.round(d.detail.temps.gpu)}°C</b></div>}
      {d.detail?.temps.disk != null && <div className="fl-kv"><span>Disk temperature</span><b>{Math.round(d.detail.temps.disk)}°C</b></div>}
    </Panel>
  )
}

function DiskNetPanel({ d }: { d: FleetDeviceDetail }) {
  const n = d.detail?.net
  return (
    <Panel title="Disks and network" right={n ? `↓ ${rate(n.rxBps)}  ↑ ${rate(n.txBps)}` : '–'}>
      {d.detail?.disks.map((k) => (
        <Bar key={k.mount} stacked label={k.mount} value={(k.used / k.size) * 100} right={`${bytes(k.used)} / ${bytes(k.size)}`} />
      ))}
      <div className="fl-net">
        <div><span className="muted">Down</span><Spark points={d.series} field="rx" className="rx" /></div>
        <div><span className="muted">Up</span><Spark points={d.series} field="tx" className="tx" /></div>
      </div>
      {n && <div className="fl-kv"><span>Since boot</span><b>↓ {bytes(n.rxTotal)}  ↑ {bytes(n.txTotal)}</b></div>}
    </Panel>
  )
}

function UptimePanel({ d }: { d: FleetDeviceDetail }) {
  const since = d.bootedAt ? `Since ${new Date(d.bootedAt).toLocaleString()}` : ''
  return (
    <Panel title="Uptime" right={d.online ? 'Online' : HEALTH_LABEL[d.health.level]}>
      <div className="fl-big">{d.online ? uptimeSince(d.bootedAt) : '–'}</div>
      <div className="muted fl-small">{d.health.level === 'absent' ? lastSeen(d).replace(/^l/, 'L') : since}</div>
      {!d.temporary && (
        <>
          <div className="fl-kv"><span>Last 24 hours</span><b>{pct(d.uptime.pct24h, 2)}</b></div>
          <div className="fl-kv"><span>Last 7 days</span><b>{pct(d.uptime.pct7d, 2)}</b></div>
          <div className="fl-kv"><span>Last 30 days</span><b>{pct(d.uptime.pct30d, 2)}</b></div>
        </>
      )}
      <div className="muted fl-small">
        {d.uptime.watchedSince ? `Watched since ${new Date(d.uptime.watchedSince).toLocaleString()}` : ''}
        {!d.temporary && d.uptime.since && d.uptime.watchedSince && d.uptime.since < d.uptime.watchedSince ? '; earlier uptime comes from its boot time' : ''}
      </div>
    </Panel>
  )
}

function PowerPanel({ d, status, onChanged }: { d: FleetDeviceDetail; status: FleetStatus | null; onChanged: (next: FleetDevice) => void }) {
  const p = d.power
  const [base, setBase] = useState(p.overrides.baseWatts != null ? String(p.overrides.baseWatts) : '')
  const [eff, setEff] = useState(p.overrides.efficiency != null ? String(Math.round(p.overrides.efficiency * 100)) : '')
  const save = async (patch: Parameters<typeof setFleetDevice>[1]) => {
    try { onChanged(await setFleetDevice(d.id, patch)) } catch (e: any) { pushToast(e.message) }
  }
  const part = (label: string, x?: { w: number; measured: boolean }) => x && (
    <div className="fl-kv"><span>{label}</span><b>{watts(x.w)} <span className="muted">{x.measured ? 'measured' : 'estimated'}</span></b></div>
  )
  return (
    <Panel title="Power" right={d.now ? MEASURED_LABEL[d.now.measured] : '–'}>
      <div className="fl-big">{watts(d.now?.watts)}<span className="muted fl-small"> at the wall</span></div>
      <Spark points={d.series} field="w" />
      {p.parts?.system ? part('Whole system', p.parts.system) : <>{part('CPU', p.parts?.cpu)}{part('GPU', p.parts?.gpu)}</>}
      {p.model && (
        <>
          <div className="fl-kv"><span>Plus the rest of the machine</span><b>{watts(p.model.baseWatts)} <span className="muted">assumed</span></b></div>
          <div className="fl-kv"><span>Divided by the power supply</span><b>{Math.round(p.model.efficiency * 100)}% <span className="muted">efficient</span></b></div>
        </>
      )}
      {p.note && <p className="muted fl-small fl-note">{p.note}</p>}
      <details className="fl-tune">
        <summary className="muted"><Hi icon={ChevronRightIcon} size={13} /> Adjust the estimate</summary>
        <div className="fl-form">
          <label>Rest of the machine, W
            <input className="input" inputMode="decimal" value={base} placeholder={p.model ? String(p.model.baseWatts) : ''} onChange={(e) => setBase(e.target.value)} onBlur={() => save({ baseWatts: base.trim() ? Number(base) : null })} />
          </label>
          <label>Power supply efficiency, %
            <input className="input" inputMode="numeric" value={eff} placeholder={p.model ? String(Math.round(p.model.efficiency * 100)) : ''} onChange={(e) => setEff(e.target.value)} onBlur={() => save({ efficiency: eff.trim() ? Number(eff) / 100 : null })} />
          </label>
        </div>
        <p className="muted fl-small">A plug-in power meter's reading at idle, minus what the sensors show, is the best figure for the first box.</p>
      </details>
      {status && <div className="muted fl-small">{rateLabel(status)}</div>}
    </Panel>
  )
}

function EnergyPanel({ d }: { d: FleetDeviceDetail }) {
  const e = d.energy
  const max = Math.max(0.001, ...d.daily.map((x) => x.kwh))
  return (
    <Panel title="Energy" right={e.avgWatts != null ? `Average ${watts(e.avgWatts)}` : '–'}>
      <div className="fl-energy">
        <Figure label="Today" value={money(e.todayCost)} note={`${e.todayKwh.toFixed(2)} kWh`} />
        <Figure label="This month" value={money(e.monthCost)} note={`${e.monthKwh.toFixed(1)} kWh`} />
        <Figure label="Projected month" value={money(e.projectedMonthCost)} note={`${e.projectedMonthKwh ?? '–'} kWh`} />
        <Figure label="Projected year" value={money(e.projectedYearCost)} />
      </div>
      <div className="fl-days" aria-label="Energy per day, last 30 days">
        {d.daily.map((x) => (
          <span key={x.day} className="fl-day" title={`${x.day}: ${x.kwh.toFixed(2)} kWh${d.temporary ? '' : `, up ${x.upPct}%`}`}>
            <span style={{ height: `${(x.kwh / max) * 100}%` }} />
          </span>
        ))}
      </div>
      <div className="muted fl-small">kWh per day, last {d.daily.length} days</div>
    </Panel>
  )
}

function ProcessPanel({ procs, offlineLabel }: { procs: FleetProcess[] | null; offlineLabel: string | null }) {
  const [sort, setSort] = useState<SortKey>('cpu')
  const [filter, setFilter] = useState('')
  const [open, setOpen] = useState<number | null>(null)
  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const list = (procs || []).filter((p) => !q || p.name.toLowerCase().includes(q) || p.cmd.toLowerCase().includes(q) || String(p.pid) === q)
    const by: Record<SortKey, (a: FleetProcess, b: FleetProcess) => number> = {
      cpu: (a, b) => b.cpu - a.cpu,
      mem: (a, b) => b.mem - a.mem,
      pid: (a, b) => a.pid - b.pid,
      name: (a, b) => a.name.localeCompare(b.name),
    }
    return [...list].sort(by[sort])
  }, [procs, sort, filter])
  const head = (key: SortKey, label: string, cls = '') => (
    <th className={`${cls}${sort === key ? ' on' : ''}`}><button onClick={() => setSort(key)}>{label}</button></th>
  )
  return (
    <Panel title="Processes" className="fl-proc" right={
      <input className="input fl-filter" placeholder="Filter" aria-label="Filter processes" value={filter} onChange={(e) => setFilter(e.target.value)} />
    }>
      {offlineLabel ? <div className="muted fl-small">{offlineLabel}.</div> : !procs ? <div className="muted fl-small">Asking for processes…</div> : (
        <div className="fl-proc-scroll">
          <table>
            <thead><tr>{head('pid', 'PID', 'num')}{head('name', 'Program')}<th className="hide-narrow">User</th>{head('cpu', 'CPU %', 'num')}{head('mem', 'Memory', 'num')}</tr></thead>
            <tbody>
              {rows.map((p) => (
                <React.Fragment key={p.pid}>
                  <tr onClick={() => setOpen(open === p.pid ? null : p.pid)} className={open === p.pid ? 'open' : ''}>
                    <td className="num muted">{p.pid}</td>
                    <td className="fl-pname" title={p.cmd}>{p.name}<span className="fl-pargs hide-narrow"> {p.cmd.startsWith(p.name) ? p.cmd.slice(p.name.length) : ''}</span></td>
                    <td className="muted hide-narrow">{p.user}</td>
                    <td className="num"><span className={`fl-pcpu ${heat(Math.min(100, p.cpu))}`}>{p.cpu.toFixed(1)}</span></td>
                    <td className="num">{bytes(p.mem)}</td>
                  </tr>
                  {open === p.pid && (
                    <tr className="fl-pcmd"><td colSpan={5}><code>{p.cmd}</code><div className="muted">PID {p.pid} · parent {p.ppid} · {p.user}{p.threads ? ` · ${p.threads} threads` : ''} · {p.memPct}% of memory</div></td></tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
          <div className="muted fl-small">Top {procs.length} by CPU. CPU is a share of one core, as top shows it.</div>
        </div>
      )}
    </Panel>
  )
}

function DeviceAdmin({ d, onBack, onSaved, onChanged }: { d: FleetDeviceDetail; onBack: () => void; onSaved: (next: FleetDevice) => void; onChanged: () => void }) {
  const [name, setName] = useState(d.name)
  const save = async (patch: Parameters<typeof setFleetDevice>[1]) => {
    try { onSaved(await setFleetDevice(d.id, patch)) } catch (e: any) { pushToast(e.message) }
  }
  const forget = async () => {
    if (!window.confirm(`Forget ${d.name} and its history? If its agent is still running it will reappear.`)) return
    try { await forgetFleetDevice(d.id); onChanged(); onBack() } catch (e: any) { pushToast(e.message) }
  }
  return (
    <section className="card dev-card fl-admin">
      <div className="fl-form">
        <label>Name
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name !== d.name && save({ name })} />
        </label>
      </div>
      <label className="fl-admin-switch">
        <span><b>Temporary</b><span className="muted">Comes and goes. Hidden while it’s not connected, with no alerts.</span></span>
        <Switch checked={!!d.temporary} onChange={(temporary) => save({ temporary })} label="Temporary" />
      </label>
      <div className="fl-admin-actions">
        <span className="muted fl-small">{d.hostname} · {d.local ? 'this machine, read by Totem' : 'reports with the agent'}</span>
        <span>
          <button className="btn compact" onClick={() => save({ hidden: !d.hidden })}>{d.hidden ? 'Show on Fleet' : 'Hide'}</button>{' '}
          {!d.local && <button className="btn compact" onClick={forget}>Forget</button>}
        </span>
      </div>
    </section>
  )
}

