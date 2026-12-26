// The Home tab: the room at a glance (lights, scenes, next alarm, now playing,
// device health, automations), the automations editor, and the alarms screen's
// place (/home/alarms, which the alarm editor fills). Phone first; on a wide
// window the room sits beside the rest. docs/home-design.md §7.
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react'
import type { NavTarget } from '../router'
import { Hi } from '../icons'
import '../productivity/kit.css'
import './home.css'
import AlarmsView from './alarms/AlarmsView'
import { alarmIdOf } from './alarms/model'
import AutomationEditor from './AutomationEditor'
import { AutomationList } from './AutomationList'
import { ArrowPathIcon, HomeIcon, SignalSlashIcon } from './controls'
import { Health, NextAlarm, NowPlaying } from './Panels'
import { Lights, Scenes } from './Room'
import { defaultRoom, isOn, roomsOf, roomView } from './state'
import { useHome, type HomeControl } from './useHome'
import type { HomeSnapshot } from './types'
import { WrenchScrewdriverIcon } from './admin/icons'
import { desktopChrome } from '../desktop'

// The admin screens load only when opened (home/admin/, docs/home.md § Admin).
const AdminView = lazy(() => import('./admin/AdminView'))
// The desktop app's Voice test (docs/home.md § Voice test): its own chunk, opened over the whole window.
const VoiceTest = lazy(() => import('./voiceTest/VoiceTest'))

const ROOM_KEY = 'totem.home.room'
const readRoom = (): string | null | undefined => {
  try {
    const v = localStorage.getItem(ROOM_KEY)
    return v === null ? undefined : v === '' ? null : v
  } catch { return undefined }
}
const keepRoom = (id: string | null) => { try { localStorage.setItem(ROOM_KEY, id ?? '') } catch { /* private window */ } }

type Props = {
  sub: string | null
  hash: string | null
  onNavigate: (target: NavTarget) => void
  onAuthError: () => void
}

/** The scroller is full width, so its scrollbar sits at the shell's edge; the page inside is capped. */
export default function HomeView(props: Props) {
  return <div className="view hm-scroll"><HomeScreens {...props} /></div>
}

function HomeScreens({ sub, hash, onNavigate, onAuthError }: Props) {
  const control = useHome({ onAuthError })
  const { status, statusError, snapshot, connected } = control
  // Stable, so the memoised automation list is not redrawn by every light's event.
  const goHome = useCallback(() => onNavigate({ tab: 'home', sub: null, hash: null }), [onNavigate])
  // An alarm's id opens its editor (an alarm automation in the list); none opens the list.
  const openAlarms = useCallback((id?: string) => onNavigate({ tab: 'home', sub: 'alarms', hash: id ? `edit-${id}` : null }), [onNavigate])
  const openInAlarms = useCallback((hash: string | null) => onNavigate({ tab: 'home', sub: 'alarms', hash }), [onNavigate])
  const openEditor = useCallback((id: string) => onNavigate({ tab: 'home', sub: 'automations', hash: id }), [onNavigate])
  const openAdmin = useCallback(() => onNavigate({ tab: 'home', sub: 'admin' }), [onNavigate])
  // Desktop app only: it is the Mac's microphone and speakers standing in for the satellite's.
  // Offered while HA is down too: the overlay says what is wrong.
  const [voiceTest, setVoiceTest] = useState(false)
  const openVoiceTest = useMemo(() => (desktopChrome() ? () => setVoiceTest(true) : undefined), [])
  const closeVoiceTest = useCallback(() => setVoiceTest(false), [])

  if (!status) {
    return (
      <div className="pk-page hm-view">
        {statusError
          ? <Notice title="Couldn't reach Totem's Home connection" body={statusError} action={<button type="button" className="pk-btn" onClick={control.retry}>Try again</button>} />
          : <div className="pk-card pk-empty" aria-busy>Loading…</div>}
      </div>
    )
  }
  if (!status.configured) {
    return (
      <div className="pk-page hm-view">
        <Notice
          icon={HomeIcon}
          title="Home Assistant isn't set up"
          body="Connect Totem to your Home Assistant to control the room's lights, speaker and automations from here."
          action={<button type="button" className="pk-btn pk-primary" onClick={() => onNavigate({ tab: 'settings', sub: 'connections', hash: 'home-assistant' })}>Set up in Settings</button>}
        />
      </div>
    )
  }

  // Totem's alarm automations are edited as alarms, never as automations.
  const alarmFromAutomation = sub === 'automations' && hash ? alarmIdOf(hash) : null
  if (sub === 'alarms' || alarmFromAutomation) {
    return (
      <AlarmsView
        snapshot={snapshot} rings={control.rings} changed={control.alarmsChanged} live={!control.streamDown}
        hash={alarmFromAutomation ? `edit-${alarmFromAutomation}` : hash} connected={connected}
        onBack={goHome} onOpen={openInAlarms} onAuthError={onAuthError}
      />
    )
  }
  if (sub === 'automations' && hash) {
    return (
      <div className="pk-page hm-view">
        <AutomationEditor
          key={hash} id={hash} snapshot={snapshot} onAuthError={onAuthError}
          onClose={goHome} onSaved={goHome} onAlarms={() => openAlarms()}
        />
      </div>
    )
  }
  if (sub === 'admin') {
    return (
      <Suspense fallback={<div className="pk-page hm-view"><div className="pk-card pk-empty" aria-busy>Loading…</div></div>}>
        <AdminView onBack={goHome} disabled={!connected} />
      </Suspense>
    )
  }

  return (
    <div className="pk-page hm-view">
      {!connected && (
        <Notice
          tone="warn" icon={SignalSlashIcon}
          title="Home Assistant isn't answering"
          body={snapshot ? 'Totem can\'t reach it right now, so this is the last state it sent. The controls come back with it.' : 'Totem can\'t reach it right now and keeps trying.'}
          detail={status.error || control.health?.ha.detail || undefined}
          action={<button type="button" className="pk-btn pk-compact" onClick={control.retry}><Hi icon={ArrowPathIcon} size={14} /> Retry</button>}
        />
      )}
      {connected && control.streamDown && (
        <p className="hm-stream-note" role="status">Live updates paused; reconnecting…</p>
      )}
      {snapshot
        ? <Room snapshot={snapshot} change={control.change} disabled={!connected} reconnecting={control.streamDown} version={status.haVersion} onAlarms={openAlarms} onEdit={openEditor} onAdmin={openAdmin} onVoiceTest={openVoiceTest} />
        : connected && <div className="pk-card pk-empty" aria-busy>Reading the house…</div>}
      {!snapshot && !connected && <Health health={control.health} version={null} onVoiceTest={openVoiceTest} />}
      {voiceTest && <Suspense fallback={null}><VoiceTest onClose={closeVoiceTest} /></Suspense>}
    </div>
  )
}

function Room({ snapshot, change, disabled, reconnecting, version, onAlarms, onEdit, onAdmin, onVoiceTest }: {
  snapshot: HomeSnapshot
  change: HomeControl['change']
  disabled: boolean
  reconnecting: boolean
  version: string | null
  onAlarms: (id?: string) => void
  onEdit: (id: string) => void
  onAdmin: () => void
  onVoiceTest?: () => void
}) {
  const rooms = useMemo(() => roomsOf(snapshot), [snapshot])
  const [room, setRoom] = useState<string | null>(() => defaultRoom(snapshot, readRoom()))
  // A room that went away (renamed or deleted in HA) falls back to the default.
  useEffect(() => {
    if (!rooms.some((r) => r.id === room)) setRoom(defaultRoom(snapshot, undefined))
  }, [rooms, room, snapshot])
  const pick = (id: string | null) => { setRoom(id); keepRoom(id) }
  const view = useMemo(() => roomView(snapshot, room), [snapshot, room])
  const name = rooms.find((r) => r.id === room)?.name ?? 'Home'
  const lit = view.lights.filter((e) => e.domain === 'light' && isOn(e)).length
  const lights = view.lights.filter((e) => e.domain === 'light').length
  const climate = view.climate.map((e) => `${e.state}${typeof e.attrs.unit_of_measurement === 'string' ? ` ${e.attrs.unit_of_measurement}` : ''}`)
  const empty = !view.lights.length && !view.scenes.length
  const onNew = useCallback(() => onEdit('new'), [onEdit])

  return (
    <>
      <header className="pk-card hm-head">
        <div className="hm-head-line">
          <div className="hm-head-title">
            <h1 className="pk-title">{name}</h1>
            <span className="pk-sub">
              {[lights ? (lit ? `${lit} of ${lights} light${lights === 1 ? '' : 's'} on` : 'Lights off') : null, ...climate].filter(Boolean).join(' · ') || 'Nothing here yet'}
            </span>
          </div>
          {/* Said only when something is wrong; working is what the page looks like. */}
          <span className="hm-conn-slot" role="status">
            {(disabled || reconnecting) && <span className={`hm-conn ${disabled ? 'bad' : 'wait'}`}><span className="pk-dot" aria-hidden />{disabled ? 'Offline' : 'Reconnecting'}</span>}
          </span>
          <button type="button" className="pk-icon-btn pk-compact pk-ghost" onClick={onAdmin} aria-label="Admin: pairing, integrations, areas, voice, backups" title="Admin"><Hi icon={WrenchScrewdriverIcon} size={18} /></button>
        </div>
        {rooms.length > 1 && (
          <div className="hm-rooms" role="group" aria-label="Rooms">
            {rooms.map((r) => (
              <button key={r.id ?? ''} type="button" className="pk-chip" aria-pressed={r.id === room} onClick={() => pick(r.id)}>{r.name}</button>
            ))}
          </div>
        )}
      </header>
      {/* In reading order, as a phone shows it (the bedside: alarm and music first). From
          980px the grid places them in two columns (home.css), without changing that order. */}
      <div className="hm-grid">
        <NextAlarm alarm={snapshot.nextAlarm} onOpen={() => onAlarms()} />
        <NowPlaying speakers={view.speakers} offline={view.offline} change={change} disabled={disabled} />
        <div className="hm-room-cards">
          {empty ? (
            <div className="pk-card pk-empty hm-room-empty">
              <Hi icon={HomeIcon} size={28} />
              <p><strong>Nothing in {name} yet.</strong><br />Lights, plugs and scenes appear here once they're in this area in Home Assistant.</p>
            </div>
          ) : (
            <>
              {view.lights.length > 0 && <Lights view={view} change={change} disabled={disabled} roomName={name} />}
              <Scenes view={view} disabled={disabled} />
            </>
          )}
        </div>
        <Health health={snapshot.health} version={version} onVoiceTest={onVoiceTest} />
      </div>
      <AutomationList
        automations={snapshot.automations} change={change} disabled={disabled}
        onEdit={onEdit} onNew={onNew} onAlarms={onAlarms}
      />
    </>
  )
}

function Notice({ title, body, detail, action, icon, tone }: { title: string; body: string; detail?: string; action?: React.ReactNode; icon?: React.ComponentType<React.SVGProps<SVGSVGElement>>; tone?: 'warn' }) {
  return (
    <div className={`pk-card hm-notice${tone ? ` ${tone}` : ''}`} role={tone ? 'alert' : undefined}>
      {icon && <span className="hm-notice-icon" aria-hidden><Hi icon={icon} size={22} /></span>}
      <div className="hm-notice-text"><strong>{title}</strong><span className="hm-meta" title={detail}>{body}</span></div>
      {action}
    </div>
  )
}
