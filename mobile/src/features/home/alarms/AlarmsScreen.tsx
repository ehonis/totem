// Alarms on the phone (web/src/home/alarms/AlarmsView.tsx): what rings now, with big
// Snooze and Dismiss, on top; the next alarm, the others that are on, the ones that are
// off, and spent one-offs folded under Past with Set again (model.ts groupAlarms,
// rowWords), each with skip-next and a switch (a long press holds the rest); a quick add
// (the wheel, the days, Add: three touches); the alarm settings with the backup ring test. Opened
// from Home's next-alarm card, an alarm automation, or the `home.alarm` push
// (`focus`: that alarm, ringing). docs/home.md § Alarms.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { BellAlertIcon, ForwardIcon } from 'react-native-heroicons/outline'
import { alpha, colors } from '../../../theme'
import { Hi } from '../../../lib/icons'
import { ApiError, AuthError } from '../../../lib/api'
import { clearSecretStored } from '../../../lib/connection'
import {
  alarmPayload, awayDaysOf, type AwayDays, blankAlarm, changedFields, daysWords, groupAlarms, inWords, latestRing, MAX_ALARMS, nextWords, ringAt, ringingWords, ringNow, ringsWords, rowWords, setAgain, setWords, skippableRing, spentOnce, timeWords, todayKey, type RingNow,
} from '../../../lib/home/alarms/model'
import type { AlarmSpec, AlarmsPayload, AlarmView } from '../../../lib/home/alarms/types'
import type { AlarmRing } from '../../../lib/home/types'
import { pushError } from '../../../lib/toast'
import { T } from '../../../ui/Text'
import { Btn, Press, Spinner, Toggle } from '../../../ui/kit'
import { showMenu, confirm } from '../../../ui/menu'
import { success } from '../../../ui/haptics'
import { announce } from '../../feed/announce'
import { FAB_CLEARANCE } from '../../../shell/Screen'
import { homeStore, useHomeLive } from '../store'
import { BellIcon, CardHead, Fold, HmCard, Notice, PlusIcon, SignalSlashIcon, st as kit } from '../parts'
import { deleteAlarm, dismissAlarm, saveAlarm, skipNextAlarm, snoozeAlarm, testBackupRing } from './api'
import AlarmForm, { useProblem } from './AlarmForm'
import { announceAlarm, useAlarms, useMinute, uses24h, zoneOf } from './useAlarms'

const words = (e: unknown) => (e instanceof Error ? e.message : String(e || 'failed'))

// A sheet's draft, handed over by openAlarm (a route can't carry an object).
let pendingDraft: AlarmSpec | null = null
export const takePendingDraft = () => { const d = pendingDraft; pendingDraft = null; return d }

/** Open an alarm's editor sheet, or a new one (with the quick add's draft). */
export function openAlarm(id: string | 'new', draft?: AlarmSpec) {
  pendingDraft = draft ?? null
  router.push({ pathname: '/home/alarm', params: { id } })
}

/** Open the alarms page; `focus` scrolls to that alarm and shows it ringing (the push). */
export function openAlarms(focus?: string) {
  router.push({ pathname: '/home/alarms', params: focus ? { focus } : {} })
}

const fail = (what: string, e: unknown) => {
  if (e instanceof AuthError) { void clearSecretStored(); return }
  pushError(`${what}: ${words(e)}`)
}


export default function AlarmsScreen() {
  const { focus } = useLocalSearchParams<{ focus?: string }>()
  const home = useHomeLive()
  const snapshot = home.home.snapshot
  const { data, error, reload, put } = useAlarms(home.home.alarmsChanged ?? 0)
  // Events missed while the stream was down (a ring, an edit elsewhere): read the list again when it is back.
  const wasDown = useRef(home.streamDown)
  useEffect(() => { if (wasDown.current && !home.streamDown) void reload(); wasDown.current = home.streamDown }, [home.streamDown, reload])
  const now = useMinute()
  const clock24 = useMemo(uses24h, [])
  const tz = zoneOf(data)
  const awayDays = useMemo(() => awayDaysOf(data), [data])
  const [local, setLocal] = useState<Record<string, AlarmRing>>({})
  const [pulling, setPulling] = useState(false)
  const scroller = useRef<ScrollView>(null)
  const page = useRef<View>(null)
  /** The rows on the page now; one folded away or gone is not in it. */
  const rows = useRef(new Map<string, View>())
  const landed = useRef<string | null>(null)
  // An alarm just set again leaves Past for the top of the page: it is shown there, with when it rings.
  const [shown, setShown] = useState<string | null>(null)

  // The last thing heard of each alarm, by the stream or by this phone's own Snooze or Dismiss.
  const heard = useMemo(() => Object.fromEntries((data?.alarms ?? []).map((x) => [x.id, latestRing(home.home.rings?.[x.id], local[x.id]) as AlarmRing | null])), [data, home.home.rings, local])

  const ringing = useMemo(() => {
    if (!data) return [] as { alarm: AlarmView; ring: RingNow }[]
    return data.alarms.flatMap((alarm) => {
      const auto = snapshot?.automations.find((a) => a.id === `totem_alarm_${alarm.id}`)
      const ring = ringNow(alarm, { ring: heard[alarm.id], now: Date.now(), opened: focus === alarm.id, lastTriggered: auto?.lastTriggered ?? null })
      return ring ? [{ alarm, ring }] : []
    })
  }, [data, heard, snapshot, focus, now]) // eslint-disable-line react-hooks/exhaustive-deps

  // The alarm a push names: once the list and the house are in, its ringing card is on
  // top already; otherwise its row is brought into view. Once per link, so it never fights a
  // scroll. The row is measured as it lands, never from where an earlier layout had it.
  const scrollToRow = (id: string) => {
    const row = rows.current.get(id)
    if (!row || !page.current) return false
    row.measureLayout(page.current as any, (_x, y) => scroller.current?.scrollTo({ y: Math.max(0, y - 64), animated: true }), () => {})
    return true
  }
  useEffect(() => {
    if (!focus) { landed.current = null; return }
    if (landed.current === focus || !data || !snapshot) return
    if (ringing.some((r) => r.alarm.id === focus) || scrollToRow(focus)) landed.current = focus
  })
  useEffect(() => { if (shown && scrollToRow(shown)) setShown(null) })

  const configured = home.status?.configured !== false
  // The next alarm is the first thing on the page; this line speaks only when there is none.
  const title = !data || data.alarms.some((x) => ringAt(x, now, tz, { awayDays }) !== null) ? '' : data.alarms.some((x) => x.enabled) ? 'Nothing rings this week' : 'No alarm set'

  return (
    <>
      <Stack.Screen options={{ title: 'Alarms', headerRight: () => (data && data.alarms.length ? <Btn title="New" icon={PlusIcon} compact kind="ghost" onPress={() => openAlarm('new')} style={{ minHeight: 44 }} /> : null) }} />
      <ScrollView
        ref={scroller}
        contentContainerStyle={a.scroll}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={async () => { setPulling(true); await Promise.all([reload(), homeStore.retry()]); setPulling(false) }} tintColor={colors.muted} />}
      >
        <View ref={page} collapsable={false} style={a.page}>
        {!configured ? (
          <Notice title="Home Assistant isn't set up" body="Alarms ring from Home Assistant. Set it up on the dashboard: Settings → Connections › Home Assistant." />
        ) : (
          <>
            {title ? <T size={15} muted accessibilityRole="header" style={{ paddingHorizontal: 4 }}>{title}</T> : null}
            {!home.connected && home.status ? (
              <Notice tone="warn" icon={SignalSlashIcon} title="Home Assistant isn't answering"
                body="Changes are kept in Totem and written to it when it's back. Alarms already in Home Assistant still ring." />
            ) : null}
            {ringing.map(({ alarm, ring }) => (
              <Ringing key={alarm.id} alarm={alarm} ring={ring} tz={tz} clock24={clock24}
                onSnooze={async () => {
                  try {
                    await snoozeAlarm(alarm.id)
                    success()
                    setLocal((l) => ({ ...l, [alarm.id]: { id: alarm.id, state: 'snoozed', at: new Date().toISOString(), snoozes: ring.snoozes + 1 } }))
                    void reload()
                  } catch (e) { fail('Couldn\'t snooze', e) }
                }}
                onDismiss={async () => {
                  try {
                    await dismissAlarm(alarm.id)
                    success()
                    setLocal((l) => ({ ...l, [alarm.id]: { id: alarm.id, state: 'dismissed', at: new Date().toISOString(), snoozes: ring.snoozes } }))
                    void reload()
                  } catch (e) { fail('Couldn\'t dismiss', e) }
                }}
              />
            ))}
            {!data ? (
              error
                ? <Notice tone="warn" title="Couldn't load the alarms" body="Pull down or try again." detail={error} action={<Btn title="Try again" onPress={() => void reload()} style={{ minHeight: 44 }} />} />
                : <Spinner label="Loading alarms…" />
            ) : (
              <>
                <SyncNotes data={data} />
                {!data.alarms.length && <QuickAdd tz={tz} awayDays={awayDays} now={now} empty full={false} clock24={clock24} onSaved={put} />}
                <AlarmList data={data} now={now} tz={tz} awayDays={awayDays} clock24={clock24} focus={focus} rings={heard} ringing={ringing}
                  onChanged={(saved) => { put(saved); void reload() }}
                  onSetAgain={setShown}
                  onRow={(id, row) => { if (row) rows.current.set(id, row); else rows.current.delete(id) }} />
                {data.alarms.length > 0 && <QuickAdd tz={tz} awayDays={awayDays} now={now} empty={false} full={data.alarms.length >= MAX_ALARMS} clock24={clock24} onSaved={put} />}
                <Settings data={data} />
              </>
            )}
          </>
        )}
        </View>
      </ScrollView>
    </>
  )
}

function Ringing({ alarm, ring, tz, clock24, onSnooze, onDismiss }: {
  alarm: AlarmView; ring: RingNow; tz: string; clock24: boolean; onSnooze: () => Promise<void>; onDismiss: () => Promise<void>
}) {
  const [busy, setBusy] = useState<'snooze' | 'dismiss' | null>(null)
  const run = (which: 'snooze' | 'dismiss', fn: () => Promise<void>) => async () => { setBusy(which); try { await fn() } finally { setBusy(null) } }
  const left = alarm.snooze.max - ring.snoozes
  const snoozed = ring.state === 'snoozed'
  const name = alarm.label || `${timeWords(alarm.time, clock24)} alarm`
  return (
    <View style={[kit.card, a.ringing, snoozed && a.snoozed]} accessibilityRole="alert" accessibilityLabel={`${name} ${snoozed ? 'snoozed' : 'ringing'}`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View style={a.ringIcon}><Hi icon={snoozed ? BellIcon : BellAlertIcon} size={26} color={colors.accent} /></View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <T size={22} weight={700} numberOfLines={2}>{name}</T>
          <T size={13} muted lineHeight={18}>{ringingWords(ring, tz, clock24)}</T>
        </View>
      </View>
      <View style={a.ringActions}>
        {/* The backup has no snooze: it rings the satellite until stopped, or 15 minutes. */}
        {!snoozed && !ring.backup && (
          <Btn title={busy === 'snooze' ? 'Snoozing…' : left > 0 ? `Snooze ${alarm.snooze.minutes} min` : 'No snoozes left'} disabled={busy !== null || left <= 0}
            onPress={run('snooze', onSnooze)} style={a.big} />
        )}
        <Btn title={busy === 'dismiss' ? (ring.backup ? 'Stopping…' : 'Dismissing…') : ring.backup ? 'Stop' : 'Dismiss'} kind="primary" disabled={busy !== null} onPress={run('dismiss', onDismiss)} style={a.big} />
      </View>
    </View>
  )
}

function SyncNotes({ data }: { data: AlarmsPayload }) {
  const notes: { title: string; body: string }[] = []
  if (data.sync?.ok === false) notes.push({ title: 'Home Assistant hasn\'t taken the latest change', body: `${data.sync.error || 'It refused the write'}. Totem keeps it and tries again while Home Assistant is connected.` })
  if (data.sync?.conflicts?.length) notes.push({ title: 'Some alarms aren\'t in Home Assistant', body: `It already has automations Totem didn't make with these ids, which Totem won't overwrite: ${data.sync.conflicts.join(', ')}.` })
  if (data.away?.reason) notes.push({ title: 'Away days can\'t reach Home Assistant', body: data.away.reason })
  if (data.timeZone.note) notes.push({ title: 'Two time zones', body: data.timeZone.note })
  return <>{notes.map((n) => <Notice key={n.title} tone="warn" title={n.title} body={n.body} />)}</>
}

function QuickAdd({ tz, awayDays, now, empty, full, clock24, onSaved }: { tz: string; awayDays: AwayDays; now: number; empty: boolean; full: boolean; clock24: boolean; onSaved: (alarm: AlarmView) => void }) {
  const [draft, setDraft] = useState<AlarmSpec>(() => blankAlarm())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problem = useProblem(draft, now, tz)
  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const result = await saveAlarm(null, alarmPayload(draft, { isNew: true }))
      success()
      onSaved(result.alarm)
      if (!result.synced) pushError('Saved in Totem. Home Assistant gets it when it\'s back.')
      setDraft(blankAlarm(draft.time))
    } catch (e) {
      if (e instanceof AuthError) void clearSecretStored()
      else setError(words(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <HmCard label="Add an alarm">
      <CardHead title={empty ? 'Set an alarm' : 'Add an alarm'} />
      {empty ? <T size={14} muted lineHeight={20}>Alarms ring from Home Assistant on their own, even when Totem is off.</T> : null}
      {full ? <T size={14} muted lineHeight={20}>Totem keeps at most {MAX_ALARMS} alarms. Delete one to add another.</T> : <>
      <AlarmForm quick draft={draft} onChange={(d) => { setDraft(d); setError(null) }} tz={tz} now={now} entities={[]} error={error} />
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <Btn title={saving ? 'Adding…' : 'Add alarm'} kind="primary" disabled={saving || Boolean(problem)} onPress={() => void save()} style={{ flex: 1, minHeight: 48 }} />
        <Btn title="More options" kind="ghost" onPress={() => openAlarm('new', draft)} style={{ minHeight: 48 }} />
      </View>
      </>}
      {!problem && !full ? <T size={12.5} muted>{ringsWords(nextWords({ ...draft, nextAt: null }, now, tz, { clock24, awayDays }))}</T> : null}
    </HmCard>
  )
}

/** An alarm's row. `lead` is the next alarm, drawn larger with the day it rings as its title. */
function AlarmRow({ alarm, first, now, tz, awayDays, clock24, focused, onChanged, onSetAgain, ring, live = null, lead = false, past = false }: {
  alarm: AlarmView; first: boolean; now: number; tz: string; awayDays: AwayDays; clock24: boolean; focused: boolean; onChanged: (a: AlarmView) => void
  onSetAgain: (id: string) => void
  ring: AlarmRing | null; live?: RingNow | null; lead?: boolean; past?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const on = enabled ?? alarm.enabled
  const w = rowWords(alarm, now, tz, { lead, clock24, ring, live, awayDays })
  const time = timeWords(alarm.time, clock24)
  const today = todayKey(now, tz)
  const skipped = Boolean(alarm.skipNext && on && alarm.skipNext >= today)
  const canSkip = on && !alarm.skipNext && skippableRing(alarm, now, tz, { awayDays }) !== null
  // Off with its day gone: a switch has no day to go back to, so it is set for its next time instead.
  const spent = !alarm.enabled && spentOnce(alarm, now, tz)
  const act = async (fn: () => Promise<AlarmView>, what: string, then?: () => void) => {
    setBusy(true)
    try { onChanged(await fn()); then?.(); success() } catch (e) { fail(what, e) } finally { setBusy(false) }
  }
  const skip = (value: boolean) => act(async () => (await skipNextAlarm(alarm.id, value)).alarm, value ? 'Couldn\'t skip it' : 'Couldn\'t undo the skip')
  const toggle = (value: boolean) => {
    setEnabled(value)
    void act(async () => (await saveAlarm(alarm.id, { enabled: value })).alarm, value ? 'Couldn\'t turn it on' : 'Couldn\'t turn it off').finally(() => setEnabled(null))
  }
  const again = () => act(async () => {
    const result = await saveAlarm(alarm.id, setAgain(alarm, Date.now(), tz))
    if (!result.synced) pushError('Saved in Totem. Home Assistant gets it when it\'s back.')
    else announce(setWords(nextWords(result.alarm, Date.now(), tz, { awayDays, clock24 })))
    return result.alarm
  }, 'Couldn\'t set it again', () => onSetAgain(alarm.id))
  // What Set again would do, said before it is pressed: "Rings tomorrow at 2:00 PM, in 20 h".
  const againWords = () => ringsWords(nextWords({ ...alarm, ...setAgain(alarm, now, tz), skipNext: null, nextAt: null }, now, tz, { awayDays, clock24 }))
  const name = alarm.label || daysWords(alarm, today)
  // The countdown keeps to one line ("in 20 h 8 min" never breaks after "20").
  const line = w.detail.replace(/\bin (\d+) (\w+)(?: (\d+) (\w+))?/, (m) => m.replace(/ /g, '\u00a0'))
  const menu = () => showMenu([
    { label: 'Edit', onPress: () => openAlarm(alarm.id) },
    ...(skipped ? [{ label: 'Undo skip', onPress: () => void skip(false) }] : canSkip ? [{ label: 'Skip next ring', onPress: () => void skip(true) }] : []),
    ...(spent && !live ? [{ label: 'Set again', onPress: () => void again() }] : []),
    {
      label: 'Delete', destructive: true, onPress: async () => {
        if (!(await confirm('Delete this alarm?', { message: 'It is removed from Home Assistant too.' }))) return
        try { await deleteAlarm(alarm.id); success(); announceAlarm({ removed: alarm.id }) } catch (e) { fail('Couldn\'t delete it', e) }
      },
    },
  ], { title: `${time} · ${w.title}` })
  const [clock, half] = time.split(' ')
  return (
    <View style={[a.row, !first && kit.rule, focused && a.focused]}>
      <Press style={a.rowMain} onPress={() => openAlarm(alarm.id)} onLongPress={menu} accessibilityRole="button"
        accessibilityLabel={`${time}, ${w.title}${w.detail ? `. ${w.detail}` : ''}${on || past ? '' : '. Off'}`} accessibilityHint="Opens the alarm. Long press for more.">
        <T size={lead ? 44 : past ? 20 : 28} weight={on ? 700 : 600} color={on ? colors.text : colors.muted} style={{ fontVariant: ['tabular-nums'] }}>
          {clock}{half ? <T size={lead ? 22 : past ? 13 : 16} weight={600} muted> {half}</T> : null}
        </T>
        <T size={lead ? 17 : 15} weight={600} color={on ? colors.text : colors.muted} numberOfLines={1}>{w.title}</T>
        {line ? <T size={13} muted={!w.missed} color={w.missed ? colors.amber : undefined} lineHeight={18}>{line}</T> : null}
      </Press>
      <View style={a.rowTools}>
        {!spent ? <Toggle label={`${name} ${on ? 'on' : 'off'}`} value={on} disabled={busy} onChange={toggle} />
          : !live ? <Btn title="Set again" label={`Set ${time}, ${w.title} again`} hint={againWords()} compact disabled={busy} onPress={() => void again()} style={{ minHeight: 44 }} /> : null}
        {skipped ? (
          <Btn title="Undo skip" label={`Undo skip: ${time}, ${name}`} compact disabled={busy} onPress={() => void skip(false)} style={{ minHeight: 44 }} />
        ) : canSkip ? (
          <Btn title="Skip next" label={`Skip next: ${time}, ${name}`} icon={ForwardIcon} compact kind="ghost" disabled={busy} onPress={() => void skip(true)} style={{ minHeight: 44 }} />
        ) : null}
      </View>
    </View>
  )
}

/** Every alarm in its place: the next one, the others that are on, the ones that are off, and Past folded away. */
function AlarmList({ data, now, tz, awayDays, clock24, focus, rings, ringing, onChanged, onSetAgain, onRow }: {
  data: AlarmsPayload; now: number; tz: string; awayDays: AwayDays; clock24: boolean; focus: string | undefined
  rings: Record<string, AlarmRing | null>; ringing: { alarm: AlarmView; ring: RingNow }[]
  onChanged: (a: AlarmView) => void
  onSetAgain: (id: string) => void
  /** Each row as it is drawn (null once gone): what a push needs to land on its alarm. */
  onRow: (id: string, row: View | null) => void
}) {
  const { next, on, off, past } = groupAlarms(data.alarms, now, tz, rings, { awayDays })
  // A link to an alarm under Past opens it, in the render that first shows it there and not
  // an effect later, so the page finds the row to scroll to. Once per link: it can be folded again.
  const buried = past.some((x) => x.id === focus) ? focus : null
  const [open, setOpen] = useState(buried !== null)
  const [openedFor, setOpenedFor] = useState(buried)
  if (buried !== openedFor) {
    setOpenedFor(buried)
    if (buried) setOpen(true)
  }
  const row = (alarm: AlarmView, i: number, extra: { lead?: boolean; past?: boolean } = {}) => (
    <View key={alarm.id} ref={(v) => onRow(alarm.id, v)} collapsable={false}>
      <AlarmRow alarm={alarm} first={i === 0} now={now} tz={tz} awayDays={awayDays} clock24={clock24} focused={focus === alarm.id} onChanged={onChanged} onSetAgain={onSetAgain}
        ring={rings[alarm.id]} live={ringing.find((r) => r.alarm.id === alarm.id)?.ring} {...extra} />
    </View>
  )
  const card = (key: string, label: string, children: React.ReactNode) => (
    <HmCard key={key} label={label} style={a.group}>{children}</HmCard>
  )
  const until = next && ringAt(next, now, tz, { awayDays })
  return (
    <>
      {next ? card('next', 'Next alarm', <>
        <CardHead title="Next alarm" count={until ? inWords(until, now) : null} />
        {row(next, 0, { lead: true })}
      </>) : null}
      {on.length ? card('on', 'Alarms that are on', <><CardHead title="On" />{on.map((x, i) => row(x, i))}</>) : null}
      {off.length ? card('off', 'Alarms that are off', <><CardHead title="Off" />{off.map((x, i) => row(x, i))}</>) : null}
      {past.length ? card('past', 'Past alarms', <>
        <Fold title={`Past (${past.length})`} open={open} onPress={() => setOpen(!open)} />
        {open ? past.map((x, i) => row(x, i + 1, { past: true })) : null}
      </>) : null}
    </>
  )
}

function Settings({ data }: { data: AlarmsPayload }) {
  const [state, setState] = useState<{ busy: boolean; result: string | null; error: string | null }>({ busy: false, result: null, error: null })
  const test = async () => {
    setState({ busy: true, result: null, error: null })
    try {
      const r = await testBackupRing()
      success()
      setState({ busy: false, result: `The satellite is ringing for ${r.seconds ?? 15} s.`, error: null })
    } catch (e) {
      if (e instanceof AuthError) { void clearSecretStored(); return }
      const approval = e instanceof ApiError && /^APPROVAL_/.test(e.code)
      setState({ busy: false, result: null, error: approval ? 'A test ring from the phone needs this phone\'s approval code (Settings → Security).' : words(e) })
    }
  }
  return (
    <HmCard label="Alarm settings">
      <CardHead title="Alarm settings" />
      <View style={{ gap: 4 }}>
        <T size={15} weight={600}>Backup ring</T>
        <T size={13} muted lineHeight={18}>
          {data.backup.configured
            ? 'If Home Assistant misses an alarm, Totem rings the voice satellite itself. Test it: the satellite rings for 15 seconds.'
            : 'Off: set the satellite\'s address and key on the dashboard (Settings → Connections › Home Assistant), and Totem rings it itself when Home Assistant misses an alarm.'}
        </T>
      </View>
      <Btn title={state.busy ? 'Ringing…' : 'Test backup ring'} disabled={!data.backup.configured || state.busy || Boolean(data.backup.ringing)} onPress={() => void test()} style={{ minHeight: 44, alignSelf: 'flex-start' }} />
      {state.result ? <T size={13} color={colors.green} accessibilityLiveRegion="polite">{state.result}</T> : null}
      {state.error ? <T size={13} color={colors.red} accessibilityRole="alert" lineHeight={18}>{state.error}</T> : null}
      <View style={[{ gap: 4, paddingTop: 12 }, kit.rule]}>
        <T size={15} weight={600}>Clock</T>
        <T size={13} muted lineHeight={18}>Alarms ring on Home Assistant's clock{data.timeZone.ha ? ` (${data.timeZone.ha})` : ''}; every time here is in it.</T>
      </View>
    </HmCard>
  )
}

/** The editor sheet's save: create or edit, then tell the list. */
export async function saveFromSheet(draft: AlarmSpec, isNew: boolean, initial: AlarmSpec | null = null): Promise<AlarmView | null> {
  // An edit sends only what changed, so a skip set meanwhile (by voice, another device) stays.
  const changes = !isNew && initial ? changedFields(initial, draft) : null
  if (changes && !Object.keys(changes).length) return null
  const result = await saveAlarm(isNew ? null : draft.id, changes ?? alarmPayload(draft, { isNew }))
  announceAlarm(result.alarm)
  if (!result.synced) pushError('Saved in Totem. Home Assistant gets it when it\'s back.')
  return result.alarm
}

const a = StyleSheet.create({
  scroll: { padding: 16, paddingBottom: FAB_CLEARANCE },
  page: { gap: 12 },
  ringing: { gap: 14, borderColor: alpha(colors.accent, 0.55), backgroundColor: alpha(colors.accent, 0.1) },
  snoozed: { borderColor: colors.line, backgroundColor: colors.bg2 },
  ringIcon: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.accent, 0.2) },
  ringActions: { flexDirection: 'row', gap: 10 },
  big: { flex: 1, minHeight: 56, borderRadius: 14 },
  group: { gap: 0, paddingVertical: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  focused: { backgroundColor: alpha(colors.accent, 0.08), marginHorizontal: -16, paddingHorizontal: 16 },
  rowMain: { flex: 1, minWidth: 0, gap: 1 },
  rowTools: { alignItems: 'flex-end', gap: 8 },
})
