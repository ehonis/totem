// Alarms on the phone (web/src/home/alarms/AlarmsView.tsx): what rings now, with big
// Snooze and Dismiss, on top; a quick add (the wheel, the days, Add: three touches);
// the list with each next ring in words, an on/off switch and skip-next with its undo
// (a long press holds the rest); the alarm settings with the backup ring test. Opened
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
  alarmPayload, blankAlarm, changedFields, clockIn, inSentence, latestRing, MAX_ALARMS, nextWords, repeatWords, ringNow, ringWords, skippableRing, timeWords, todayKey, type RingNow,
} from '../../../lib/home/alarms/model'
import type { AlarmSpec, AlarmsPayload, AlarmView } from '../../../lib/home/alarms/types'
import type { AlarmRing } from '../../../lib/home/types'
import { pushError } from '../../../lib/toast'
import { T } from '../../../ui/Text'
import { Btn, Press, Spinner, Toggle } from '../../../ui/kit'
import { showMenu, confirm } from '../../../ui/menu'
import { success } from '../../../ui/haptics'
import { FAB_CLEARANCE } from '../../../shell/Screen'
import { homeStore, useHomeLive } from '../store'
import { BellIcon, CardHead, HmCard, Notice, PlusIcon, SignalSlashIcon, st as kit } from '../parts'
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
  const [local, setLocal] = useState<Record<string, AlarmRing>>({})
  const [pulling, setPulling] = useState(false)
  const scroller = useRef<ScrollView>(null)
  const rowY = useRef<Record<string, number>>({})
  const landed = useRef(false)

  const ringing = useMemo(() => {
    if (!data) return [] as { alarm: AlarmView; ring: RingNow }[]
    return data.alarms.flatMap((alarm) => {
      const auto = snapshot?.automations.find((a) => a.id === `totem_alarm_${alarm.id}`)
      const ring = ringNow(alarm, { ring: latestRing(home.home.rings?.[alarm.id], local[alarm.id]), now: Date.now(), opened: focus === alarm.id, lastTriggered: auto?.lastTriggered ?? null })
      return ring ? [{ alarm, ring }] : []
    })
  }, [data, home.home.rings, local, snapshot, focus, now]) // eslint-disable-line react-hooks/exhaustive-deps

  // The alarm a push names: once the list and the house are in, its ringing card is on
  // top already; otherwise its row is brought into view. Once, so it never fights a scroll.
  const landOnFocus = () => {
    if (!focus || landed.current || !data || !snapshot) return
    if (ringing.some((r) => r.alarm.id === focus)) { landed.current = true; return }
    const y = rowY.current[focus]
    if (y === undefined) return
    landed.current = true
    scroller.current?.scrollTo({ y: Math.max(0, y - 80), animated: true })
  }
  useEffect(landOnFocus)

  const configured = home.status?.configured !== false
  const next = data?.nextAlarm
  const title = !data ? '' : next ? `Next: ${ringWords(Date.parse(next.at), now, tz, clock24)}` : data.alarms.some((a) => a.enabled) ? 'Nothing rings this week' : 'No alarm set'

  return (
    <>
      <Stack.Screen options={{ title: 'Alarms', headerRight: () => (data && data.alarms.length ? <Btn title="New" icon={PlusIcon} compact kind="ghost" onPress={() => openAlarm('new')} style={{ minHeight: 44 }} /> : null) }} />
      <ScrollView
        ref={scroller}
        contentContainerStyle={a.page}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={async () => { setPulling(true); await Promise.all([reload(), homeStore.retry()]); setPulling(false) }} tintColor={colors.muted} />}
      >
        {!configured ? (
          <Notice title="Home Assistant isn't set up" body="Alarms ring from Home Assistant. Set it up on the dashboard: Settings → Connections › Home Assistant." />
        ) : (
          <>
            <T size={15} muted accessibilityRole="header" style={{ paddingHorizontal: 4 }}>{title || ' '}</T>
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
                {!data.alarms.length && <QuickAdd tz={tz} now={now} empty full={false} clock24={clock24} onSaved={put} />}
                {data.alarms.length > 0 && (
                  <HmCard label="Your alarms" style={{ gap: 0, paddingVertical: 4 }}>
                    {sortAlarms(data.alarms).map((alarm, i) => (
                      <View key={alarm.id} onLayout={(e) => { rowY.current[alarm.id] = e.nativeEvent.layout.y; landOnFocus() }}>
                        <AlarmRow alarm={alarm} first={i === 0} now={now} tz={tz} clock24={clock24} focused={focus === alarm.id} onChanged={(saved) => { put(saved); void reload() }} />
                      </View>
                    ))}
                  </HmCard>
                )}
                {data.alarms.length > 0 && <QuickAdd tz={tz} now={now} empty={false} full={data.alarms.length >= MAX_ALARMS} clock24={clock24} onSaved={put} />}
                <Settings data={data} />
              </>
            )}
          </>
        )}
      </ScrollView>
    </>
  )
}

/** Soonest first, then the ones that are off, by time. */
function sortAlarms(list: AlarmView[]): AlarmView[] {
  const key = (x: AlarmView) => (x.nextAt ? Date.parse(x.nextAt) : Number.MAX_SAFE_INTEGER)
  return list.slice().sort((x, y) => Number(y.enabled) - Number(x.enabled) || key(x) - key(y) || x.time.localeCompare(y.time))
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
          <T size={12} weight={600} muted style={{ letterSpacing: 0.5 }}>{snoozed ? 'SNOOZED' : ring.backup ? 'BACKUP RINGING' : `RINGING${ring.assumed ? ' · FROM THE ALERT' : ''}`}</T>
          <T size={22} weight={700} numberOfLines={2}>{name}</T>
          <T size={13} muted lineHeight={18}>
            {snoozed && ring.until ? `Rings again at ${timeWords(clockIn(ring.until, tz), clock24)}` : ring.backup ? 'Home Assistant missed it, so Totem is ringing the satellite.' : `Since ${timeWords(clockIn(ring.since, tz), clock24)}`}
          </T>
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

function QuickAdd({ tz, now, empty, full, clock24, onSaved }: { tz: string; now: number; empty: boolean; full: boolean; clock24: boolean; onSaved: (alarm: AlarmView) => void }) {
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
      {!problem && !full ? <T size={12.5} muted>{((w) => `Rings ${inSentence(w.when)}${w.until ? `, ${w.until}` : ''}`)(nextWords({ ...draft, nextAt: null }, now, tz, { clock24 }))}</T> : null}
    </HmCard>
  )
}

function AlarmRow({ alarm, first, now, tz, clock24, focused, onChanged }: {
  alarm: AlarmView; first: boolean; now: number; tz: string; clock24: boolean; focused: boolean; onChanged: (a: AlarmView) => void
}) {
  const [busy, setBusy] = useState(false)
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const on = enabled ?? alarm.enabled
  const w = nextWords({ ...alarm, enabled: on, nextAt: on === alarm.enabled ? alarm.nextAt : null }, now, tz, { clock24 })
  const today = todayKey(now, tz)
  const skipped = Boolean(alarm.skipNext && on && alarm.skipNext >= today)
  const canSkip = on && !alarm.skipNext && skippableRing(alarm, now, tz) !== null
  const act = async (fn: () => Promise<AlarmView>, what: string) => {
    setBusy(true)
    try { onChanged(await fn()); success() } catch (e) { fail(what, e) } finally { setBusy(false) }
  }
  const skip = (value: boolean) => act(async () => (await skipNextAlarm(alarm.id, value)).alarm, value ? 'Couldn\'t skip it' : 'Couldn\'t undo the skip')
  const toggle = (value: boolean) => {
    setEnabled(value)
    void act(async () => (await saveAlarm(alarm.id, { enabled: value })).alarm, value ? 'Couldn\'t turn it on' : 'Couldn\'t turn it off').finally(() => setEnabled(null))
  }
  const name = alarm.label ? `${alarm.label} · ${repeatWords(alarm, today)}` : repeatWords(alarm, today)
  // The countdown keeps to one line ("in 20 h 8 min" never breaks after "20").
  const line = w.skipped ? `${w.skipped} · then ${inSentence(w.when)}` : w.until ? `${w.when} · ${w.until.replace(/ /g, '\u00a0')}` : w.when
  const menu = () => showMenu([
    { label: 'Edit', onPress: () => openAlarm(alarm.id) },
    ...(skipped ? [{ label: 'Undo skip', onPress: () => void skip(false) }] : canSkip ? [{ label: 'Skip next ring', onPress: () => void skip(true) }] : []),
    {
      label: 'Delete', destructive: true, onPress: async () => {
        if (!(await confirm('Delete this alarm?', { message: 'It is removed from Home Assistant too.' }))) return
        try { await deleteAlarm(alarm.id); success(); announceAlarm({ removed: alarm.id }) } catch (e) { fail('Couldn\'t delete it', e) }
      },
    },
  ], { title: `${timeWords(alarm.time, clock24)} · ${name}` })
  return (
    <View style={[a.row, !first && kit.rule, focused && a.focused]}>
      <Press style={a.rowMain} onPress={() => openAlarm(alarm.id)} onLongPress={menu} accessibilityRole="button"
        accessibilityLabel={`${timeWords(alarm.time, clock24)}, ${name}. ${line}`} accessibilityHint="Opens the alarm. Long press for more.">
        <T size={30} weight={700} color={on ? colors.text : colors.muted} style={{ fontVariant: ['tabular-nums'] }}>{timeWords(alarm.time, clock24)}</T>
        <T size={14} weight={600} color={on ? colors.text : colors.muted} numberOfLines={1}>{name}</T>
        <T size={13} muted lineHeight={18}>{line}</T>
      </Press>
      <View style={a.rowTools}>
        <Toggle label={`${name} ${on ? 'on' : 'off'}`} value={on} disabled={busy} onChange={toggle} />
        {skipped ? (
          <Btn title="Undo skip" compact disabled={busy} onPress={() => void skip(false)} style={{ minHeight: 44 }} />
        ) : canSkip ? (
          <Btn title="Skip next" icon={ForwardIcon} compact kind="ghost" disabled={busy} onPress={() => void skip(true)} style={{ minHeight: 44 }} />
        ) : null}
      </View>
    </View>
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
  page: { padding: 16, paddingBottom: FAB_CLEARANCE, gap: 12 },
  ringing: { gap: 14, borderColor: alpha(colors.accent, 0.55), backgroundColor: alpha(colors.accent, 0.1) },
  snoozed: { borderColor: colors.line, backgroundColor: colors.bg2 },
  ringIcon: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.accent, 0.2) },
  ringActions: { flexDirection: 'row', gap: 10 },
  big: { flex: 1, minHeight: 56, borderRadius: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
  focused: { backgroundColor: alpha(colors.accent, 0.08), marginHorizontal: -16, paddingHorizontal: 16 },
  rowMain: { flex: 1, minWidth: 0, gap: 1 },
  rowTools: { alignItems: 'flex-end', gap: 8 },
})
