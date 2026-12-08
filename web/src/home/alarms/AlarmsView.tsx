// /home/alarms: Totem's alarms. What rings now (Snooze, Dismiss) on top, then a quick
// add (time, days, Add), the list with each next ring in words, skip-next with its
// undo and an on/off switch, and the alarm settings (the backup ring test). An alarm
// opens its editor at #edit-<id>; #new is the full editor for a new one; #<id> (the
// `home.alarm` push) shows that alarm, ringing. docs/home.md § Alarms.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BellAlertIcon, BellSlashIcon, ForwardIcon } from '@heroicons/react/24/outline'
import { ApiError, AuthError } from '../../api'
import { Hi } from '../../icons'
import { pushToast } from '../../toast'
import { Switch } from '../../components/settings/ui'
import { ArrowPathIcon, BellIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon } from '../controls'
import type { AlarmRing, HomeSnapshot } from '../types'
import { deleteAlarm, dismissAlarm, saveAlarm, skipNextAlarm, snoozeAlarm, testBackupRing } from './api'
import AlarmForm from './AlarmForm'
import {
  alarmPayload, blankAlarm, changedFields, clockIn, inSentence, latestRing, MAX_ALARMS, nextWords, normalizeAlarm, repeatWords, ringNow, ringWords, skippableRing, specOf, timeWords, todayKey, type RingNow,
} from './model'
import type { AlarmSpec, AlarmsPayload, AlarmView } from './types'
import { useAlarms, useMinute, uses24h } from './useAlarms'
import './alarms.css'

type Props = {
  snapshot: HomeSnapshot | null
  rings: Record<string, AlarmRing> | undefined
  changed: number
  hash: string | null
  connected: boolean
  /** The live stream is up; when it comes back the list is read again. */
  live?: boolean
  onBack: () => void
  /** Move within the alarms screen: `edit-<id>`, `new`, an alarm id, or null for the list. */
  onOpen: (hash: string | null) => void
  onAuthError: () => void
}

const words = (e: unknown) => (e instanceof Error ? e.message : String(e || 'failed'))
const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone } catch { return 'UTC' } }

/** The zone alarms ring in: Home Assistant's, else Totem's. */
export const zoneOf = (data: AlarmsPayload | null) => data?.timeZone.ha || data?.timeZone.totem || browserZone()

export default function AlarmsView({ snapshot, rings, changed, hash, connected, live = true, onBack, onOpen, onAuthError }: Props) {
  const { data, error, reload, put, drop } = useAlarms({ changed, onAuthError })
  // Events missed while the stream was down (a ring, an edit elsewhere): read the list again when it is back.
  const wasLive = useRef(live)
  useEffect(() => { if (live && !wasLive.current) void reload(); wasLive.current = live }, [live, reload])
  const now = useMinute()
  const clock24 = useMemo(uses24h, [])
  const tz = zoneOf(data)
  const editing = hash?.startsWith('edit-') ? hash.slice(5) : null
  const creating = hash === 'new'
  const focus = !editing && !creating ? hash : null
  // A Snooze or Dismiss shows at once; the stream's own event confirms it.
  const [local, setLocal] = useState<Record<string, AlarmRing>>({})
  // The quick add's draft, handed to the full editor by "More options".
  const pending = useRef<AlarmSpec | null>(null)

  const fail = useCallback((what: string, e: unknown) => {
    if (e instanceof AuthError) { onAuthError(); return }
    pushToast(`${what}: ${words(e)}`, 'error')
  }, [onAuthError])

  const ringing = useMemo(() => {
    if (!data) return [] as { alarm: AlarmView; ring: RingNow }[]
    const out: { alarm: AlarmView; ring: RingNow }[] = []
    for (const alarm of data.alarms) {
      const auto = snapshot?.automations.find((a) => a.id === `totem_alarm_${alarm.id}`)
      const ring = ringNow(alarm, { ring: latestRing(rings?.[alarm.id], local[alarm.id]), now: Date.now(), opened: focus === alarm.id, lastTriggered: auto?.lastTriggered ?? null })
      if (ring) out.push({ alarm, ring })
    }
    return out
    // `now` re-runs it each minute: a ring older than the hour stops showing.
  }, [data, rings, local, snapshot, focus, now]) // eslint-disable-line react-hooks/exhaustive-deps

  // The alarm a push names: its ringing card is on top already; otherwise its row is brought into view.
  // Once, after the list and the house are in, so it never fights a scroll.
  const landed = useRef<string | null>(null)
  useEffect(() => {
    if (!focus || !data || !snapshot || landed.current === focus) return
    landed.current = focus
    if (ringing.some((r) => r.alarm.id === focus)) return
    document.getElementById(`alarm-${focus}`)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
  }, [focus, data, snapshot, ringing])

  if (editing || creating) {
    const alarm = editing ? data?.alarms.find((a) => a.id === editing) ?? null : null
    if (editing && data && !alarm) {
      return (
        <Page title="Alarm" sub="Not found" onBack={() => onOpen(null)}>
          <div className="pk-card pk-empty"><Hi icon={BellSlashIcon} size={28} /><p>This alarm isn't in Totem any more. It may have been deleted on another device.</p></div>
        </Page>
      )
    }
    if (!data) return <Page title="Alarm" onBack={() => onOpen(null)}><Loading error={error} retry={reload} /></Page>
    const start = alarm ? specOf(alarm) : pending.current ?? blankAlarm()
    return (
      <Editor
        key={hash} start={start} isNew={!alarm} tz={tz} snapshot={snapshot} clock24={clock24} connected={connected}
        onDone={(saved) => { pending.current = null; if (saved) put(saved); onOpen(null) }}
        onDeleted={(id) => { drop(id); onOpen(null) }}
        onAuthError={onAuthError}
      />
    )
  }

  const quickAdd = data && (
    <QuickAdd
      tz={tz} now={now} empty={!data.alarms.length} full={data.alarms.length >= MAX_ALARMS} clock24={clock24}
      onSaved={(alarm) => put(alarm)}
      onMore={(draft) => { pending.current = draft; onOpen('new') }}
      onAuthError={onAuthError}
    />
  )
  const next = data?.nextAlarm
  const sub = !data ? ' ' : next ? `Next: ${ringWords(Date.parse(next.at), now, tz, clock24)}` : data.alarms.some((a) => a.enabled) ? 'Nothing rings this week' : 'No alarm set'

  return (
    <Page title="Alarms" sub={sub} onBack={onBack} action={data && data.alarms.length > 0 && <button type="button" className="pk-btn pk-compact" onClick={() => onOpen('new')}><Hi icon={PlusIcon} size={14} /> New</button>}>
      {!connected && (
        <div className="pk-card hm-notice warn" role="status">
          <div className="hm-notice-text"><strong>Home Assistant isn't answering</strong><span className="hm-meta">Changes are kept in Totem and written to it when it's back. Alarms already in Home Assistant still ring.</span></div>
        </div>
      )}
      {ringing.map(({ alarm, ring }) => (
        <Ringing key={alarm.id} alarm={alarm} ring={ring} tz={tz} clock24={clock24}
          onSnooze={async () => {
            try {
              await snoozeAlarm(alarm.id)
              setLocal((l) => ({ ...l, [alarm.id]: { id: alarm.id, state: 'snoozed', at: new Date().toISOString(), snoozes: ring.snoozes + 1 } }))
              void reload()
            } catch (e) { fail('Couldn\'t snooze', e) }
          }}
          onDismiss={async () => {
            try {
              await dismissAlarm(alarm.id)
              setLocal((l) => ({ ...l, [alarm.id]: { id: alarm.id, state: 'dismissed', at: new Date().toISOString(), snoozes: ring.snoozes } }))
              void reload()
              if (focus === alarm.id) onOpen(null)
            } catch (e) { fail('Couldn\'t dismiss', e) }
          }}
        />
      ))}
      {!data ? <Loading error={error} retry={reload} /> : (
        <>
          <SyncNotes data={data} />
          {!data.alarms.length && quickAdd}
          {data.alarms.length > 0 && (
            <section className="pk-card hm-card" aria-label="Your alarms">
              <ul className="al-list">
                {sortAlarms(data.alarms).map((a) => (
                  <AlarmRow key={a.id} alarm={a} now={now} tz={tz} clock24={clock24} focused={focus === a.id}
                    onOpen={() => onOpen(`edit-${a.id}`)} onChanged={(saved) => { put(saved); void reload() }} fail={fail} />
                ))}
              </ul>
            </section>
          )}
          {data.alarms.length > 0 && quickAdd}
          <Settings data={data} fail={fail} />
        </>
      )}
    </Page>
  )
}

/** Soonest first, then the ones that are off, by time. */
export function sortAlarms(list: AlarmView[]): AlarmView[] {
  const key = (a: AlarmView) => (a.nextAt ? Date.parse(a.nextAt) : Number.MAX_SAFE_INTEGER)
  return list.slice().sort((a, b) => Number(b.enabled) - Number(a.enabled) || key(a) - key(b) || a.time.localeCompare(b.time))
}

function Page({ title, sub, onBack, action, children }: { title: string; sub?: string; onBack: () => void; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="pk-page hm-view al-view">
      <div className="pk-card hm-ed-head">
        <button type="button" className="pk-icon-btn pk-ghost" onClick={onBack} aria-label="Back" title="Back"><Hi icon={ChevronLeftIcon} size={20} /></button>
        <div className="hm-ed-title"><h1 className="pk-title">{title}</h1>{sub && <span className="pk-sub">{sub}</span>}</div>
        {action}
      </div>
      {children}
    </div>
  )
}

function Loading({ error, retry }: { error: string | null; retry: () => void }) {
  if (!error) return <div className="pk-card pk-empty" aria-busy>Loading alarms…</div>
  return (
    <div className="pk-card hm-notice warn" role="alert">
      <div className="hm-notice-text"><strong>Couldn't load the alarms</strong><span className="hm-meta">{error}</span></div>
      <button type="button" className="pk-btn pk-compact" onClick={retry}><Hi icon={ArrowPathIcon} size={14} /> Try again</button>
    </div>
  )
}

function Ringing({ alarm, ring, tz, clock24, onSnooze, onDismiss }: {
  alarm: AlarmView; ring: RingNow; tz: string; clock24: boolean; onSnooze: () => Promise<void>; onDismiss: () => Promise<void>
}) {
  const [busy, setBusy] = useState<'snooze' | 'dismiss' | null>(null)
  const run = (which: 'snooze' | 'dismiss', fn: () => Promise<void>) => async () => { setBusy(which); try { await fn() } finally { setBusy(null) } }
  const left = alarm.snooze.max - ring.snoozes
  const snoozed = ring.state === 'snoozed'
  const title = alarm.label || `${timeWords(alarm.time, clock24)} alarm`
  // The backup has no snooze: it rings the satellite until stopped, or 15 minutes.
  const eyebrow = snoozed ? 'Snoozed' : ring.backup ? 'Backup ringing' : `Ringing${ring.assumed ? ' · from the alert' : ''}`
  const meta = snoozed && ring.until ? `Rings again at ${timeWords(clockIn(ring.until, tz), clock24)}`
    : ring.backup ? 'Home Assistant missed it, so Totem is ringing the satellite.'
      : `Since ${timeWords(clockIn(ring.since, tz), clock24)}`
  return (
    <section className={`pk-card al-ringing${snoozed ? ' snoozed' : ''}`} role="alert" aria-label={`${title} ${snoozed ? 'snoozed' : 'ringing'}`}>
      <div className="al-ring-line">
        <span className="al-ring-icon" aria-hidden><Hi icon={snoozed ? BellIcon : BellAlertIcon} size={26} /></span>
        <div className="hm-alarm-text">
          <span className="hm-eyebrow">{eyebrow}</span>
          <strong className="al-ring-title">{title}</strong>
          <span className="hm-meta al-wrap">{meta}</span>
        </div>
      </div>
      <div className="al-ring-actions">
        {!snoozed && !ring.backup && (
          <button type="button" className="pk-btn al-big" disabled={busy !== null || left <= 0} onClick={run('snooze', onSnooze)}>
            {busy === 'snooze' ? 'Snoozing…' : left > 0 ? `Snooze ${alarm.snooze.minutes} min` : 'No snoozes left'}
          </button>
        )}
        <button type="button" className="pk-btn pk-primary al-big" disabled={busy !== null} onClick={run('dismiss', onDismiss)}>
          {busy === 'dismiss' ? (ring.backup ? 'Stopping…' : 'Dismissing…') : ring.backup ? 'Stop' : 'Dismiss'}
        </button>
      </div>
    </section>
  )
}

function SyncNotes({ data }: { data: AlarmsPayload }) {
  const notes: { title: string; body: string }[] = []
  if (data.sync?.ok === false) notes.push({ title: 'Home Assistant hasn\'t taken the latest change', body: `${data.sync.error || 'It refused the write'}. Totem keeps it and tries again while Home Assistant is connected.` })
  if (data.sync?.conflicts?.length) notes.push({ title: 'Some alarms aren\'t in Home Assistant', body: `It already has automations Totem didn't make with these ids, which Totem won't overwrite: ${data.sync.conflicts.join(', ')}. Delete them in Home Assistant, or delete and remake the alarm here.` })
  if (data.away?.reason) notes.push({ title: 'Away days can\'t reach Home Assistant', body: data.away.reason })
  if (data.timeZone.note) notes.push({ title: 'Two time zones', body: data.timeZone.note })
  return <>{notes.map((n) => (
    <div key={n.title} className="pk-card hm-notice warn" role="status">
      <div className="hm-notice-text"><strong>{n.title}</strong><span className="hm-meta">{n.body}</span></div>
    </div>
  ))}</>
}

function QuickAdd({ tz, now, empty, full, clock24, onSaved, onMore, onAuthError }: {
  tz: string; now: number; empty: boolean; full: boolean; clock24: boolean; onSaved: (a: AlarmView) => void; onMore: (draft: AlarmSpec) => void; onAuthError: () => void
}) {
  const [draft, setDraft] = useState<AlarmSpec>(() => blankAlarm())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const result = await saveAlarm(null, alarmPayload(draft, { isNew: true }))
      onSaved(result.alarm)
      const when = result.alarm.nextAt ? ringWords(Date.parse(result.alarm.nextAt), Date.now(), tz, clock24) : null
      pushToast(result.synced ? `Alarm set${when ? `: ${when}` : ''}` : 'Alarm saved in Totem. Home Assistant gets it when it\'s back.', result.synced ? 'success' : 'info')
      setDraft(blankAlarm(draft.time))
    } catch (e) {
      if (e instanceof AuthError) onAuthError()
      else setError(words(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="pk-card hm-card al-quick" aria-label="Add an alarm">
      <div className="hm-card-head"><h2 className="hm-h">{empty ? 'Set an alarm' : 'Add an alarm'}</h2></div>
      {full && <p className="hm-empty-line">Totem keeps at most {MAX_ALARMS} alarms. Delete one to add another.</p>}
      {empty && <p className="hm-empty-line">Alarms ring from Home Assistant on their own, even when Totem is off. Pick a time and the days.</p>}
      {!full && (
        <AlarmForm
          quick draft={draft} onChange={(d) => { setDraft(d); setError(null) }} onSave={() => void save()} tz={tz} now={now}
          entities={[]} saving={saving} error={error} saveLabel="Add alarm" onMore={() => onMore(draft)} clock24={clock24}
        />
      )}
    </section>
  )
}

function AlarmRow({ alarm, now, tz, clock24, focused, onOpen, onChanged, fail }: {
  alarm: AlarmView; now: number; tz: string; clock24: boolean; focused: boolean
  onOpen: () => void; onChanged: (a: AlarmView) => void; fail: (what: string, e: unknown) => void
}) {
  const [busy, setBusy] = useState(false)
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const on = enabled ?? alarm.enabled
  const w = nextWords({ ...alarm, enabled: on, nextAt: on === alarm.enabled ? alarm.nextAt : null }, now, tz, { clock24 })
  const today = todayKey(now, tz)
  const canSkip = on && !alarm.skipNext && skippableRing(alarm, now, tz) !== null
  const act = async (fn: () => Promise<AlarmView>, what: string) => {
    setBusy(true)
    try { onChanged(await fn()) } catch (e) { fail(what, e) } finally { setBusy(false) }
  }
  const toggle = (value: boolean) => {
    setEnabled(value)
    void act(async () => (await saveAlarm(alarm.id, { enabled: value })).alarm, value ? 'Couldn\'t turn it on' : 'Couldn\'t turn it off').finally(() => setEnabled(null))
  }
  const name = alarm.label || repeatWords(alarm, today)
  return (
    <li id={`alarm-${alarm.id}`} className={`al-row${on ? '' : ' off'}${focused ? ' focused' : ''}`}>
      <button type="button" className="al-row-main" onClick={onOpen} aria-label={`${timeWords(alarm.time, clock24)}, ${name}. ${w.when}. Edit`}>
        <span className="al-row-time">{timeWords(alarm.time, clock24)}</span>
        <span className="hm-light-text">
          <span className="hm-name">{alarm.label ? `${alarm.label} · ${repeatWords(alarm, today)}` : repeatWords(alarm, today)}</span>
          <span className="hm-meta">{w.skipped ? `${w.skipped} · then ${inSentence(w.when)}` : w.when}{!w.skipped && w.until && <> · <span className="al-nw">{w.until}</span></>}</span>
        </span>
        <Hi icon={ChevronRightIcon} size={16} className="hm-chev" />
      </button>
      <span className="al-row-tools">
        {alarm.skipNext && on && alarm.skipNext >= today ? (
          <button type="button" className="pk-btn pk-compact" disabled={busy} onClick={() => void act(async () => (await skipNextAlarm(alarm.id, false)).alarm, 'Couldn\'t undo the skip')}>Undo skip</button>
        ) : canSkip ? (
          <button type="button" className="pk-btn pk-compact pk-ghost" disabled={busy} title="Skip only the next ring"
            onClick={() => void act(async () => (await skipNextAlarm(alarm.id, true)).alarm, 'Couldn\'t skip it')}><Hi icon={ForwardIcon} size={14} /> Skip next</button>
        ) : null}
        <Switch label={`${name} ${on ? 'on' : 'off'}`} checked={on} disabled={busy} onChange={toggle} />
      </span>
    </li>
  )
}

function Editor({ start, isNew, tz, snapshot, clock24, connected, onDone, onDeleted, onAuthError }: {
  start: AlarmSpec; isNew: boolean; tz: string; snapshot: HomeSnapshot | null; clock24: boolean; connected: boolean
  onDone: (saved: AlarmView | null) => void; onDeleted: (id: string) => void; onAuthError: () => void
}) {
  const now = useMinute()
  // Everything the bridge fills in is in the draft from the start, so Save sends the alarm as shown.
  const [initial] = useState<AlarmSpec>(() => { try { return normalizeAlarm(start) } catch { return start } })
  const [draft, setDraft] = useState<AlarmSpec>(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    // An edit sends only what changed, so a skip set meanwhile (by voice, another device) stays.
    const changes = isNew ? null : changedFields(initial, draft)
    if (changes && !Object.keys(changes).length) { onDone(null); return }
    setSaving(true)
    setError(null)
    try {
      const result = await saveAlarm(isNew ? null : draft.id, changes ?? alarmPayload(draft, { isNew }))
      if (!result.synced) pushToast('Saved in Totem. Home Assistant gets it when it\'s back.', 'info')
      onDone(result.alarm)
    } catch (e) {
      if (e instanceof AuthError) onAuthError()
      else setError(e instanceof ApiError || e instanceof Error ? e.message : String(e))
      setSaving(false)
    }
  }
  const remove = async () => {
    try {
      await deleteAlarm(draft.id)
      pushToast('Alarm deleted', 'success')
      onDeleted(draft.id)
    } catch (e) {
      if (e instanceof AuthError) onAuthError()
      else setError(words(e))
    }
  }
  const w = nextWords({ ...draft, nextAt: null }, now, tz, { clock24 })
  return (
    <Page title={isNew ? 'New alarm' : draft.label || `${timeWords(draft.time, clock24)} alarm`} sub={w.skipped ? `${w.skipped} · then ${inSentence(w.when)}` : w.until ? `${w.when} · ${w.until}` : w.when} onBack={() => onDone(null)}>
      {!connected && (
        <div className="pk-card hm-notice warn" role="status">
          <div className="hm-notice-text"><strong>Home Assistant isn't answering</strong><span className="hm-meta">A save is kept in Totem and written to Home Assistant when it's back.</span></div>
        </div>
      )}
      <section className="pk-card hm-card al-editor" aria-label="Alarm">
        <AlarmForm
          draft={draft} onChange={(d) => { setDraft(d); setError(null) }} onSave={() => void save()} onCancel={() => onDone(null)}
          onDelete={isNew ? undefined : () => void remove()} tz={tz} now={now} entities={snapshot?.entities ?? []} media={snapshot?.media ?? []}
          saving={saving} error={error} expanded={isNew} saveLabel={isNew ? 'Add alarm' : 'Save'}
        />
      </section>
    </Page>
  )
}

function Settings({ data, fail }: { data: AlarmsPayload; fail: (what: string, e: unknown) => void }) {
  const [state, setState] = useState<{ busy: boolean; result: string | null; error: string | null }>({ busy: false, result: null, error: null })
  const test = async () => {
    setState({ busy: true, result: null, error: null })
    try {
      const r = await testBackupRing() as { seconds?: number }
      setState({ busy: false, result: `The satellite is ringing for ${r.seconds ?? 15} s.`, error: null })
      window.setTimeout(() => setState((st) => (st.result ? { ...st, result: null } : st)), 20_000)
    } catch (e) {
      if (e instanceof AuthError) { fail('Couldn\'t ring the backup', e); setState({ busy: false, result: null, error: null }); return }
      const approval = e instanceof ApiError && /^APPROVAL_/.test(e.code)
      setState({ busy: false, result: null, error: approval ? 'A test ring needs a signed-in session or this device\'s approval code (Settings → Security).' : words(e) })
    }
  }
  return (
    <section className="pk-card hm-card" aria-label="Alarm settings">
      <div className="hm-card-head"><h2 className="hm-h">Alarm settings</h2></div>
      <div className="al-set-row">
        <span className="hm-light-text">
          <span className="hm-name">Backup ring</span>
          <span className="hm-meta al-wrap">
            {data.backup.configured
              ? 'If Home Assistant misses an alarm, Totem rings the voice satellite itself. Test it: the satellite rings for 15 seconds.'
              : 'Off: set the satellite\'s address and key in Settings → Connections › Home Assistant, and Totem rings it itself when Home Assistant misses an alarm.'}
          </span>
        </span>
        <button type="button" className="pk-btn pk-compact" disabled={!data.backup.configured || state.busy || Boolean(data.backup.ringing)} onClick={() => void test()}>
          {state.busy ? 'Ringing…' : 'Test backup ring'}
        </button>
      </div>
      {state.result && <p className="al-ok" role="status">{state.result}</p>}
      {state.error && <p className="hm-error" role="alert">{state.error}</p>}
      <div className="al-set-row">
        <span className="hm-light-text">
          <span className="hm-name">Clock</span>
          <span className="hm-meta al-wrap">Alarms ring on Home Assistant's clock{data.timeZone.ha ? ` (${data.timeZone.ha})` : ''}, every time shown here is in it.</span>
        </span>
      </div>
    </section>
  )
}
