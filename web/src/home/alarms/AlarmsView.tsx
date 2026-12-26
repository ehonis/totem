// /home/alarms: Totem's alarms. What rings now (Snooze, Dismiss) on top, then the next
// alarm, the others that are on, the ones that are off, and spent one-offs folded under
// Past with Set again (model.ts groupAlarms, rowWords); then a quick add (time, days,
// Add) and the alarm settings (the backup ring test). An alarm opens its editor at
// #edit-<id>; #new is the full editor for a new one; #<id> (the `home.alarm` push) shows
// that alarm, ringing. docs/home.md § Alarms.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
  alarmPayload, awayDaysOf, type AwayDays, blankAlarm, changedFields, daysWords, groupAlarms, inSentence, inWords, latestRing, MAX_ALARMS, nextWords, normalizeAlarm, ringAt, ringingWords, ringNow, rowWords, setAgain, setWords, skippableRing, specOf, spentOnce, timeWords, todayKey, type RingNow,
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
  const awayDays = useMemo(() => awayDaysOf(data), [data])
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

  // The last thing heard of each alarm, by the stream or by this device's own Snooze or Dismiss.
  const heard = useMemo(() => Object.fromEntries((data?.alarms ?? []).map((a) => [a.id, latestRing(rings?.[a.id], local[a.id]) as AlarmRing | null])), [data, rings, local])

  const ringing = useMemo(() => {
    if (!data) return [] as { alarm: AlarmView; ring: RingNow }[]
    const out: { alarm: AlarmView; ring: RingNow }[] = []
    for (const alarm of data.alarms) {
      const auto = snapshot?.automations.find((a) => a.id === `totem_alarm_${alarm.id}`)
      const ring = ringNow(alarm, { ring: heard[alarm.id], now: Date.now(), opened: focus === alarm.id, lastTriggered: auto?.lastTriggered ?? null })
      if (ring) out.push({ alarm, ring })
    }
    return out
    // `now` re-runs it each minute: a ring older than the hour stops showing.
  }, [data, heard, snapshot, focus, now]) // eslint-disable-line react-hooks/exhaustive-deps

  // The alarm a push names: its ringing card is on top already; otherwise its row is brought into view.
  // Once, after the list and the house are in, so it never fights a scroll; until its row
  // is there (AlarmList opens Past in the render that needs it) it has not landed.
  const landed = useRef<string | null>(null)
  useEffect(() => {
    if (!focus) { landed.current = null; return }
    if (!data || !snapshot || landed.current === focus) return
    const row = ringing.some((r) => r.alarm.id === focus) ? null : document.getElementById(`alarm-${focus}`)
    if (!row && !ringing.some((r) => r.alarm.id === focus)) return
    landed.current = focus
    row?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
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
        key={hash} start={start} isNew={!alarm} tz={tz} awayDays={awayDays} snapshot={snapshot} clock24={clock24} connected={connected}
        onDone={(saved) => { pending.current = null; if (saved) put(saved); onOpen(null) }}
        onDeleted={(id) => { drop(id); onOpen(null) }}
        onAuthError={onAuthError}
      />
    )
  }

  const quickAdd = data && (
    <QuickAdd
      tz={tz} awayDays={awayDays} now={now} empty={!data.alarms.length} full={data.alarms.length >= MAX_ALARMS} clock24={clock24}
      onSaved={(alarm) => put(alarm)}
      onMore={(draft) => { pending.current = draft; onOpen('new') }}
      onAuthError={onAuthError}
    />
  )
  // The next alarm is the first thing on the page; the head speaks only when there is none.
  const sub = !data ? ' ' : data.alarms.some((a) => ringAt(a, now, tz, { awayDays }) !== null) ? undefined : data.alarms.some((a) => a.enabled) ? 'Nothing rings this week' : 'No alarm set'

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
          <AlarmList data={data} now={now} tz={tz} awayDays={awayDays} clock24={clock24} focus={focus} rings={heard} ringing={ringing}
            onOpen={(id) => onOpen(`edit-${id}`)} onChanged={(saved) => { put(saved); void reload() }} fail={fail} />
          {data.alarms.length > 0 && quickAdd}
          <Settings data={data} fail={fail} />
        </>
      )}
    </Page>
  )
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
  return (
    <section className={`pk-card al-ringing${snoozed ? ' snoozed' : ''}`} role="alert" aria-label={`${title} ${snoozed ? 'snoozed' : 'ringing'}`}>
      <div className="al-ring-line">
        <span className="al-ring-icon" aria-hidden><Hi icon={snoozed ? BellIcon : BellAlertIcon} size={26} /></span>
        <div className="hm-alarm-text">
          <strong className="al-ring-title">{title}</strong>
          <span className="hm-meta al-wrap">{ringingWords(ring, tz, clock24)}</span>
        </div>
      </div>
      <div className="al-ring-actions">
        {/* The backup has no snooze: it rings the satellite until stopped, or 15 minutes. */}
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

function QuickAdd({ tz, awayDays, now, empty, full, clock24, onSaved, onMore, onAuthError }: {
  tz: string; awayDays: AwayDays; now: number; empty: boolean; full: boolean; clock24: boolean; onSaved: (a: AlarmView) => void; onMore: (draft: AlarmSpec) => void; onAuthError: () => void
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
      pushToast(result.synced ? setWords(nextWords(result.alarm, Date.now(), tz, { awayDays, clock24 })) : 'Alarm saved in Totem. Home Assistant gets it when it\'s back.', result.synced ? 'success' : 'info')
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
          quick draft={draft} onChange={(d) => { setDraft(d); setError(null) }} onSave={() => void save()} tz={tz} awayDays={awayDays} now={now}
          entities={[]} saving={saving} error={error} saveLabel="Add alarm" onMore={() => onMore(draft)} clock24={clock24}
        />
      )}
    </section>
  )
}

/** Where the focus goes after a change: a part of the alarm's row, wherever the row is now. `scroll` for the keyboard only. */
type Refocus = { id: string; part: string; scroll: boolean }

/** An alarm's row. `lead` is the next alarm, drawn larger with the day it rings as its title. */
function AlarmRow({ alarm, now, tz, awayDays, clock24, focused, onOpen, onChanged, onSettled, fail, ring = null, live = null, lead = false, past = false }: {
  alarm: AlarmView; now: number; tz: string; awayDays: AwayDays; clock24: boolean; focused: boolean
  onOpen: () => void; onChanged: (a: AlarmView) => void; fail: (what: string, e: unknown) => void
  /** A change made from this row is over, and the row held the focus. */
  onSettled: (focus: Refocus) => void
  ring?: AlarmRing | null; live?: RingNow | null; lead?: boolean; past?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const on = enabled ?? alarm.enabled
  const w = rowWords(alarm, now, tz, { lead, clock24, ring, live, awayDays })
  const time = timeWords(alarm.time, clock24)
  const today = todayKey(now, tz)
  const canSkip = on && !alarm.skipNext && skippableRing(alarm, now, tz, { awayDays }) !== null
  // Off with its day gone: a switch has no day to go back to, so it is set for its next time instead.
  const spent = !alarm.enabled && spentOnce(alarm, now, tz)
  const line = useRef<HTMLLIElement>(null)
  const act = async (fn: () => Promise<AlarmView>, what: string, part = '.al-row-tools button') => {
    // Read now: the button is disabled while busy, which drops its focus.
    const at = document.activeElement
    const held = at && line.current?.contains(at) ? { id: alarm.id, part, scroll: at.matches(':focus-visible') } : null
    setBusy(true)
    try { onChanged(await fn()) } catch (e) { fail(what, e) } finally { setBusy(false); if (held) onSettled(held) }
  }
  const toggle = (value: boolean) => {
    setEnabled(value)
    void act(async () => (await saveAlarm(alarm.id, { enabled: value })).alarm, value ? 'Couldn\'t turn it on' : 'Couldn\'t turn it off', '[role=switch]').finally(() => setEnabled(null))
  }
  const again = () => void act(async () => {
    const { alarm: saved, synced } = await saveAlarm(alarm.id, setAgain(alarm, Date.now(), tz))
    pushToast(synced ? setWords(nextWords(saved, Date.now(), tz, { awayDays, clock24 })) : 'Alarm saved in Totem. Home Assistant gets it when it\'s back.', synced ? 'success' : 'info')
    return saved
  }, 'Couldn\'t set it again', '.al-row-main') // not a button beside it, where a second Enter would skip the ring
  const name = alarm.label || daysWords(alarm, today)
  const [clock, half] = time.split(' ')
  return (
    <li ref={line} id={`alarm-${alarm.id}`} className={`al-row${lead ? ' lead' : ''}${on ? '' : ' off'}${past ? ' past' : ''}${focused ? ' focused' : ''}`}>
      <button type="button" className="al-row-main" onClick={onOpen} aria-label={`${time}, ${w.title}${w.detail ? `. ${w.detail}` : ''}${on || past ? '' : '. Off'}. Edit`}>
        <span className="al-row-time">{clock}{half && <small> {half}</small>}</span>
        <span className="hm-light-text">
          <span className="hm-name">{w.title}</span>
          {w.detail && <span className={`hm-meta${w.missed ? ' al-missed' : ''}`}>{w.detail}</span>}
        </span>
        <Hi icon={ChevronRightIcon} size={16} className="hm-chev" />
      </button>
      <span className="al-row-tools">
        {alarm.skipNext && on && alarm.skipNext >= today ? (
          <button type="button" className="pk-btn pk-compact" disabled={busy} aria-label={`Undo skip: ${time}, ${name}`} onClick={() => void act(async () => (await skipNextAlarm(alarm.id, false)).alarm, 'Couldn\'t undo the skip')}>Undo skip</button>
        ) : canSkip ? (
          <button type="button" className="pk-btn pk-compact pk-ghost" disabled={busy} title="Skip only the next ring" aria-label={`Skip next: ${time}, ${name}`}
            onClick={() => void act(async () => (await skipNextAlarm(alarm.id, true)).alarm, 'Couldn\'t skip it')}><Hi icon={ForwardIcon} size={14} /> Skip next</button>
        ) : null}
        {!spent ? <Switch label={`${name} ${on ? 'on' : 'off'}`} checked={on} disabled={busy} onChange={toggle} />
          : !live && <button type="button" className="pk-btn pk-compact" disabled={busy} aria-label={`Set ${time}, ${w.title} again`} onClick={again}>Set again</button>}
      </span>
    </li>
  )
}

/** Every alarm in its place: the next one, the others that are on, the ones that are off, and Past folded away. */
function AlarmList({ data, now, tz, awayDays, clock24, focus, rings, ringing, onOpen, onChanged, fail }: {
  data: AlarmsPayload; now: number; tz: string; awayDays: AwayDays; clock24: boolean; focus: string | null
  rings: Record<string, AlarmRing | null>; ringing: { alarm: AlarmView; ring: RingNow }[]
  onOpen: (id: string) => void; onChanged: (a: AlarmView) => void; fail: (what: string, e: unknown) => void
}) {
  const { next, on, off, past } = groupAlarms(data.alarms, now, tz, rings, { awayDays })
  // A link to an alarm under Past opens it, in the render that first shows it there and not
  // an effect later, so the page finds the row to scroll to. Once per link: it can be folded again.
  const buried = past.some((a) => a.id === focus) ? focus : null
  const [open, setOpen] = useState(buried !== null)
  const [openedFor, setOpenedFor] = useState(buried)
  if (buried !== openedFor) {
    setOpenedFor(buried)
    if (buried) setOpen(true)
  }
  // Set again or a switch can move a row to another group, which draws it anew without the
  // focus: it goes back to the row, or to Past when the row is folded away there.
  const [refocus, setRefocus] = useState<Refocus | null>(null)
  useLayoutEffect(() => {
    if (!refocus) return
    setRefocus(null)
    const at = document.activeElement
    if (at && at !== document.body && !(at as HTMLButtonElement).disabled) return // moved on meanwhile
    const line = document.getElementById(`alarm-${refocus.id}`)
    const to = line ? line.querySelector(refocus.part) ?? line.querySelector('.al-row-main') : document.querySelector('.al-fold-h button')
    ;(to as HTMLElement | null)?.focus({ preventScroll: !refocus.scroll })
  }, [refocus])
  const row = (alarm: AlarmView, extra: { lead?: boolean; past?: boolean } = {}) => (
    <AlarmRow key={alarm.id} alarm={alarm} now={now} tz={tz} awayDays={awayDays} clock24={clock24} focused={focus === alarm.id}
      ring={rings[alarm.id]} live={ringing.find((r) => r.alarm.id === alarm.id)?.ring}
      onOpen={() => onOpen(alarm.id)} onChanged={onChanged} onSettled={setRefocus} fail={fail} {...extra} />
  )
  const until = next && ringAt(next, now, tz, { awayDays })
  return (
    <>
      {next && (
        <section className="pk-card hm-card" aria-label="Next alarm">
          <div className="hm-card-head"><h2 className="hm-h">Next alarm</h2><span className="hm-count">{until ? inWords(until, now) : ''}</span></div>
          <ul className="al-list">{row(next, { lead: true })}</ul>
        </section>
      )}
      {on.length + off.length + past.length > 0 && (
        <section className="pk-card hm-card al-groups" aria-label="Your alarms">
          {on.length > 0 && <div><h2 className="hm-h" id="al-on">On</h2><ul className="al-list" aria-labelledby="al-on">{on.map((a) => row(a))}</ul></div>}
          {off.length > 0 && <div><h2 className="hm-h" id="al-off">Off</h2><ul className="al-list" aria-labelledby="al-off">{off.map((a) => row(a))}</ul></div>}
          {past.length > 0 && (
            <div>
              <h2 className="al-fold-h">
                <button type="button" className="hm-fold" aria-expanded={open} aria-controls={open ? 'al-past' : undefined} onClick={() => setOpen(!open)}>
                  <span>Past ({past.length})</span>
                  <Hi icon={ChevronRightIcon} size={16} className="hm-fold-chev" />
                </button>
              </h2>
              {open && <ul className="al-list" id="al-past" aria-label="Past">{past.map((a) => row(a, { past: true }))}</ul>}
            </div>
          )}
        </section>
      )}
    </>
  )
}

function Editor({ start, isNew, tz, awayDays, snapshot, clock24, connected, onDone, onDeleted, onAuthError }: {
  start: AlarmSpec; isNew: boolean; tz: string; awayDays: AwayDays; snapshot: HomeSnapshot | null; clock24: boolean; connected: boolean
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
  const w = nextWords({ ...draft, nextAt: null }, now, tz, { clock24, awayDays })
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
