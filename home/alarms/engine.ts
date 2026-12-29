// home/alarms/engine.ts — Totem's side of the alarms: editor, mirror and backup.
//
// Alarms ring from Home Assistant alone (docs/home-design.md invariant 1): each one is
// an HA automation compiled from its spec (compile.ts) calling the shared ring script.
// This engine:
//   - keeps the mirror (data/home-alarms.json) and re-syncs HA from it on every change
//     and every (re)connect; it writes only `totem_alarm_*` automations, the ring script
//     and `input_text.totem_away_days` (creating it if it is missing), only through this
//     module, and deletes only automations it created itself (the mirror's `installed`);
//   - writes the next 14 away days to the helper when they change;
//   - follows `totem_alarm_ringing|snoozed|dismissed|command`: the one-off disarms, the
//     phone alert goes out, the Home tab hears it, a backup ring stops;
//   - backs HA up: when HA's own record says it did not ring an armed alarm (no ringing
//     event, no `last_triggered` on its ring automation), it rings the satellite directly
//     over the ESPHome API, once, and says HA missed it;
//   - checks hourly that the next alarm's automation is in HA and on, and runs the
//     bedtime check.
// Times are HA's: ring times are read in HA's own time zone (`/api/config`), since
// that is where they ring.
//
// The generic Home paths (home/allowlist.ts) refuse all of this machinery by design;
// agents reach alarms only through list/set/delete with a spec this module checks.
import { todayKey, addDays } from '../../dates/day-keys.ts'
import { HomeError } from '../client.ts'
import { AlarmError, ID as ALARM_ID, MAX_ALARMS, describeAlarm, instantOn, nextRing, normalizeAlarm, normalizeVoiceAlarm, planVoiceAlarms, ringsBetween, voiceKey } from './spec.ts'
import {
  ALARM_PREFIX, AWAY_ENTITY, EVENTS, RING_SCRIPT_ID, automationId, compileAll, ringScript, stableJson, sunriseId,
} from './compile.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
// HA's record of a ring is trusted only near the ring's own instant: HA is never early,
// so this is only for the two hosts' clocks disagreeing a little.
const SKEW = 30_000
// While HA is unreachable at the 60 s check, the backup waits for it this long after
// the ring time before deciding HA missed it.
const DISCONNECT_GRACE = 3 * MINUTE
// How late after a ring a `last_triggered` still counts as that ring.
const TRIGGER_WINDOW = 3 * MINUTE
// How far back the backup looks for a missed ring (a tick or a restart can be late).
const LOOKBACK = 20 * MINUTE
const MAX_BACKUP_ATTEMPTS = 3
const AWAY_HORIZON = 14
const AWAY_MAX = 255

export interface AlarmEngineOptions {
  client?: any
  service?: any
  store?: any
  tz?: string
  ringer?: any
  toneUrl?: () => Promise<string | null>
  probe?: (url: string) => Promise<boolean>
  settings?: Record<string, (() => string | undefined) | undefined>
  awaySpans?: () => { start: string; end: string }[] | null
  quiet?: (at?: number) => boolean
  notify?: (n: Record<string, any>) => Promise<unknown>
  audit?: (entry: Record<string, any>, ctx: Record<string, any>) => unknown
  log?: (msg: string) => void
  now?: () => number
  backupDelayMs?: number
  testRingMs?: number
  dismissConfirmMs?: number
  dismissResendMs?: number
}

export function createAlarmEngine({
  client,
  service,
  store,
  tz,                            // Totem's time zone; HA's own wins once read
  ringer = null,                 // home/esphome.ts createSatelliteRinger
  toneUrl = async () => null,    // where the satellite fetches the backup tone
  // Whether that URL answers from this machine: what the satellite will fetch.
  probe = async (url) => (await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(5_000) })).ok,
  settings = {},                 // { maPlayer, toneMedia, brownMedia, bedtime } -> string
  awaySpans = () => [],          // away/store snapshot
  quiet = () => false,           // (ms) inside the owner's quiet hours
  notify = async () => {},       // ({ category, title, body, url, tag, dedupeKey, dedupeUntil })
  audit = () => {},              // (entry, ctx)
  log = () => {},
  now = () => Date.now(),
  backupDelayMs = MINUTE,
  testRingMs = 15_000,
  // A ring script run hears a command only while it waits for one: not while its sound
  // starts (Music Assistant 8 s, then the local file 5 s) or restarts. So a dismiss sent
  // before a delete is repeated until HA reports that run dismissed, for this long.
  dismissConfirmMs = 30_000,
  dismissResendMs = 3_000,
}: AlarmEngineOptions = {}) {
  const setting = (name) => String(settings[name]?.() ?? '').trim()
  let following = false
  let unsubs = []
  let offClient = null
  let syncing = null
  let resyncWanted = false
  let lastSync: { ok: boolean | null; at: string | null; error: string | null; conflicts?: string[] } = { ok: null, at: null, error: null }
  let lastAway = null            // the last away-days report: { written, value, reason }
  let haTz = null                // HA's time zone, read on connect
  let lastIntegrity = 0
  let backupAlarm = null         // the alarm the backup is ringing
  // Since when Totem's event stream has been unbroken (the subscriptions made on the
  // current connection), or null while it is down. While it was up, a ring HA made
  // reached Totem as an event, so silence means HA did not ring.
  let streamSince = null
  const listeners = new Set<(event: any) => void>()

  const zone = () => haTz || tz
  // Each alarm's last ring event, so a page opened mid-ring (the phone alert) knows it
  // rings: the list's `ring` within the hour the ring script rings at most. In memory only.
  const lastRing = new Map()
  // Rings HA reports for an alarm Totem no longer has (deleted while it rang or slept on a
  // snooze, or deleted by an older Totem that did not stop it): id -> { state, at }. They
  // are still stoppable by id (`dismiss`) and by `dismissAll`. In memory only.
  const strays = new Map()
  const LIVE = new Set(['ringing', 'snoozed'])
  // What HA last reported of each ring: id -> { state, at, until, seq }, `until` when its snooze
  // ends and `seq` counting every report, so a slower read can tell what came after it. Unlike `lastRing`, never Totem's
  // own hopeful 'dismissed', so a ring counts as over only once HA says so. In memory only.
  const heardRings = new Map<string, { state: string; at: number; until: number | null; seq: number }>()
  let ringSeq = 0
  // Reports up to here are from runs since seen ended, or from before a gap that may hide a new one.
  let settledSeq = 0
  const hear = (id, state, until: number | null = null) => {
    if (!ALARM_ID.test(id)) return
    for (const [k, r] of heardRings) if (now() - r.at > HOUR) heardRings.delete(k)
    heardRings.set(id, { state, at: now(), until, seq: ++ringSeq })
  }
  // Who waits to hear an alarm's `totem_alarm_dismissed`: id -> callbacks.
  const dismissWaiters = new Map<string, Set<() => void>>()
  // Alarms deleted or turned off mid-ring while HA was out of reach: dismissed on reconnect.
  // Dismisses owed to HA once it is back, each repeated until HA confirms. An entry is its own
  // identity: a drain stops as soon as its entry is dropped or replaced.
  const pendingDismiss = new Map<string, { at: number }>()
  const draining = new Set<{ at: number }>()
  const noteStray = (id, state) => {
    if (!ALARM_ID.test(id)) return
    for (const [k, r] of strays) if (now() - r.at > HOUR) strays.delete(k)
    strays.set(id, { state, at: now() })
  }
  const emit = (event) => {
    if (event?.type === 'alarm' && event.alarm?.id) lastRing.set(event.alarm.id, event.alarm)
    for (const fn of listeners) { try { fn(event) } catch {} }
  }
  const ringOf = (id, at) => {
    const r = lastRing.get(id)
    const t = r ? Date.parse(r.at) : NaN
    return Number.isFinite(t) && at >= t && at - t <= 60 * MINUTE ? { state: r.state, at: r.at, snoozes: r.snoozes } : null
  }
  const record = (action, target, detail, ctx, outcome = {}) => {
    try { audit({ action, target, summary: `${action} ${target}`.trim(), detail, ...outcome }, ctx || {}) } catch (e) { log(`home alarm audit failed: ${e?.message || e}`) }
  }
  const scrub = (e) => client.scrub(e?.message || String(e))
  const tzNote = () => (haTz && tz && haTz !== tz ? `Home Assistant's time zone is ${haTz}, Totem's is ${tz}; alarms ring on Home Assistant's clock` : null)

  async function readHaZone() {
    try {
      const cfg = await client.haConfig()
      if (typeof cfg?.time_zone === 'string' && cfg.time_zone) haTz = cfg.time_zone
    } catch (e) {
      log(`home alarms: could not read Home Assistant's time zone: ${scrub(e)}`)
    }
  }

  // ---- away days ---------------------------------------------------------------

  /** The next 14 away day keys from today, comma-separated: what the helper holds. */
  function awayValue(at = now()) {
    const today = todayKey(new Date(at), zone())
    const spans = awaySpans() || []
    const keys = []
    for (let i = 0; i < AWAY_HORIZON; i++) {
      const key = addDays(today, i)
      if (spans.some((s) => s.start <= key && key <= s.end)) keys.push(key)
    }
    return keys.join(',')
  }
  /** The away days HA was last given (what its automations check), as a list. */
  const awayDaysWritten = () => (store.awayDays() || '').split(',').filter(Boolean)

  /**
   * The helper exists with room for 14 day keys: created through HA's input_text
   * collection when missing, widened when it was made smaller. One defined in HA's
   * YAML cannot be changed from here, and says so.
   */
  const helperItems = async () => {
    const items = await client.command('input_text/list').catch(() => [])
    return (Array.isArray(items) ? items : []).filter((i) => `input_text.${i.id}` === AWAY_ENTITY)
  }

  async function ensureAwayHelper() {
    const current = await service.getState(AWAY_ENTITY).catch(() => null)
    if (!current) {
      // HA's own list first: one just created may not have reached the entity cache yet,
      // and a second create would make input_text.totem_away_days_2.
      if ((await helperItems()).length) return {}
      await client.command('input_text/create', { name: 'Totem away days', min: 0, max: AWAY_MAX, mode: 'text' })
      log(`home alarms: created ${AWAY_ENTITY}`)
      record('home.alarm.away_helper', AWAY_ENTITY, { created: true, max: AWAY_MAX }, { actor: 'system', channel: 'system' })
      return { created: true }
    }
    const max = Number(current.attrs?.max)
    if (Number.isFinite(max) && max < AWAY_MAX) {
      const item = (await helperItems())[0]
      if (!item) return { reason: `${AWAY_ENTITY} holds at most ${max} characters and is defined in Home Assistant's YAML; set its max to ${AWAY_MAX} there` }
      await client.command('input_text/update', { input_text_id: item.id, name: item.name, min: 0, max: AWAY_MAX, mode: item.mode || 'text' })
      record('home.alarm.away_helper', AWAY_ENTITY, { widened: true, from: max, max: AWAY_MAX }, { actor: 'system', channel: 'system' })
      return { widened: true }
    }
    return {}
  }

  async function writeAwayDays() {
    const value = awayValue()
    let current = await service.getState(AWAY_ENTITY).catch(() => null)
    if (!current) return { written: false, value, reason: `${AWAY_ENTITY} is not in Home Assistant yet` }
    if (current.state === value && store.awayDays() === value) return { written: false, value }
    await client.callService('input_text', 'set_value', { entity_id: AWAY_ENTITY, value })
    // Today's ring changed whether it is owed: a day just made an away day is no miss, and
    // one just cleared is not owed from before now.
    const today = todayKey(new Date(now()), zone())
    if ((store.awayDays() || '').split(',').includes(today) !== value.split(',').includes(today)) {
      for (const a of store.list()) if (a.skipAway) store.setRings(a.id, { armedAt: now() })
    }
    store.setAwayDays(value)
    return { written: true, value }
  }

  // One at a time: a sync and a tick can both ask.
  let awayRunning = null
  function awayNow() {
    awayRunning ??= awayOnce().finally(() => { awayRunning = null })
    return awayRunning
  }
  async function awayOnce() {
    let ensured: { created?: boolean; reason?: string; [key: string]: any } = {}
    try { ensured = await ensureAwayHelper() } catch (e) { ensured = { reason: `could not create ${AWAY_ENTITY}: ${scrub(e)}` } }
    // A helper just created reaches the entity cache a moment later; write it in this pass.
    for (let i = 0; ensured.created && i < 30 && !(await service.getState(AWAY_ENTITY).catch(() => null)); i++) {
      await new Promise((r) => setTimeout(r, 100))
    }
    let report
    try { report = await writeAwayDays() } catch (e) { report = { written: false, reason: scrub(e) } }
    lastAway = { ...report, ...(ensured.reason ? { reason: ensured.reason } : {}), at: new Date(now()).toISOString() }
    return lastAway
  }

  // ---- sync ------------------------------------------------------------------------

  async function context() {
    const targets = service.alarmTargets ? await service.alarmTargets() : {}
    return {
      speaker: targets.speaker || '',
      satellite: targets.satellite || '',
      maPlayer: setting('maPlayer'),
      toneMedia: setting('toneMedia') || undefined,
      brownMedia: setting('brownMedia') || undefined,
    }
  }

  async function haConfig(kind, id) {
    try {
      return kind === 'automation' ? await client.automationConfig.get(id) : await client.rest('GET', `/api/config/script/config/${id}`)
    } catch (e) {
      if (e?.status === 404) return null
      throw e
    }
  }

  async function installScript() {
    const want = ringScript()
    const have = await haConfig('script', RING_SCRIPT_ID)
    if (have && stableJson(have) === stableJson(want)) return false
    await client.rest('POST', `/api/config/script/config/${RING_SCRIPT_ID}`, { json: want })
    return true
  }

  // The narrow write path: the only config it writes is what compile.ts made from a
  // stored, checked spec. Nothing outside this module hands it config. An automation
  // under one of these ids that Totem did not create is never overwritten.
  async function installAlarm(alarm, ctx, installed, report) {
    let changed = false
    for (const want of compileAll(alarm, ctx)) {
      const have = await haConfig('automation', want.id)
      if (have && !installed.has(want.id)) {
        report.conflicts.push(want.id)
        continue
      }
      const { id: _haId, ...haRest } = have || {}
      const { id: _id, ...wantRest } = want
      if (!have || stableJson(haRest) !== stableJson(wantRest)) {
        // Recorded as Totem's before it is written: a crash between the two leaves it deletable, not foreign.
        installed.add(want.id)
        store.setInstalled([...installed])
        await client.automationConfig.put(want.id, want)
        changed = true
      }
      installed.add(want.id)
    }
    // A one-off turns itself off once it fires; an alarm set again must be on.
    for (const a of await service.listAutomations().catch(() => [])) {
      if ((a.id === automationId(alarm.id) || a.id === sunriseId(alarm.id)) && installed.has(a.id) && !a.enabled) {
        await client.callService('automation', 'turn_on', { entity_id: a.entityId })
        changed = true
      }
    }
    return changed
  }

  function disarmAfterRing(alarm, rang = true) {
    const current = store.get(alarm.id)
    if (!current?.enabled || current.date !== alarm.date || current.time !== alarm.time) return
    if (rang && current.voice && !current.voice.edited) current.voice.spentAt = now()
    store.put({ ...current, enabled: false })
  }

  /** A one-off whose automation HA has already fired for its date has rung: the mirror disarms it. */
  async function disarmRungOneOffs() {
    for (const alarm of store.list()) {
      if (!alarm.enabled || !alarm.date) continue
      const ringAt = alarm.voice?.at ?? instantOn(alarm.date, alarm.time, zone())
      // Not yet due, or the stream was up and the ringing event already disarmed it (onRinging).
      if (ringAt > now() || heardSince(ringAt - SKEW)) continue
      if (await firedBetween(alarm.id, ringAt - SKEW, ringAt + TRIGGER_WINDOW).catch(() => false)) {
        disarmAfterRing(alarm)
        log(`home alarm ${alarm.id}: rang while Totem was away; disarmed`)
      }
    }
  }


  async function syncNow() {
    await readHaZone()
    await disarmRungOneOffs()
    const ctx = await context()
    const report: { script: boolean; written: any[]; removed: any[]; foreign: any[]; conflicts: any[]; away?: any } = { script: await installScript(), written: [], removed: [], foreign: [], conflicts: [] }
    const installed = new Set(store.installed())
    const alarms = store.list()
    for (const alarm of alarms) {
      if (alarm.enabled && await installAlarm(alarm, ctx, installed, report)) report.written.push(alarm.id)
    }
    // Only automations Totem made: a disabled or deleted alarm's, or a ramp no longer wanted.
    const wanted = new Set(alarms.filter((a) => a.enabled).flatMap((a) => compileAll(a, ctx).map((c) => c.id)))
    for (const id of [...installed]) {
      if (wanted.has(id)) continue
      try { await client.automationConfig.delete(id) } catch (e) { if (e?.status !== 404) throw e }
      installed.delete(id)
      store.setInstalled([...installed])
      report.removed.push(id)
    }
    store.setInstalled([...installed])
    // Anything else under the prefix is left alone and named.
    for (const a of await service.listAutomations().catch(() => [])) {
      if (a.id.startsWith(ALARM_PREFIX) && !installed.has(a.id)) report.foreign.push(a.id)
    }
    report.away = await awayNow()
    return report
  }

  /** Re-sync HA from the mirror. One at a time; a request during a sync runs once more after it. */
  function sync() {
    if (!client.configured()) return Promise.resolve({ skipped: 'not configured' })
    if (syncing) { resyncWanted = true; return syncing }
    syncing = (async () => {
      try {
        let report
        do {
          resyncWanted = false
          await service.ready()
          report = await syncNow()
          lastSync = { ok: true, at: new Date(now()).toISOString(), error: null, conflicts: report.conflicts }
          if (report.written.length || report.removed.length || report.script) log(`home alarms: synced (script ${report.script ? 'installed' : 'current'}, wrote ${report.written.length}, removed ${report.removed.length})`)
          if (report.conflicts.length) log(`home alarms: not overwriting automations Totem did not create: ${report.conflicts.join(', ')}`)
        } while (resyncWanted)
        return report
      } catch (e) {
        lastSync = { ok: false, at: new Date(now()).toISOString(), error: scrub(e) }
        log(`home alarms: sync failed: ${lastSync.error}`)
        throw e
      } finally {
        syncing = null
      }
    })()
    return syncing
  }
  const syncQuietly = () => sync().catch(() => {})

  // ---- events from HA ----------------------------------------------------------------

  function stopBackupFor(id) {
    if (!backupAlarm || !ringer?.ringing()) return false
    if (id && id !== backupAlarm) return false
    const stopped = ringer.stop()
    record('home.alarm.backup_stop', backupAlarm, { by: 'home-assistant' }, { actor: 'system', channel: 'system' })
    backupAlarm = null
    return stopped
  }

  function onRinging(event) {
    const id = String(event?.data?.alarm_id || '')
    const alarm = store.get(id)
    hear(id, 'ringing')
    if (!alarm) {
      noteStray(id, 'ringing')
      return
    }
    const at = now()
    store.setRings(id, { haRangAt: at })
    const first = !Number(event?.data?.snoozes)
    emit({ type: 'alarm', alarm: { id, state: 'ringing', at: new Date(at).toISOString(), snoozes: Number(event?.data?.snoozes) || 0 } })
    if (first && alarm.phoneAlert) {
      notify({ category: 'home.alarm', title: alarm.label ? `Alarm: ${alarm.label}` : `Alarm ${alarm.time}`, body: 'Ringing now. Open to snooze or dismiss.', url: `/home/alarms#${id}`, tag: `home-alarm:${id}` })
        .catch((e) => log(`home alarm push failed: ${e?.message || e}`))
    }
    // A one-off has rung: HA already turned its automation off; the mirror agrees.
    if (first && alarm.date && alarm.enabled) {
      disarmAfterRing(alarm)
      syncQuietly()
    }
  }

  function onStatus(state) {
    return (event) => {
      const id = String(event?.data?.alarm_id || '')
      // HA's `seconds` is the snooze as set; `minutes` (rounded) is all an older ring script sends.
      const seconds = Number(event?.data?.seconds)
      const snoozeMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : (Number(event?.data?.minutes) || 0) * MINUTE
      hear(id, state, state === 'snoozed' && snoozeMs ? now() + snoozeMs : null)
      if (state === 'dismissed') {
        stopBackupFor(id)
        const waiting = dismissWaiters.get(id)
        dismissWaiters.delete(id)
        for (const fn of waiting || []) fn()
      }
      if (!store.get(id)) {
        if (state === 'dismissed') strays.delete(id)
        else noteStray(id, state)
        return
      }
      if (state === 'dismissed') store.setRings(id, { dismissedAt: now() })
      // When the snooze ends: an HA restart during it owes the ring then, not at once.
      if (state === 'snoozed') store.setRings(id, { snoozedUntil: now() + snoozeMs })
      emit({ type: 'alarm', alarm: { id, state, at: new Date(now()).toISOString(), snoozes: Number(event?.data?.snoozes) || 0 } })
    }
  }

  /**
   * "Skip tomorrow's alarm" by voice: only a ring due before the end of tomorrow on HA's
   * clock is skipped (Friday evening never skips Monday's); an unknown alarm id is refused,
   * not redirected; a skipped one-off is disarmed. Every outcome is pushed, so a misheard
   * command is never silent.
   */
  async function voiceSkip(named) {
    const ctx = { actor: 'home-assistant', channel: 'voice' }
    const say = (title, body = '') => notify({ category: 'home.alarm-skip', title, body, url: '/home/alarms', tag: 'home-alarm-skip' })
      .catch((e) => log(`home alarm push failed: ${e?.message || e}`))
    if (named && !store.get(named)) {
      record('home.alarm.skip_next', named.slice(0, 60), { refused: 'unknown' }, ctx, { status: 'denied', error: 'no such alarm' })
      return say('No alarm skipped', `Home Assistant asked to skip an alarm Totem does not have (${named.slice(0, 40)}).`)
    }
    const at = now()
    const until = instantOn(addDays(todayKey(new Date(at), zone()), 2), '00:00', zone())
    const pool = named ? [store.get(named)] : store.list()
    const next = nextRing(pool.map((a) => ({ ...a, skipNext: null })).filter((a) => !named || a.id === named), at, zone(), { awayDays: awayDaysWritten(), horizonDays: 3 })
    if (!next || next.at >= until) return say('No alarm tomorrow to skip', 'Nothing was changed.')
    const alarm = store.get(next.alarmId)
    const when = `${alarm.label ? `${alarm.label} ` : ''}${alarm.time} on ${next.dayKey}`
    if (alarm.date) {
      await set({ id: alarm.id, enabled: false }, ctx)
      record('home.alarm.skip_next', alarm.id, { day: next.dayKey, disarmed: true }, ctx)
    } else {
      // An alarm skips one ring at a time: a skip already set for another day is replaced.
      const before = alarm.skipNext
      if (before === next.dayKey) return say(`Your ${alarm.time} alarm was already skipped`, `${when} won't ring.`)
      await skipNext(alarm.id, { skip: true }, ctx)
      if (before) return say(`Skipped your ${alarm.time} alarm`, `${when} won't ring. This replaces the skip of ${before}, which will ring again.`)
    }
    return say(`Skipped your ${alarm.time} alarm`, `${when} won't ring.`)
  }

  // A snooze or dismiss from a voice intent or HA's own UI stops a backup ring too.
  // "Skip tomorrow's alarm" (an HA intent) arrives as skip_next: it changes the compiled
  // schedule, which only Totem can do, for the alarm it names or else the next to ring.
  function onCommand(event) {
    const action = event?.data?.action
    const named = String(event?.data?.alarm_id || '')
    if (action === 'skip_next') {
      voiceSkip(named).catch((e) => log(`home alarms: skip_next from Home Assistant failed: ${e?.message || e}`))
      return
    }
    if (action !== 'snooze' && action !== 'dismiss') return
    stopBackupFor(named)
    if (action === 'dismiss' && event.data.quiet !== true && event.data.repeat !== true) repeatDismiss(named)
  }

  /**
   * A dismiss from outside (HA's own "stop", its UI, the dashboard) is one event, and the ring
   * script misses it while its sound starts. It is repeated until HA confirms the ring ended.
   * One Totem is already repeating is left alone.
   */
  function repeatDismiss(named) {
    for (const id of named ? [named] : knownRings('ringing')) {
      const owed = () => following && ringState(id) === 'ringing'
      if (!owed() || dismissWaiters.has(id)) continue
      dismissUntilHeard(id, { owed, quiet: false, sent: true }).catch((e) => log(`home alarm ${id}: dismiss not repeated: ${scrub(e)}`))
    }
  }

  /** Follow HA: subscribe to the alarm events, re-sync on every (re)connect. */
  async function start() {
    if (following) return
    following = true
    offClient = client.on((ev) => {
      if (ev.type === 'connected' || ev.type === 'reconnected') {
        streamSince = now()
        settledSeq = ringSeq
        resetRunningStreak() // HA may have restarted: RUNNING is counted afresh
        syncQuietly()
        drainPending()
      } else if (ev.type === 'disconnected') {
        streamSince = null
        resetRunningStreak()
      }
    })
    unsubs = await Promise.all([
      client.subscribe(EVENTS.ringing, onRinging),
      client.subscribe(EVENTS.snoozed, onStatus('snoozed')),
      client.subscribe(EVENTS.dismissed, onStatus('dismissed')),
      client.subscribe(EVENTS.command, onCommand),
    ])
    if (client.status().connected && streamSince === null) streamSince = now()
    await syncQuietly()
  }

  async function stop() {
    following = false
    offClient?.()
    offClient = null
    const u = unsubs
    unsubs = []
    await Promise.all(u.map((fn) => Promise.resolve(fn()).catch(() => {})))
    streamSince = null
    ringer?.stop()
  }

  // ---- the backup -----------------------------------------------------------------

  /** Whether Totem's event stream was up across `since`: a ringing event would have arrived. */
  // A socket that has gone quiet past a ping and its timeout may be dead unnoticed: a gap.
  const heardSince = (since) => streamSince !== null && streamSince <= since && !client.status().stale

  /**
   * Whether HA fired an alarm's ring automation between `from` and `to` (ms), read from HA
   * now, not the cache: its `last_triggered`, or, when that is gone (HA killed before it
   * saved its restored state, which it does on a clean stop), the trigger in HA's logbook,
   * which its recorder commits within seconds. Throws when HA cannot be asked.
   */
  /** Whether HA's logbook has `entityId` firing (an automation triggered, a script started) between `from` and `to`. */
  async function inLogbook(entityId, domain, from, to) {
    const entries = await client.command('logbook/get_events', {
      start_time: new Date(from).toISOString(), end_time: new Date(to).toISOString(), entity_ids: [entityId],
    }).catch(() => [])
    return (Array.isArray(entries) ? entries : []).some((e) => e?.entity_id === entityId && e.domain === domain
      && Number.isFinite(e.when) && e.when * 1000 >= from && e.when * 1000 <= to)
  }

  /** An entity's `last_triggered` read from HA now (not the cache), in ms; 0 if none or no such entity. */
  async function freshLastTriggered(entityId) {
    const fresh = await client.rest('GET', `/api/states/${entityId}`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)))
    return fresh?.attributes?.last_triggered ? Date.parse(fresh.attributes.last_triggered) : 0
  }

  /**
   * Whether HA rang an alarm between `from` and `to` (ms), read from HA now: its ring
   * automation fired, by its `last_triggered` or, when that is gone (HA killed before it saved
   * its restored state, which it does on a clean stop), the trigger in HA's logbook, which its
   * recorder commits within seconds; and the ring script ran, by its `last_triggered` since
   * `from` or a start in the logbook. An automation that fired into a missing or broken script
   * made no sound. Throws when HA cannot be asked.
   */
  async function firedBetween(alarmId, from, to) {
    const autos = await service.listAutomations()
    const entityId = autos.find((a) => a.id === automationId(alarmId))?.entityId || `automation.${automationId(alarmId)}`
    const last = await freshLastTriggered(entityId)
    const fired = (last >= from && last <= to) || await inLogbook(entityId, 'automation', from, to)
    if (!fired) return false
    const script = `script.${RING_SCRIPT_ID}`
    return (await freshLastTriggered(script)) >= from || await inLogbook(script, 'script', from, to)
  }


  /**
   * HA's own record of one ring. While Totem's event stream was up across the ring, only
   * its `totem_alarm_ringing` counts: an automation that fired into a missing or broken
   * ring script made no sound, and its `last_triggered` must not hide that. Across a gap
   * in the stream, the ring automation firing near the ring's instant counts too
   * (firedBetween). 'rang', 'missed', or 'unknown' while HA cannot be asked.
   */
  async function haRecord(alarm, occ) {
    if ((store.rings(alarm.id).haRangAt || 0) >= occ.at - SKEW) return 'rang'
    if (heardSince(occ.at - SKEW)) return 'missed'
    if (!client.status().connected) return 'unknown'
    try { return (await firedBetween(alarm.id, occ.at - SKEW, occ.at + TRIGGER_WINDOW)) ? 'rang' : 'missed' } catch { return 'unknown' }
  }

  // ---- HA restarting mid-ring ---------------------------------------------------

  const RING_ENTITY = `script.${RING_SCRIPT_ID}`
  const whenOf = (e) => Number(e?.when) * 1000
  /** HA itself stopping or starting: `{ domain: 'homeassistant', message: 'stopped' | 'started' }`. */
  const lifeEntry = (e) => e?.domain === 'homeassistant' && /^(start|stop)/i.test(String(e.message || ''))
  /** The ring script starting: its `started` entry, or its state turning on. */
  const scriptStartEntry = (e) => e?.entity_id === RING_ENTITY && (e.state === 'on' || (e.domain === 'script' && /start/i.test(String(e.message || ''))))
  const scriptOffEntry = (e) => e?.entity_id === RING_ENTITY && e.state === 'off'

  // The fallback's gate: how many ticks in a row `/api/config` has said RUNNING.
  let tickNo = 0
  let runningStreak = 0
  let runningTick = -1
  let runningRead = -1
  async function coreRunningStreak() {
    if (runningRead === tickNo) return runningStreak // once per tick
    runningRead = tickNo
    const cfg = await client.haConfig().catch(() => null)
    const running = cfg?.state === 'RUNNING'
    runningStreak = running ? (runningTick === tickNo - 1 ? runningStreak + 1 : 1) : 0
    runningTick = running ? tickNo : -1
    return runningStreak
  }
  const resetRunningStreak = () => { runningStreak = 0; runningTick = -1 }

  /**
   * What became of a ring that HA started at `rangAt`, from HA's logbook. The ring script's
   * entries (kept by the recorder setup this ships with) settle it by order: the script going
   * `off` before HA's first `stopped`/`started` since it started means the ring ended in HA
   * (dismissed, or stopped by hand); a stop or start first means HA went down with it ringing.
   *   'ended' | 'restarted' | 'wait' (nothing yet: HA may still be starting) | 'unknown' (a read
   *   failed) | null (the recorder keeps nothing of the script)
   */
  async function ringFate(rangAt, at) {
    const end = new Date(at).toISOString()
    // The round began at most an hour before its latest ring (MAX_ROUND, compile.ts).
    const scriptEntries = await client.command('logbook/get_events', { start_time: new Date(rangAt - HOUR - SKEW).toISOString(), end_time: end, entity_ids: [RING_ENTITY] }).catch(() => null)
    if (!Array.isArray(scriptEntries)) return 'unknown'
    const began = scriptEntries.filter((e) => scriptStartEntry(e) && whenOf(e) <= rangAt + SKEW).map(whenOf)
    const since = began.length ? Math.max(...began) : null
    // HA was up when the script said it rang, so a stop or start that matters comes after
    // the ring (less HA's clock being behind Totem's), and after the script started.
    const from = since === null ? rangAt : Math.max(since, rangAt - SKEW)
    const entries = await client.command('logbook/get_events', { start_time: new Date(from).toISOString(), end_time: end }).catch(() => null)
    if (!Array.isArray(entries)) return 'unknown'
    const life = entries.filter((e) => lifeEntry(e) && (since === null || whenOf(e) > since)).map(whenOf)
    if (since === null) return life.length ? 'restarted' : null
    const firstLife = life.length ? Math.min(...life) : Infinity
    const offs = scriptEntries.filter((e) => scriptOffEntry(e) && whenOf(e) > since).map(whenOf)
    const firstOff = offs.length ? Math.min(...offs) : Infinity
    if (firstOff < firstLife) return 'ended'
    if (firstLife < Infinity) return 'restarted' // a tie goes to the ring: a missed alarm is worse
    return 'wait'
  }

  /**
   * HA restarting mid-ring kills the ring script with the alarm still owed. Back from a gap
   * within an hour of a ring HA made, with no `totem_alarm_dismissed` heard and the ring
   * script off, HA's logbook decides (ringFate): HA stopped or started before the script went
   * off, and the backup rings it, once; the script went off first, and that ring is over for
   * good. With nothing in the logbook yet (HA still starting) it is asked again next tick.
   * Where the recorder keeps nothing of the script, a start or stop since the ring is enough,
   * and its absence is believed only once `/api/config` has said RUNNING on two ticks in a row.
   */
  async function midRingCheck(at) {
    if (!client.status().connected || streamSince === null) return
    for (const alarm of store.list()) {
      const rings = store.rings(alarm.id)
      const rangAt = rings.haRangAt || 0
      if (!rangAt || at - rangAt > HOUR || (rings.dismissedAt || 0) >= rangAt) continue
      // Settled already, so the logbook is read until it decides, then never again for this
      // ring: rung by the backup, or seen to have ended in HA.
      if (rings.restartRung === rangAt || rings.ringEnded === rangAt || streamSince <= rangAt) continue
      // Snoozed when HA went down: owed when the snooze ends, not before.
      const snoozedUntil = (rings.snoozedUntil || 0) > rangAt ? rings.snoozedUntil : 0
      if (snoozedUntil > at) continue
      const script = await client.rest('GET', `/api/states/${RING_ENTITY}`).catch(() => null)
      if (!script) continue // HA cannot be asked: next tick
      if (script.state !== 'off') continue // still ringing (or snoozing) in HA
      let fate = await ringFate(rangAt, at)
      if (fate === null) fate = (await coreRunningStreak()) >= 2 ? 'ended' : 'wait'
      if (fate === 'wait' || fate === 'unknown') continue // a failed or early read is "ask again"
      if (fate === 'ended') {
        // A later restart must never bring this ring back.
        store.setRings(alarm.id, { ringEnded: rangAt })
        continue
      }
      // Dismissed, canceled or ringing again while the logbook was read.
      const owed = () => { const r = store.rings(alarm.id); return Boolean(store.get(alarm.id)) && !pendingDismiss.has(alarm.id) && r.haRangAt === rangAt && (r.dismissedAt || 0) < rangAt }
      if (!owed()) continue
      store.setRings(alarm.id, { restartRung: rangAt })
      // One attempt, and it is the last: HA did ring this one, so the regular backup is done with it.
      await ringBackup(alarm, { alarmId: alarm.id, dayKey: todayKey(new Date(rangAt), zone()), at: rangAt }, MAX_BACKUP_ATTEMPTS,
        owed, snoozedUntil ? 'Home Assistant restarted during its snooze' : 'Home Assistant restarted while it rang')
    }
  }

  async function backupCheck(at) {
    for (const alarm of store.list()) {
      // A one-off HA rang is disabled by then; one it missed is still enabled.
      if (!alarm.enabled) continue
      for (const occ of ringsBetween(alarm, at - LOOKBACK, at - backupDelayMs, zone(), { awayDays: awayDaysWritten() })) {
        const rings = store.rings(alarm.id)
        if (rings.backupRang === occ.dayKey || rings.handled === occ.dayKey) continue
        // Armed after this ring's time (created at 06:42 for 06:30): not a ring HA owed.
        if ((rings.armedAt || 0) > occ.at) continue
        const tries = rings.backupTries?.day === occ.dayKey ? rings.backupTries.n : 0
        if (tries >= MAX_BACKUP_ATTEMPTS) continue
        const said = await haRecord(alarm, occ)
        if (said === 'rang') { store.setRings(alarm.id, { handled: occ.dayKey }); continue }
        // Unreachable: wait for HA a little; its record decides once it is back.
        if (said === 'unknown' && at < occ.at + DISCONNECT_GRACE) continue
        // Canceled while HA was asked.
        const owed = () => Boolean(store.get(alarm.id)?.enabled)
        if (owed()) await ringBackup(alarm, occ, tries + 1, owed)
      }
    }
  }

  async function ringBackup(alarm, occ, attempt, owed, reason = null) {
    // Counted before it rings: a crash mid-ring retries at most MAX_BACKUP_ATTEMPTS times.
    store.setRings(alarm.id, { backupTries: { day: occ.dayKey, n: attempt } })
    const when = describeAlarm(alarm)
    let outcome
    if (!ringer?.configured()) {
      outcome = { ok: false, error: 'the backup ringer is not set up (HOME_SATELLITE_HOST)' }
    } else {
      try {
        const url = await toneUrl()
        if (!url) throw new Error('no address for the satellite to fetch the tone from (HOME_RINGER_URL)')
        if (!owed()) return
        // A test ring still going would make this one a no-op at its quieter volume.
        if (ringer.ringing() && !backupAlarm) ringer.stop()
        // Asked again once the satellite answers: he may have canceled it meanwhile.
        const r = await ringer.ring({ url, volume: 1, wanted: owed })
        if (r.unwanted) return
        backupAlarm = alarm.id
        outcome = { ok: true, player: r.player }
      } catch (e) {
        outcome = { ok: false, error: String(e?.message || e).slice(0, 300) }
      }
    }
    // Only a ring that was sent ends the attempts.
    if (outcome.ok) store.setRings(alarm.id, { backupRang: occ.dayKey })
    const last = outcome.ok || attempt >= MAX_BACKUP_ATTEMPTS
    const what = reason ? `${reason} (${occ.dayKey} ${alarm.time})` : `Home Assistant did not ring ${occ.dayKey} ${alarm.time}`
    log(`home alarm ${alarm.id}: ${what}; backup ${outcome.ok ? 'rang the satellite' : `attempt ${attempt} failed: ${outcome.error}`}`)
    record('home.alarm.backup', alarm.id, { day: occ.dayKey, time: alarm.time, ok: outcome.ok, attempt, ...(reason ? { reason } : {}), ...(outcome.error ? { error: outcome.error } : {}) }, { actor: 'system', channel: 'system' }, outcome.ok ? {} : { status: 'error', error: outcome.error })
    if (!last) return
    emit({ type: 'alarm', alarm: { id: alarm.id, state: outcome.ok ? 'backup' : 'missed', at: new Date(now()).toISOString(), snoozes: 0 } })
    notify({
      category: 'home.alarm-missed',
      title: reason ? `Your ${alarm.time} alarm stopped: ${reason}` : `Home Assistant missed your ${alarm.time} alarm`,
      body: outcome.ok ? `${when}. Totem is ringing it on the satellite directly.` : `${when}. The backup could not ring either: ${outcome.error}`,
      url: `/home/alarms#${alarm.id}`,
      tag: `home-alarm-missed:${alarm.id}:${occ.dayKey}`,
    }).catch((e) => log(`home alarm push failed: ${e?.message || e}`))
    if (alarm.date) {
      disarmAfterRing(alarm, outcome.ok)
      syncQuietly()
    }
  }

  /** The owner's "Test backup ring": rings the satellite directly for a few seconds. */
  async function testBackup(ctx = {}) {
    if (!ringer?.configured()) throw new AlarmError('the backup ringer is not set up (HOME_SATELLITE_HOST)', { status: 409, code: 'not_configured' })
    if (ringer.ringing()) throw new AlarmError('the backup is ringing now', { status: 409, code: 'busy' })
    const url = await toneUrl()
    if (!url) throw new AlarmError('no address for the satellite to fetch the tone from (HOME_RINGER_URL)', { status: 409, code: 'no_url' })
    let result
    try {
      result = await ringer.ring({ url, volume: 0.6 })
    } catch (e) {
      record('home.alarm.test_backup', 'satellite', { ok: false, error: String(e?.message || e).slice(0, 300) }, ctx, { status: 'error' })
      throw new AlarmError(`the satellite did not ring: ${String(e?.message || e).slice(0, 300)}`, { status: 502, code: 'ring_failed' })
    }
    const timer = setTimeout(() => { if (!backupAlarm) ringer.stop() }, testRingMs)
    timer.unref?.()
    record('home.alarm.test_backup', 'satellite', { ok: true }, ctx)
    return { ok: true, player: result.player, seconds: Math.round(testRingMs / 1000) }
  }

  // ---- checks --------------------------------------------------------------------

  /** What is wrong with the ring script in HA, read fresh: 'missing', 'unavailable', or null. */
  async function ringScriptProblem() {
    if (!await haConfig('script', RING_SCRIPT_ID)) return 'missing'
    const state = await client.rest('GET', `/api/states/script.${RING_SCRIPT_ID}`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)))
    if (!state) return 'missing'
    return state.state === 'unavailable' ? 'unavailable' : null
  }

  /**
   * Hourly: the next alarm's automation is in HA and on, and the ring script is there and
   * available; if not, re-sync and tell the owner whether that put it back.
   */
  async function integrityCheck(at) {
    if (at - lastIntegrity < HOUR || !client.status().connected) return null
    lastIntegrity = at
    const next = nextRing(store.list(), at, zone(), { awayDays: awayDaysWritten() })
    if (!next) return { ok: true }
    const autos = await service.listAutomations().catch(() => null)
    if (!autos) return null
    const alarm = store.get(next.alarmId)
    const problems = []
    const a = autos.find((x) => x.id === automationId(next.alarmId))
    // Not in the entity cache yet (just written): HA's config is the authority on missing.
    if (!a && !await haConfig('automation', automationId(next.alarmId)).catch(() => null)) problems.push('its automation was missing')
    if (a && !a.enabled) problems.push('its automation was switched off')
    const script = await ringScriptProblem().catch(() => null)
    if (script) problems.push(`the ring script was ${script}`)
    if (!problems.length) return { ok: true }
    const what = problems.join(' and ')
    log(`home alarm ${alarm.id}: ${what} in Home Assistant; re-syncing`)
    // Put back only if HA now has what was missing: the sync can succeed and leave it so.
    const synced = await sync().then(() => true, () => false)
    const restored = synced
      && !(await ringScriptProblem().catch(() => 'unknown'))
      && Boolean(await haConfig('automation', automationId(next.alarmId)).catch(() => null))
    record('home.alarm.repair', alarm.id, { problems, restored }, { actor: 'system', channel: 'system' }, restored ? {} : { status: 'error', error: lastSync.error })
    if (!quiet(at)) {
      notify({
        category: 'home.bedtime',
        title: `Your ${alarm.time} alarm: ${what} in Home Assistant`,
        body: restored
          ? 'Totem put it back. If you turned it off in Home Assistant, turn it off in Totem instead.'
          : `Totem could not put it back (${lastSync.error || 'Home Assistant did not take it'}); the alarm may not ring.`,
        url: `/home/alarms#${alarm.id}`,
        tag: `home-alarm-repair:${alarm.id}`,
        dedupeKey: `home-alarm-repair:${alarm.id}:${todayKey(new Date(at), zone())}`,
        dedupeUntil: at + 12 * HOUR,
      }).catch((e) => log(`home alarm push failed: ${e?.message || e}`))
    }
    return { ok: false, repaired: alarm.id, restored, problems }
  }

  /** What is wrong for tomorrow's alarm, as sentences; empty when all is well. */
  async function bedtimeProblems() {
    const problems = []
    if (tzNote()) problems.push(tzNote())
    // The backup: set up, reachable, and able to fetch its tone from this machine.
    if (!ringer?.configured()) problems.push('the backup ringer is not set up (HOME_SATELLITE_HOST and HOME_SATELLITE_KEY)')
    else {
      const sat = await ringer.check().catch((e) => ({ ok: false, detail: String(e?.message || e) }))
      if (!sat.ok) problems.push(`the backup cannot reach the satellite (${sat.detail})`)
      const url = await toneUrl().catch(() => null)
      const fetched = url ? await probe(url).catch(() => false) : false
      if (!fetched) problems.push('the backup tone cannot be fetched from Totem (HOME_RINGER_URL)')
    }
    if (!client.status().connected) return [...problems, 'Home Assistant is not connected']
    let snap
    try { snap = await service.snapshot() } catch (e) { return [...problems, `Home Assistant could not be read: ${scrub(e)}`] }
    const script = await ringScriptProblem().catch(() => null)
    if (script) problems.push(`the alarm ring script is ${script} in Home Assistant`)
    const h = snap.health
    if (!h.satellite.ok) problems.push(`the voice satellite is not ready (${h.satellite.detail})`)
    if (!h.speaker.ok) problems.push(`the speaker is not ready (${h.speaker.detail})`)
    const targets = service.alarmTargets ? await service.alarmTargets() : {}
    const spk = snap.media.find((m) => m.id === targets.speaker)
    if (spk && h.speaker.ok && typeof spk.volume === 'number' && spk.volume === 0) problems.push('the speaker volume is at zero')
    return problems
  }

  async function bedtimeCheck(at, { force = false } = {}) {
    const time = setting('bedtime')
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) && !force) return null
    const today = todayKey(new Date(at), zone())
    if (!force) {
      if (store.meta().lastBedtime === today) return null
      const due = instantOn(today, time, zone())
      if (at < due || at > due + 30 * MINUTE) return null
      store.setMeta({ lastBedtime: today })
    }
    const next = nextRing(store.list(), at, zone(), { awayDays: awayDaysWritten(), horizonDays: 2 })
    // Only when an alarm is armed for the coming morning (within 18 hours).
    if (!next || next.at - at > 18 * HOUR) return { checked: false, reason: 'no alarm armed for the morning' }
    const problems = await bedtimeProblems()
    if (!problems.length) return { checked: true, ok: true, problems }
    const alarm = store.get(next.alarmId)
    const sentence = `Your ${alarm.time} alarm may not ring: ${problems.join('; ')}.`
    log(`home bedtime check: ${sentence}`)
    // Never out loud or pushed during quiet hours (design invariant 4): only an alarm may.
    if (quiet(at)) return { checked: true, ok: false, problems, quiet: true }
    if (client.status().connected) {
      const targets = service.alarmTargets ? await service.alarmTargets() : {}
      if (targets.satellite) {
        await client.callService('assist_satellite', 'announce', { entity_id: targets.satellite, message: `Heads up. ${sentence}` })
          .catch((e) => log(`home bedtime check: could not speak: ${scrub(e)}`))
      }
    }
    await notify({
      category: 'home.bedtime',
      title: `Your ${alarm.time} alarm may not ring`,
      body: problems.join('; '),
      url: `/home/alarms#${alarm.id}`,
      tag: `home-bedtime:${today}`,
      dedupeKey: `home-bedtime:${today}`,
      dedupeUntil: at + 12 * HOUR,
    }).catch((e) => log(`home bedtime push failed: ${e?.message || e}`))
    return { checked: true, ok: false, problems }
  }

  // ---- the tick ---------------------------------------------------------------

  /** Called on the bridge's job tick (every 30 s). */
  async function tick(at = now()) {
    if (!client.configured()) return
    tickNo += 1
    try { await backupCheck(at) } catch (e) { log(`home alarms: backup check failed: ${e?.message || e}`) }
    // A skip for a day already gone is cleared, and HA's condition with it.
    let changed = false
    const today = todayKey(new Date(at), zone())
    for (const a of store.list()) {
      if (a.skipNext && a.skipNext < today) { store.put({ ...a, skipNext: null }); changed = true }
    }
    if (changed) syncQuietly()
    // A sync that failed (HA refused a write) is tried again while HA is there.
    if (client.status().connected && lastSync.ok === false) syncQuietly()
    if (client.status().connected) drainPending(at)
    try { await midRingCheck(at) } catch (e) { log(`home alarms: mid-ring check failed: ${e?.message || e}`) }
    if (client.status().connected) await awayNow()
    try { await integrityCheck(at) } catch (e) { log(`home alarms: integrity check failed: ${e?.message || e}`) }
    try { await bedtimeCheck(at) } catch (e) { log(`home bedtime check failed: ${e?.message || e}`) }
  }

  // ---- the editor's API -------------------------------------------------------------

  const view = (alarm, at = now()) => {
    const next = alarm.enabled ? nextRing([alarm], at, zone(), { awayDays: awayDaysWritten() }) : null
    const { voice, ...spec } = alarm
    return { ...spec, summary: describeAlarm(alarm), nextAt: next ? new Date(next.at).toISOString() : null, backupRinging: backupAlarm === alarm.id && Boolean(ringer?.ringing()), ring: ringOf(alarm.id, at) }
  }

  function list() {
    return {
      alarms: store.list().map((a) => view(a)),
      nextAlarm: nextAlarm(),
      sync: lastSync,
      away: lastAway,
      timeZone: { ha: haTz, totem: tz, note: tzNote() },
      backup: { configured: Boolean(ringer?.configured()), ringing: Boolean(ringer?.ringing()) ? backupAlarm : null },
      // Rings HA reported for alarms Totem no longer has, still going: `dismiss` stops them.
      orphans: [...strays].filter(([id]) => !store.get(id) && liveRing(id)).map(([id, r]) => ({ id, state: r.state, at: new Date(r.at).toISOString() })),
    }
  }

  function get(id) {
    const alarm = store.get(String(id))
    if (!alarm) throw new AlarmError(`No alarm ${String(id).slice(0, 60)}`, { status: 404, code: 'not_found' })
    return view(alarm)
  }

  /** The snapshot's nextAlarm: { id, label, at, timeZone } or null; timeZone is the zone it rings in (HA's). */
  function nextAlarm(at = now()) {
    const next = nextRing(store.list(), at, zone(), { awayDays: awayDaysWritten() })
    if (!next) return null
    const alarm = store.get(next.alarmId)
    return { id: alarm.id, label: alarm.label || describeAlarm(alarm), at: new Date(next.at).toISOString(), timeZone: zone() }
  }

  async function afterWrite() {
    emit({ type: 'alarms', alarms: store.list().map((a) => view(a)), nextAlarm: nextAlarm() })
    try {
      await sync()
      return { synced: true }
    } catch (e) {
      // Kept in the mirror: HA is brought up to date when it is back.
      return { synced: false, error: scrub(e) }
    }
  }

  /** An id whose automation is in HA but not Totem's would overwrite someone else's: refused. */
  async function refuseForeignId(id) {
    if (!client.status().connected) return
    const installed = new Set(store.installed())
    // HA's config, not the entity cache: an automation written a moment ago is not in the cache yet.
    for (const configId of [automationId(id), sunriseId(id)]) {
      if (installed.has(configId)) continue
      if (await haConfig('automation', configId).catch(() => null)) {
        throw new AlarmError(`Home Assistant already has an automation ${configId} that Totem did not make; pick another id`, { status: 409, code: 'exists' })
      }
    }
  }

  /**
   * Whether HA's ring script has a run going now (any alarm's: HA does not say whose), or
   * null when Totem cannot tell (HA out of reach, or its state unreadable).
   */
  async function ringScriptRunning(): Promise<boolean | null> {
    if (!client.status().connected) return null
    const asked = ringSeq
    const state = await client.rest('GET', `/api/states/${RING_ENTITY}`).catch(() => null)
    if (state?.state === 'off') settledSeq = Math.max(settledSeq, asked)
    // HA's script entity is on exactly while a run is going; anything else (unavailable,
    // unknown, no answer) says nothing.
    return state?.state === 'on' ? true : state?.state === 'off' ? false : null
  }

  /**
   * Whether HA rang this alarm within the hour and Totem has not heard the ring end: this
   * process's events, else the ring record kept on disk (so a restart mid-snooze still knows).
   */
  const liveRing = (id, at = now()) => {
    const known = ringOf(id, at)
    if (known) return LIVE.has(known.state)
    const stray = strays.get(id)
    if (stray) return LIVE.has(stray.state) && at - stray.at <= HOUR
    const r = store.get(id) ? store.rings(id) : null
    return Boolean(r?.haRangAt && at - r.haRangAt <= HOUR && !(r.dismissedAt >= r.haRangAt) && r.ringEnded !== r.haRangAt)
  }

  // Every dismiss Totem sends for an alarm being deleted or turned off, a gone alarm, or
  // "stop every ring" is quiet: it ends the run without the morning's dismiss actions.
  // The owner's own "stop" is not: he is getting up. `repeat` marks it as one Totem repeats
  // itself, so its echo from HA is not taken for a new one (the ring script ignores it).
  const sendDismiss = (id?, quiet = true) => client.rest('POST', `/api/events/${EVENTS.command}`, { json: { action: 'dismiss', ...(id ? { alarm_id: id } : { all: true }), ...(quiet ? { quiet: true } : { repeat: true }) } })

  /**
   * Dismiss `id` by name until HA reports that run dismissed, or `dismissConfirmMs` passes.
   * Throws when HA refuses the first send (nothing reached it); `heard` says HA confirmed.
   * Stops early once the ring script is seen `idle`, or `owed()` says the dismiss is no longer
   * wanted. `sent`: the first one already went out. `persist`: a refused first send is only one
   * more to repeat.
   */
  async function dismissUntilHeard(id, { owed = (): boolean => true, quiet = true, sent = false, persist = false, resendMs = dismissResendMs }: { owed?: () => boolean; quiet?: boolean; sent?: boolean; persist?: boolean; resendMs?: number } = {}) {
    let heard = false
    let idle = false
    let wake = () => {}
    const onDismissed = () => { heard = true; wake() }
    const waiting = dismissWaiters.get(id) ?? new Set()
    waiting.add(onDismissed)
    dismissWaiters.set(id, waiting)
    try {
      if (!sent) await sendDismiss(id, quiet).catch((e) => { if (!persist) throw e; log(`home alarm ${id}: dismiss failed, trying again: ${scrub(e)}`) })
      const deadline = Date.now() + dismissConfirmMs
      while (!heard && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.min(resendMs, Math.max(0, deadline - Date.now())))
          timer.unref?.()
          wake = () => { clearTimeout(timer); resolve() }
        })
        if (heard || Date.now() >= deadline || !owed()) break
        // Nothing running at all: the record was stale (the run already ended unheard).
        idle = await ringScriptRunning() === false
        if (idle || heard || Date.now() >= deadline || !owed()) break
        await sendDismiss(id, quiet).catch((e) => log(`home alarm ${id}: dismiss resend failed: ${scrub(e)}`))
      }
    } finally {
      dismissWaiters.get(id)?.delete(onDismissed)
      if (!dismissWaiters.get(id)?.size) dismissWaiters.delete(id)
    }
    return { heard, idle }
  }

  /** Where HA's ring of this alarm stands: 'ringing', 'snoozed' or null (none, or it ended). */
  function ringState(id, at = now()) {
    const heard = heardRings.get(id)
    const r = store.get(id) ? store.rings(id) : null
    const rangAt = r?.haRangAt || 0
    if (heard) {
      // A dismiss still owed was only hoped for on disk (so the backup stays quiet).
      const ended = r && (((r.dismissedAt || 0) >= heard.at && !pendingDismiss.has(id)) || (rangAt && r.ringEnded === rangAt))
      if (!LIVE.has(heard.state) || at - heard.at > HOUR || ended) return null
      // A snooze past its end rings again, even when the event saying so was missed.
      return heard.state === 'snoozed' && heard.until && heard.until <= at ? 'ringing' : heard.state
    }
    // Not heard by this process: the record on disk, from before a restart.
    if (!rangAt || at - rangAt > HOUR || (r.dismissedAt || 0) >= rangAt || r.ringEnded === rangAt) return null
    return (r.snoozedUntil || 0) > at ? 'snoozed' : 'ringing'
  }
  const knownRings = (state) => [...new Set([...heardRings.keys(), ...store.list().map((a) => a.id)])].filter((id) => ringState(id) === state)

  /**
   * What is going off right now, for a spoken "stop". HA's ring script settles it: with no run
   * going, a ring on record is `ended` (HA restarted, or its last event was missed), unless it
   * was heard while HA was being asked. `unknown`: a run is going that Totem never heard start.
   * `active`: something is making noise, rather than asleep on a snooze. `unsure`: HA did not
   * say, so a ring Totem never heard of may be going.
   */
  async function ringing() {
    const asked = ringSeq
    // A slow answer says nothing, rather than hiding a ring Totem already knows of.
    let timer
    const slow = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 800); timer.unref?.() })
    const running = await Promise.race([ringScriptRunning(), slow]).finally(() => clearTimeout(timer))
    const stale = (id) => running === false && (heardRings.get(id)?.seq ?? 0) <= asked
    const known = knownRings('ringing')
    const sounding = known.filter((id) => !stale(id))
    const ended = known.filter(stale)
    // Kept with the script idle: HA restarting in a snooze still owes the ring when it ends.
    const snoozed = knownRings('snoozed')
    const backup = Boolean(ringer?.ringing())
    // A run stays on after its dismissal, giving the sound back or saying good morning: not a ring.
    const finishing = [...heardRings.values()].some((r) => r.state === 'dismissed' && r.seq > settledSeq && now() - r.at <= 2 * MINUTE)
    const unknown = running === true && !sounding.length && !snoozed.length && !finishing
    return { sounding, snoozed, ended, backup, unknown, unsure: running === null, active: backup || unknown || sounding.length > 0 }
  }

  /**
   * Dismiss a run whose alarm Totem does not know, until the ring script is idle. Any ring event
   * meanwhile ends it: a dismissal is this run's, and a ring may be the next alarm's, which an
   * unnamed dismiss must not touch. True: dismissed; 'idle': nothing was running by then; false: neither.
   */
  async function dismissUnnamed(quiet) {
    const deadline = Date.now() + dismissConfirmMs
    const asked = ringSeq
    const over = () => [...heardRings.values()].some((r) => r.seq > asked && r.state === 'dismissed')
    await sendDismiss(null, quiet).catch(() => {})
    while (Date.now() < deadline) {
      await new Promise<void>((resolve) => { setTimeout(resolve, Math.min(dismissResendMs, 1000, Math.max(0, deadline - Date.now()))).unref?.() })
      const running = ringSeq === asked ? await ringScriptRunning() : null
      if (ringSeq !== asked) return over()
      if (running === false) return 'idle'
      if (Date.now() >= deadline || !following) break
      await sendDismiss(null, quiet).catch(() => {})
    }
    return false
  }

  /** End these rings (and the backup's), each repeated until HA confirms it or `dismissConfirmMs` passes. Never throws. */
  async function endRings(ids, { quiet, backup, unknown, owed = (_id): boolean => true }) {
    const stoppedBackup = Boolean(backup && ringer?.ringing()) && ringer.stop()
    const backupId = backup ? backupAlarm : null
    if (backup) backupAlarm = null
    // HA may hold a late run of the alarm the backup rang for: told once, nothing waits on it.
    if (backupId && !ids.includes(backupId)) sendDismiss(backupId, quiet).catch(() => {})
    const stopped = []
    const unconfirmed = []
    let idle = false
    await Promise.all([
      ...ids.map(async (id) => {
        const { heard, idle } = await dismissUntilHeard(id, { quiet, persist: true, owed: () => owed(id), resendMs: Math.min(dismissResendMs, 1000) })
          .catch((e) => { log(`home alarm ${id}: dismiss failed: ${scrub(e)}`); return { heard: false, idle: false } })
        if (!heard && !idle) { unconfirmed.push(id); return }
        stopped.push(id)
        if (!heard) ringOver(id)
      }),
      ...(unknown ? [dismissUnnamed(quiet).catch(() => false).then((ok) => { idle = ok === 'idle'; (ok ? stopped : unconfirmed).push('unknown') })] : []),
    ])
    return { stopped, unconfirmed, stoppedBackup, idle }
  }

  /** A ring that ended with no word from HA: recorded, so nothing makes it up later. */
  function ringOver(id) {
    hear(id, 'dismissed')
    settledSeq = ringSeq
    strays.delete(id)
    if (!store.get(id)) return
    store.setRings(id, { dismissedAt: now() })
    emit({ type: 'alarm', alarm: { id, state: 'dismissed', at: new Date(now()).toISOString(), snoozes: 0 } })
  }

  /**
   * The owner says "stop": end what is ringing, as getting up (its dismiss actions run).
   * `snoozed` ends rings asleep on a snooze too; `ids` keeps it to these alarms' rings, when he named one.
   * `ok` only once HA confirms every one.
   */
  async function stopRinging({ snoozed = false, ids: only = null }: { snoozed?: boolean; ids?: string[] | null } = {}, ctx = {}) {
    const going = await ringing()
    if (only) Object.assign(going, { backup: going.backup && only.includes(backupAlarm), unknown: false, unsure: false })
    const ids = [...going.sounding, ...(snoozed ? going.snoozed : [])].filter((id) => !only || only.includes(id))
    const unknown = going.unknown || (going.unsure && !ids.length && !going.backup)
    if (!ids.length && !going.backup && !unknown) return { ok: true, none: true, stopped: [], unconfirmed: [], stoppedBackup: false }
    const { idle, ...ended } = await endRings(ids, { quiet: false, backup: going.backup, unknown })
    // Tried only because HA had not said, and nothing was ringing: no alarm was stopped.
    if (idle && !going.unknown) return { ok: true, none: true, ...ended, stopped: [] }
    record('home.alarm.dismiss', ids.join(',') || 'all', ended, ctx)
    return { ok: !ended.unconfirmed.length, ...ended }
  }

  /**
   * Cancel alarms by voice: `ids`, or null for every one. A spoken one-off is deleted; any
   * other alarm is turned off and kept, so a misheard word never loses a schedule. What of
   * them is ringing or snoozed ends quietly, and one HA dropped is not made up by the backup.
   * HA is brought in line in the same pass: `synced` false means they may still ring, and a ring
   * HA has not confirmed ended is in `unconfirmed`. Its dismiss is owed from the start, so an
   * alarm turned on again meanwhile drops the debt and keeps its next ring.
   */
  async function cancel(ids, { signal, began = () => {} }: { signal?: AbortSignal; began?: (name: string) => void } = {}, ctx = {}) {
    const wanted = (id) => !ids || ids.includes(id)
    const going = await ringing()
    signal?.throwIfAborted()
    const picks = store.list().filter((a) => a.enabled && wanted(a.id))
    const live = [...going.sounding, ...going.snoozed].filter(wanted)
    for (const id of going.ended.filter(wanted)) ringOver(id)
    // Automations Totem put in HA for these and has not yet seen gone. With no ids to go by, any but
    // those of alarms that are on, which are newer than this cancel.
    const of = (c, id) => c === automationId(id) || c === sunriseId(id)
    const inHa = () => store.installed().some((c) => (ids?.length ? ids.some((id) => of(c, id)) : !store.list().some((a) => a.enabled && of(c, a.id))))
    const backup = going.backup && (!ids || ids.includes(backupAlarm))
    const unknown = going.unknown && !ids
    const isSpokenOnce = (a) => Boolean(a.date && a.voice && !a.voice.edited)
    const deleted = picks.filter(isSpokenOnce).map((a) => view(a))
    const off = picks.filter((a) => !isSpokenOnce(a)).map((a) => view(a))
    // HA there but slow to say: a ring Totem never heard of may be going, so a stop is tried too.
    const lost = unknown || (going.unsure && client.status().connected && !ids && !live.length && !backup)
    const none = !picks.length && !live.length && !backup && !lost
    // Nothing left to cancel here, but an earlier cancel may not have reached HA: tried again.
    if (none) {
      const clear = !inHa() || ((await afterWrite()).synced && !inHa())
      return { none, synced: clear && !going.unsure, deleted, off, stopped: [], unconfirmed: [], stoppedBackup: false, timeZone: zone() }
    }
    began('cancel_alarms')
    store.cancelMany(deleted.map((a) => a.id), picks.filter((a) => !isSpokenOnce(a))
      .map((a) => ({ ...a, enabled: false, ...(a.voice && { voice: { ...a.voice, edited: true, spentAt: undefined } }) })), now())
    for (const a of deleted) {
      lastRing.delete(a.id)
      record('home.alarm.delete', a.id, { summary: a.summary, reason: 'cancelled' }, ctx)
    }
    for (const a of off) record('home.alarm.set', a.id, { created: false, summary: a.summary, enabled: false, reason: 'cancelled' }, ctx)
    for (const id of live) owe(id)
    const debts = new Map(live.map((id) => [id, pendingDismiss.get(id)]))
    const owed = (id) => pendingDismiss.get(id) === debts.get(id)
    // Held here, so a tick's drain cannot drop a debt this is still settling.
    for (const debt of debts.values()) draining.add(debt)
    const [{ idle, ...ended }, wrote] = await Promise.all([endRings(live, { quiet: true, backup, unknown: lost, owed }), afterWrite()])
      .finally(() => { for (const debt of debts.values()) draining.delete(debt) })
    const synced = wrote.synced && !inHa()
    // Tried on a guess, with nothing set and no ring heard to end: nothing was canceled.
    const guessed = lost && !unknown && !picks.length && (idle || Boolean(ended.unconfirmed.length))
    if (live.length || backup || lost) record('home.alarm.dismiss', live.join(',') || 'all', ended, ctx)
    for (const id of live.filter(owed)) {
      if (ended.stopped.includes(id)) pendingDismiss.delete(id)
      else if (store.get(id)) store.setRings(id, { dismissedAt: now() })
    }
    // One that went off between the change here and HA hearing of it.
    const late = picks.map((a) => a.id).filter((id) => !live.includes(id) && !store.get(id)?.enabled && ringState(id) === 'ringing')
    for (const id of late) {
      owe(id)
      if (store.get(id)) store.setRings(id, { dismissedAt: now() })
    }
    if (late.length) drainPending()
    if (guessed) return { none: true, synced: synced && idle, deleted, off, ...ended, stopped: [], timeZone: zone() }
    return { none, synced, deleted, off, ...ended, unconfirmed: [...ended.unconfirmed, ...late], timeZone: zone() }
  }

  /**
   * Send the dismisses owed since HA was out of reach. One for a ring Totem heard repeats
   * until HA confirms it or the ring script is seen idle, and is tried again on each tick
   * until then, for at most an hour (a ring loop's length).
   */
  function drainPending(at = now()) {
    for (const [id, entry] of pendingDismiss) {
      if (at - entry.at > HOUR) { pendingDismiss.delete(id); continue }
      // Keyed by entry: a drain for a replaced entry winds down on its own and never
      // holds back the new one's.
      if (draining.has(entry)) continue
      draining.add(entry)
      const owed = () => pendingDismiss.get(id) === entry
      dismissUntilHeard(id, { owed })
        .then(async ({ heard }) => { if ((heard || await ringScriptRunning() === false) && owed()) pendingDismiss.delete(id) })
        .catch((e) => log(`home alarm ${id}: dismiss on reconnect failed: ${scrub(e)}`))
        .finally(() => draining.delete(entry))
    }
  }

  /**
   * Before an alarm is deleted or turned off: end its ring, so HA's ring script never wakes
   * from a snooze to ring an alarm Totem no longer has (a run keeps its own state; nothing
   * Totem removes from HA reaches it). A backup ring is stopped here. A ring Totem heard is
   * dismissed by name until HA confirms it; the delete or turn-off is refused when HA does
   * not take the dismiss, or never confirms it while the ring script runs or its state cannot
   * be read. HA out of reach, before or during that, the change goes ahead and the dismiss
   * is owed until HA is back and confirms it (`drainPending`). With no ring on record, a
   * delete sends one dismiss whenever the ring script runs (HA does not say whose run: one
   * for an alarm with no run is a no-op), and is refused only if HA does not take it.
   */
  async function endRingBefore(id, verb, { evenIfUnheard = false } = {}): Promise<{ dismissed: boolean; confirmed?: boolean; pending?: boolean; stoppedBackup: boolean }> {
    const stopBackup = () => {
      if (backupAlarm !== id) return false
      const stopped = Boolean(ringer?.ringing()) && ringer.stop()
      backupAlarm = null
      return stopped
    }
    const refuse = (why) => new HomeError(`It is still ringing and ${why}, so it was not ${verb}. Dismiss it first.`, { status: 502, code: 'not_sent' })
    // HA out of reach (restarting kills its runs anyway): the change goes ahead and the
    // dismiss is owed once Totem is back. The caller queues it (`owe`) only once its change
    // is committed, so a refused change leaves nothing behind.
    const later = () => ({ dismissed: false, pending: true, stoppedBackup: stopBackup() })
    const live = liveRing(id)
    if (live && !client.status().connected) return later()
    if (live) {
      const { heard } = await dismissUntilHeard(id).catch((e) => { throw refuse(`Home Assistant did not take the dismiss (${scrub(e)})`) })
      if (!heard) {
        const running = await ringScriptRunning()
        if (running === null && !client.status().connected) return later()
        if (running !== false) throw refuse('Home Assistant has not confirmed the dismiss')
      }
      strays.delete(id)
      return { dismissed: true, confirmed: heard, stoppedBackup: stopBackup() }
    }
    if (!evenIfUnheard || await ringScriptRunning() !== true) return { dismissed: false, stoppedBackup: stopBackup() }
    try { await sendDismiss(id) } catch (e) { throw refuse(`Home Assistant did not take the dismiss (${scrub(e)})`) }
    return { dismissed: true, confirmed: false, stoppedBackup: stopBackup() }
  }

  const owe = (id) => { pendingDismiss.set(id, { at: now() }) }

  /** Create (no id, or an id not stored) or edit an alarm. */
  async function set(input, ctx = {}) {
    const id = typeof input?.id === 'string' ? input.id : null
    const previous = id ? store.get(id) : null
    let alarm
    try {
      alarm = normalizeAlarm(input, { previous, now: new Date(now()), tz: zone() })
      if (!previous) await refuseForeignId(alarm.id)
      if (!previous && store.list().length >= MAX_ALARMS) throw new AlarmError(`at most ${MAX_ALARMS} alarms`)
    } catch (e) {
      if (e instanceof AlarmError) record('home.alarm.set', String(id || 'new').slice(0, 60), { refused: e.code }, ctx, { status: 'denied', error: e.message })
      throw e
    }
    if (alarm.voice) alarm.voice = { ...alarm.voice, edited: true, spentAt: undefined }
    // Turned off while it rings or sleeps on a snooze: that ring ends too.
    const ended = previous?.enabled && !alarm.enabled ? await endRingBefore(alarm.id, 'turned off') : null
    if (ended && JSON.stringify(store.get(alarm.id)) !== JSON.stringify(previous)) {
      throw new AlarmError('the alarm changed while its ring was being dismissed; try again', { status: 409, code: 'changed' })
    }
    store.put(alarm)
    // An alarm on again (or made again under the id) is owed no dismiss: its next ring is real.
    if (alarm.enabled) pendingDismiss.delete(alarm.id)
    else if (ended?.pending) owe(alarm.id)
    if (ended?.dismissed || ended?.stoppedBackup || ended?.pending) {
      // Recorded here too: a backup ring or a pending dismiss has no HA event to report it,
      // and the mid-ring check must not ring an alarm the owner turned off.
      store.setRings(alarm.id, { dismissedAt: now() })
      emit({ type: 'alarm', alarm: { id: alarm.id, state: 'dismissed', at: new Date(now()).toISOString(), snoozes: 0 } })
    }
    // Rings before this moment were never owed: the backup does not make them up. Only an
    // edit that changes when it rings re-arms it; a new label does not.
    const timing = (x) => JSON.stringify([x?.time, x?.days, x?.date, x?.enabled, x?.skipNext, x?.skipAway])
    if (!previous || timing(previous) !== timing(alarm)) store.setRings(alarm.id, { armedAt: now() })
    record('home.alarm.set', alarm.id, { created: !previous, summary: describeAlarm(alarm), enabled: alarm.enabled, ...(ended?.dismissed || ended?.stoppedBackup || ended?.pending ? { endedRing: ended } : {}) }, ctx)
    return { alarm: view(alarm), created: !previous, ...(await afterWrite()) }
  }

  function commitVoiceAlarms(checked, began, ctx) {
    const { alarms, fresh, spent } = planVoiceAlarms(checked, store.list(), now(), zone())
    began('set_alarm')
    if (fresh.length) store.addMany(fresh, now(), spent.map((a) => a.id))
    for (const alarm of spent) {
      lastRing.delete(alarm.id)
      record('home.alarm.delete', alarm.id, { summary: describeAlarm(alarm), reason: 'spent' }, ctx)
    }
    for (const alarm of fresh) {
      record('home.alarm.set', alarm.id, { created: true, summary: describeAlarm(alarm), enabled: true }, ctx)
    }
    return alarms
  }

  /** A voice turn can name several times or retry the same request. */
  async function setVoice(requests, { satellite, signal, began }, ctx) {
    let alarms
    try {
      const start = now()
      if (!haTz) await readHaZone()
      const targets = await service.alarmTargets(satellite)
      if (!haTz || !targets?.satellite || !client.status().connected) throw new AlarmError('The voice speaker is unavailable.')
      const checked = requests.map((item) => normalizeVoiceAlarm(item, targets, start, haTz))
      await Promise.all(checked.map((a) => refuseForeignId(a.id)))
      signal?.throwIfAborted()
      alarms = commitVoiceAlarms(checked, began, ctx)
    } catch (e) {
      if (e instanceof AlarmError) record('home.alarm.set', 'new', { refused: e.code }, ctx, { status: 'denied', error: e.message })
      throw e
    }
    const { synced } = await afterWrite()
    const ready = synced && alarms.every((a) => {
      const current = store.get(a.id)
      return current?.enabled && voiceKey(current) === voiceKey(a) && (!a.date || (a.voice.at ?? instantOn(a.date, a.time, zone())) > now())
        && !lastSync.conflicts?.includes(automationId(a.id))
    })
    return { alarms: alarms.map((a) => view(a)), synced: ready, timeZone: zone() }
  }

  async function remove(id, ctx = {}) {
    const alarm = store.get(String(id))
    if (!alarm) throw new AlarmError(`No alarm ${String(id).slice(0, 60)}`, { status: 404, code: 'not_found' })
    const ended = await endRingBefore(alarm.id, 'deleted', { evenIfUnheard: true })
    if (!store.get(alarm.id)) {
      // A concurrent delete got there first; a dismiss this one owes is still owed.
      if (ended.pending) owe(alarm.id)
      return { ok: true, id: alarm.id, ringDismissed: ended.dismissed, synced: lastSync.ok === true }
    }
    store.remove(alarm.id)
    lastRing.delete(alarm.id)
    if (ended.pending) owe(alarm.id)
    record('home.alarm.delete', alarm.id, { summary: describeAlarm(alarm), ...(ended.dismissed || ended.stoppedBackup || ended.pending ? { endedRing: ended } : {}) }, ctx)
    return { ok: true, id: alarm.id, ringDismissed: ended.dismissed, ...(await afterWrite()) }
  }

  /** Skip (or un-skip) the next ring only. */
  async function skipNext(id, { skip = true } = {}, ctx = {}) {
    const alarm = store.get(String(id))
    if (!alarm) throw new AlarmError(`No alarm ${String(id).slice(0, 60)}`, { status: 404, code: 'not_found' })
    const day = skip ? nextRing([{ ...alarm, skipNext: null }], now(), zone(), { awayDays: awayDaysWritten() })?.dayKey ?? null : null
    if (skip && !day) throw new AlarmError('this alarm has no ring coming up to skip')
    const next = { ...alarm, skipNext: day }
    if (next.voice) next.voice = { ...next.voice, edited: true, spentAt: undefined }
    store.put(next)
    store.setRings(alarm.id, { armedAt: now() })
    record('home.alarm.skip_next', alarm.id, { day }, ctx)
    return { alarm: view(next), ...(await afterWrite()) }
  }

  /**
   * Snooze or dismiss: sent to HA's ring script as an event; a backup ring is stopped here.
   * A dismiss also takes the id of an alarm that is gone while HA still rings it (a stray
   * Totem heard, or any run of the ring script going), so such a ring can always be stopped.
   */
  async function command(id, action, ctx = {}) {
    const key = String(id ?? '')
    const heard = !store.get(key) && (liveRing(key) || backupAlarm === key)
    const alarm = store.get(key) || (action === 'dismiss' && ALARM_ID.test(key) && (heard || await ringScriptRunning() === true) ? { id: key, gone: true } : null)
    if (!alarm) throw new AlarmError(`No alarm ${key.slice(0, 60)}`, { status: 404, code: 'not_found' })
    let stoppedBackup = false
    if (backupAlarm === alarm.id && ringer?.ringing()) {
      // The backup has no snooze of its own: either stops it.
      stoppedBackup = ringer.stop()
      backupAlarm = null
    }
    let sent = false
    let error = null
    try {
      await client.rest('POST', `/api/events/${EVENTS.command}`, { json: alarm.gone ? { action, alarm_id: alarm.id, quiet: true } : { action, alarm_id: alarm.id } })
      sent = true
    } catch (e) {
      error = scrub(e)
    }
    if (!sent && !stoppedBackup) throw new HomeError(`Home Assistant did not take the ${action}: ${error}`, { status: 502, code: 'not_sent' })
    if (alarm.gone) {
      if (sent) strays.delete(alarm.id)
      record(`home.alarm.${action}`, alarm.id, { sentToHa: sent, stoppedBackup, deleted: true, heard }, ctx)
      return { ok: true, id: alarm.id, action, sentToHa: sent, stoppedBackup, deleted: true, heard }
    }
    record(`home.alarm.${action}`, alarm.id, { sentToHa: sent, stoppedBackup }, ctx)
    emit({ type: 'alarm', alarm: { id: alarm.id, state: action === 'snooze' ? 'snoozed' : 'dismissed', at: new Date(now()).toISOString(), snoozes: 0 } })
    return { ok: true, id: alarm.id, action, sentToHa: sent, stoppedBackup }
  }

  /**
   * Stop every ring: the backup, each alarm Totem heard ringing or snoozed within the hour
   * (deleted ones included) by name until HA confirms it, then one unnamed dismiss, which the
   * ring script takes for whatever is sounding and, when it is the only run, for one asleep
   * on a snooze. `ok` is false while a ring Totem heard is not confirmed dismissed.
   */
  async function dismissAll(ctx = {}) {
    const at = now()
    let stoppedBackup = false
    if (ringer?.ringing()) { stoppedBackup = ringer.stop(); backupAlarm = null }
    // A stored alarm's ring is read from disk too, so one heard before a restart is confirmed.
    const ids = [...new Set([...lastRing.keys(), ...strays.keys(), ...store.list().map((a) => a.id)])].filter((id) => liveRing(id, at))
    let error = null
    const outcomes = await Promise.all(ids.map((id) => dismissUntilHeard(id).then(({ heard }) => heard, (e) => { error = scrub(e); return null })))
    const dismissed = ids.filter((_, i) => outcomes[i] === true)
    const unconfirmed = ids.filter((_, i) => outcomes[i] !== true)
    for (const id of dismissed) strays.delete(id)
    // A run Totem never heard (it restarted) may be asleep on a snooze beside another run,
    // where an unnamed dismiss does not reach it: each stored alarm is named once too.
    // Skipped with HA out of reach: each send would only wait out its own timeout.
    if (client.status().connected && await ringScriptRunning() !== false) {
      await Promise.all(store.list().filter((a) => !ids.includes(a.id)).map((a) => sendDismiss(a.id).catch((e) => { error = scrub(e) })))
    }
    const unnamed = await sendDismiss().then(() => true, (e) => { error = scrub(e); return false })
    const sent = unnamed || outcomes.some((o) => o !== null)
    if (!sent && !stoppedBackup) throw new HomeError(`Home Assistant did not take the dismiss: ${error}`, { status: 502, code: 'not_sent' })
    record('home.alarm.dismiss_all', 'all', { dismissed, unconfirmed, unnamed, stoppedBackup }, ctx)
    for (const id of dismissed) if (store.get(id)) emit({ type: 'alarm', alarm: { id, state: 'dismissed', at: new Date(at).toISOString(), snoozes: 0 } })
    return { ok: unconfirmed.length === 0, dismissed, unconfirmed, sentToHa: sent, stoppedBackup }
  }

  return {
    start, stop, sync, tick, list, get, set, setVoice, remove, skipNext, nextAlarm, testBackup,
    snooze: (id, ctx) => command(id, 'snooze', ctx),
    dismiss: (id, ctx) => command(id, 'dismiss', ctx),
    dismissAll, ringing, stopRinging, cancel,
    bedtimeCheck, integrityCheck, awayValue,
    onEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    status: () => ({ sync: lastSync, timeZone: zone(), following: following && client.status().connected }),
  }
}
