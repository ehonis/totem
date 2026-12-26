// The Home tab's pure logic: folding /api/home/events into one view of the house,
// optimistic changes that put themselves back, and what a light or a room offers.
// No React and no fetch here, so the tests drive it directly.
import type { AlarmRing, AlarmSummary, HomeAutomation, HomeEntity, HomeEvent, HomeHealth, HomeMedia, HomeSnapshot } from './types'

/**
 * What the tab draws: the snapshot once it has come, and health, which can come first.
 * `rings`: each alarm's last ring event heard on this stream; `alarmsChanged` counts
 * the alarm edits heard, so the alarms screen knows to read the list again.
 */
export type HomeState = { snapshot: HomeSnapshot | null; health: HomeHealth | null; rings?: Record<string, AlarmRing>; alarmsChanged?: number }

export const EMPTY_STATE: HomeState = { snapshot: null, health: null }

const RING_STATES = ['ringing', 'snoozed', 'dismissed', 'backup', 'missed']

const replaceById = <T extends { id: string }>(list: T[], item: T, removed = false): T[] => {
  const at = list.findIndex((x) => x.id === item.id)
  if (removed) return at < 0 ? list : list.filter((_, i) => i !== at)
  if (at < 0) return [...list, item]
  const next = list.slice()
  next[at] = item
  return next
}

/** Fold one event from /api/home/events into the state. */
export function applyHomeEvent(state: HomeState, event: HomeEvent): HomeState {
  if (event.type === 'snapshot') return { ...state, snapshot: event.data, health: event.data.health }
  if (event.type === 'alarm') {
    const ring = event.data?.alarm
    if (!ring || typeof ring.id !== 'string' || !RING_STATES.includes(ring.state) || typeof ring.at !== 'string') return state
    return { ...state, rings: { ...state.rings, [ring.id]: { id: ring.id, state: ring.state, at: ring.at, snoozes: Number(ring.snoozes) || 0 } } }
  }
  if (event.type === 'alarms') {
    const snap = state.snapshot
    const nextAlarm = event.data?.nextAlarm ?? null
    return { ...state, snapshot: snap ? { ...snap, nextAlarm } : snap, alarmsChanged: (state.alarmsChanged ?? 0) + 1 }
  }
  if (event.type === 'health') {
    return { ...state, snapshot: state.snapshot ? { ...state.snapshot, health: event.data } : null, health: event.data }
  }
  const snap = state.snapshot
  if (!snap) return state // deltas before the first snapshot have nothing to land on
  const { entity, removed, media, scene, automation } = event.data
  const next: HomeSnapshot = { ...snap, entities: replaceById(snap.entities, entity, removed) }
  if (media || (removed && entity.domain === 'media_player')) next.media = replaceById(snap.media, media ?? { id: entity.id } as HomeMedia, removed)
  if (scene || (removed && entity.domain === 'scene')) next.scenes = replaceById(snap.scenes, scene ?? { id: entity.id, name: '', areaId: null }, removed)
  if (automation) next.automations = replaceById(snap.automations, automation, removed)
  else if (removed && entity.domain === 'automation') next.automations = snap.automations.filter((a) => a.entityId !== entity.id)
  return { ...state, snapshot: next }
}

/** Entities a service call answered with, laid over the snapshot. */
export function mergeChanged(state: HomeState, changed: HomeEntity[]): HomeState {
  if (!state.snapshot || !changed?.length) return state
  let entities = state.snapshot.entities
  for (const e of changed) entities = replaceById(entities, e)
  return { ...state, snapshot: { ...state.snapshot, entities } }
}

/**
 * An optimistic change and how to take it back. `next` shows the change at once;
 * `putBack(current, confirmed)` restores the item only while it is still the one this
 * change made: if a live event replaced it meanwhile, that event is the truth and
 * stays. It restores the item as HA last confirmed it (`confirmed`: the state folded
 * from events and call answers only), so a second quick change that also fails does
 * not put back the first one's unconfirmed value.
 */
export type Optimistic = { next: HomeState; putBack: (current: HomeState, confirmed?: HomeState) => HomeState }

function optimisticItem<K extends 'entities' | 'media' | 'automations'>(
  state: HomeState, key: K, id: string, patch: (item: HomeSnapshot[K][number]) => HomeSnapshot[K][number],
): Optimistic {
  const snap = state.snapshot
  const list = (snap?.[key] ?? []) as HomeSnapshot[K][number][]
  const before = list.find((x) => x.id === id)
  if (!snap || !before) return { next: state, putBack: (s) => s }
  const after = patch(before)
  const next = { ...state, snapshot: { ...snap, [key]: replaceById(list, after) } }
  return {
    next,
    putBack: (current, confirmed) => {
      const cur = current.snapshot
      const now = (cur?.[key] ?? []) as HomeSnapshot[K][number][]
      if (!cur || now.find((x) => x.id === id) !== after) return current
      const known = ((confirmed?.snapshot?.[key] ?? []) as HomeSnapshot[K][number][]).find((x) => x.id === id) ?? before
      return { ...current, snapshot: { ...cur, [key]: replaceById(now, known) } }
    },
  }
}

export const optimisticEntity = (state: HomeState, id: string, patch: Partial<HomeEntity> & { attrs?: Record<string, unknown> }) =>
  optimisticItem(state, 'entities', id, (e) => ({ ...e, ...patch, attrs: { ...e.attrs, ...(patch.attrs || {}) } }))
export const optimisticMedia = (state: HomeState, id: string, patch: Partial<HomeMedia>) =>
  optimisticItem(state, 'media', id, (m) => ({ ...m, ...patch }))
export const optimisticAutomation = (state: HomeState, id: string, patch: Partial<HomeAutomation>) =>
  optimisticItem(state, 'automations', id, (a) => ({ ...a, ...patch }))

/** An automation's enabled state as a call's answer gave it; nothing changes when the answer does not say. */
export function confirmAutomation(state: HomeState, id: string, result: unknown): HomeState {
  const enabled = (result as { enabled?: unknown } | null)?.enabled
  const snap = state.snapshot
  const a = snap?.automations.find((x) => x.id === id)
  if (!snap || !a || typeof enabled !== 'boolean' || a.enabled === enabled) return state
  return { ...state, snapshot: { ...snap, automations: replaceById(snap.automations, { ...a, enabled }) } }
}

/** Run `optimistic` together: one change that spans a few items (a media player and its entity). */
export function combine(state: HomeState, ...steps: ((s: HomeState) => Optimistic)[]): Optimistic {
  let cur = state
  const backs: Optimistic['putBack'][] = []
  for (const step of steps) {
    const o = step(cur)
    cur = o.next
    backs.push(o.putBack)
  }
  return { next: cur, putBack: (s, confirmed) => backs.reduceRight((acc, back) => back(acc, confirmed), s) }
}

// ---- what things offer ----

const COLOR_MODES = ['hs', 'xy', 'rgb', 'rgbw', 'rgbww']
const modes = (e: HomeEntity) => (Array.isArray(e.attrs.supported_color_modes) ? e.attrs.supported_color_modes as string[] : [])

export const isOn = (e: Pick<HomeEntity, 'state'>) => e.state === 'on'
export const supportsBrightness = (e: HomeEntity) => e.domain === 'light' && modes(e).some((m) => m !== 'onoff')
export const supportsColorTemp = (e: HomeEntity) => e.domain === 'light' && modes(e).includes('color_temp')
export const supportsColor = (e: HomeEntity) => e.domain === 'light' && modes(e).some((m) => COLOR_MODES.includes(m))

/** Brightness as a percentage, 1–100, or null when the light is off or does not say. */
export function brightnessPct(e: HomeEntity): number | null {
  const b = e.attrs.brightness
  if (!isOn(e) || typeof b !== 'number') return null
  return Math.max(1, Math.round((b / 255) * 100))
}

export function kelvinRange(e: HomeEntity): [number, number] {
  const lo = typeof e.attrs.min_color_temp_kelvin === 'number' ? e.attrs.min_color_temp_kelvin : 2000
  const hi = typeof e.attrs.max_color_temp_kelvin === 'number' ? e.attrs.max_color_temp_kelvin : 6500
  return [lo, Math.max(lo + 1, hi)]
}

/**
 * Things the room screen offers a switch for. Every one must be a domain whose
 * turn_on/turn_off the bridge's control allowlist takes (home/allowlist.ts SERVICES);
 * `fan` is not, so a fan is not offered.
 */
export const SWITCHABLE = ['light', 'switch', 'input_boolean']

// A voice satellite's own switches, as ESPHome's Voice firmware names them.
const VOICE_SWITCH = /[_ ](?:mute|mic(?:rophone)?[_ ]mute|wake[_ ](?:word[_ ])?sound)$/i
const objectOf = (id: string) => id.slice(id.indexOf('.') + 1)

/**
 * The mute and wake-sound switches of the voice satellites in the snapshot. They run the
 * microphone, not the room, so they are no part of its lights. Matched by the satellite's
 * own name (entity id or friendly name) in front of the switch's: a plug that only ends
 * in "mute", or one named after the satellite's room, stays a plug.
 */
export function voiceSwitches(entities: HomeEntity[]): Set<string> {
  const satellites = entities.filter((e) => e.domain === 'assist_satellite')
  const ids = new Set(satellites.map((e) => objectOf(e.id).replace(/_assist_satellite$/, '')))
  const names = new Set(satellites.map((e) => e.name.replace(/ assist satellite$/i, '').toLowerCase()))
  return new Set(entities.filter((e) => e.domain === 'switch' && (
    (VOICE_SWITCH.test(objectOf(e.id)) && ids.has(objectOf(e.id).replace(VOICE_SWITCH, '')))
    || (VOICE_SWITCH.test(e.name) && names.has(e.name.replace(VOICE_SWITCH, '').toLowerCase()))
  )).map((e) => e.id))
}

/** What the room's list switches: lights, plugs and helpers, less Totem's own helpers and a satellite's switches. */
function roomSwitches(snap: HomeSnapshot): HomeEntity[] {
  const voice = voiceSwitches(snap.entities)
  return snap.entities.filter((e) => SWITCHABLE.includes(e.domain) && !e.id.startsWith('input_boolean.totem_') && !voice.has(e.id))
}

/** Totem's own alarms: listed here, edited in the alarm editor, never in this one. */
export const isAlarmAutomation = (a: Pick<HomeAutomation, 'id' | 'entityId'>) =>
  a.id.startsWith('totem_alarm_') || a.entityId.startsWith('automation.totem_alarm_')

export type Room = { id: string | null; name: string }

/** The rooms to pick from: every area HA has, and "Elsewhere" when something has none. */
export function roomsOf(snap: HomeSnapshot): Room[] {
  const rooms: Room[] = snap.areas.map((a) => ({ id: a.id, name: a.name }))
  const stray = roomSwitches(snap).some((e) => !e.areaId) || snap.scenes.some((s) => !s.areaId)
  if (stray || !rooms.length) rooms.push({ id: null, name: rooms.length ? 'Elsewhere' : 'Everything' })
  return rooms
}

/** Where the tab opens: the room picked last, else the one with the most lights. */
export function defaultRoom(snap: HomeSnapshot, remembered: string | null | undefined): string | null {
  const rooms = roomsOf(snap)
  if (remembered !== undefined && rooms.some((r) => (r.id ?? '') === (remembered ?? ''))) return remembered ?? null
  const switches = roomSwitches(snap)
  let best: Room = rooms[0]
  let most = -1
  for (const r of rooms) {
    const n = switches.filter((e) => e.areaId === r.id).length
    if (n > most) { most = n; best = r }
  }
  return best?.id ?? null
}

/** A speaker and what to call it here: its name, with its room when another here has the same one. */
export type RoomSpeaker = { media: HomeMedia; name: string }

export type RoomView = {
  lights: HomeEntity[]
  scenes: HomeSnapshot['scenes']
  /** The speakers Home Assistant can reach. */
  speakers: RoomSpeaker[]
  /** The ones it cannot, which take one row together. */
  offline: RoomSpeaker[]
  climate: HomeEntity[]
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)

/**
 * Names for the speakers shown together. Two with one name each say their room ("Kitchen
 * speaker · Hall", "Kitchen speaker · No room"); two in the same room are numbered.
 */
function speakerNames(media: HomeMedia[], roomOf: (id: string) => string | null): RoomSpeaker[] {
  // Spaces nobody can see never tell two names apart.
  const tidy = (name: string) => name.trim().replace(/\s+/g, ' ')
  const key = (name: string) => tidy(name).toLowerCase()
  const count = (names: string[]) => names.reduce((m, n) => m.set(key(n), (m.get(key(n)) ?? 0) + 1), new Map<string, number>())
  const same = count(media.map((m) => m.name))
  const placed = media.map((m) => ({ media: m, name: (same.get(key(m.name)) ?? 0) > 1 ? `${tidy(m.name)} · ${tidy(roomOf(m.id) ?? 'No room')}` : tidy(m.name) }))
  const still = count(placed.map((p) => p.name))
  return placed.map((p) => {
    if ((still.get(key(p.name)) ?? 0) < 2) return p
    // By entity id, so a number stays with its speaker whatever order they come in.
    const twins = placed.filter((o) => key(o.name) === key(p.name)).map((o) => o.media.id).sort()
    return { ...p, name: `${p.name} ${twins.indexOf(p.media.id) + 1}` }
  })
}

/** What a room holds. Speakers with no area are shown in every room: there is usually one. */
export function roomView(snap: HomeSnapshot, room: string | null): RoomView {
  const inRoom = (areaId: string | null) => areaId === room
  const entityArea = new Map(snap.entities.map((e) => [e.id, e.areaId]))
  const lights = roomSwitches(snap).filter((e) => inRoom(e.areaId))
    .sort((a, b) => (a.domain === b.domain ? 0 : a.domain === 'light' ? -1 : b.domain === 'light' ? 1 : 0) || byName(a, b))
  const scenes = snap.scenes.filter((s) => inRoom(s.areaId)).sort(byName)
  const media = snap.media.filter((m) => {
    const area = entityArea.get(m.id) ?? null
    return area === null || inRoom(area)
  })
  const climate = snap.entities.filter((e) => inRoom(e.areaId) && e.domain === 'sensor'
    && (e.attrs.device_class === 'temperature' || e.attrs.device_class === 'humidity') && e.available)
  const areaName = new Map(snap.areas.map((a) => [a.id, a.name]))
  const named = speakerNames(media, (id) => areaName.get(entityArea.get(id) ?? '') ?? null)
  const offline = named.filter((s) => s.media.state === 'unavailable')
  return { lights, scenes, speakers: named.filter((s) => s.media.state !== 'unavailable'), offline, climate }
}

// ---- now playing ----

/** The brown-noise loop the alarm engine rings with (home/alarms, DEFAULT_BROWN_MEDIA). */
export const BROWN_NOISE_MEDIA = 'media-source://media_source/local/brown-noise/brown-noise-loop.flac'

/**
 * The media_player calls that start the loop on a speaker, in order: the file (replacing
 * a queue, so nothing queued after it, a Spotify track, plays when it ends), then repeat
 * one where the player can, as totem-home's brown-noise script does.
 */
export function brownNoiseCalls(m: HomeMedia): { service: string; data: Record<string, unknown> }[] {
  return [
    { service: 'play_media', data: { media_content_id: BROWN_NOISE_MEDIA, media_content_type: 'music', ...(m.canEnqueue ? { enqueue: 'replace' } : {}) } },
    ...(m.canRepeat ? [{ service: 'repeat_set', data: { repeat: 'one' } }] : []),
  ]
}

export const isPlaying = (m: HomeMedia) => m.state === 'playing' || m.state === 'buffering'
export const isActive = (m: HomeMedia) => isPlaying(m) || m.state === 'paused'

/** "Spotify", "Brown noise", … for what a speaker is playing; null when it is not. */
export function sourceLabel(m: HomeMedia): string | null {
  if (!isActive(m)) return null
  // Spotify first: a streamed "Brown Noise" track is Spotify, not the loop.
  if (m.source === 'spotify') return 'Spotify'
  if (/brown.?noise/i.test(`${m.title ?? ''}`)) return 'Brown noise'
  if (m.source === 'local') return 'From Home Assistant'
  return 'Playing'
}

// ---- words ----

/** The calendar day an instant falls on in `tz` (the device's own zone when unset), as a UTC midnight. */
function dayIn(at: Date, tz?: string): number {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(at)
  const n = (type: string) => Number(p.find((x) => x.type === type)?.value)
  return Date.UTC(n('year'), n('month') - 1, n('day'))
}

/** A zone this device can format in, or undefined (the device's own). */
function usableZone(tz?: string | null): string | undefined {
  if (!tz) return undefined
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz } catch { return undefined }
}

/**
 * "Today 6:30 AM", "Tomorrow 7:00 AM", "Sat 8:15 AM", "12 Dec 6:30 AM", on the clock of
 * `tz` (Home Assistant's, for an alarm), else this device's.
 */
export function whenWords(iso: string, now = new Date(), tz?: string | null): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const zone = usableZone(tz)
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: zone })
  const diff = Math.round((dayIn(at, zone) - dayIn(now, zone)) / 86_400_000)
  if (diff === 0) return `Today ${time}`
  if (diff === 1) return `Tomorrow ${time}`
  if (diff > 1 && diff < 7) return `${at.toLocaleDateString(undefined, { weekday: 'short', timeZone: zone })} ${time}`
  return `${at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: zone })} ${time}`
}

/**
 * The Home card's next alarm, as the Alarms page shows it: on Home Assistant's clock
 * (`alarm.timeZone`, which alarms ring on), with a note naming that zone when this
 * device is in another. A bridge that sends no zone gets this device's clock and no note.
 */
export function nextAlarmWords(alarm: AlarmSummary, now = new Date(), deviceZone?: string | null): { when: string; note: string | null } {
  const zone = usableZone(alarm.timeZone)
  const when = whenWords(alarm.at, now, zone)
  const note = zone && deviceZone && zone !== deviceZone ? `On Home Assistant's clock (${zone})` : null
  return { when, note }
}

/** "3 min ago", "2 h ago", "yesterday", "4 days ago"; "Never" for null. */
export function agoWords(iso: string | null, now = Date.now()): string {
  if (!iso) return 'Never run'
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return 'Never run'
  const s = Math.max(0, (now - t) / 1000)
  if (s < 60) return 'Ran just now'
  if (s < 3600) return `Ran ${Math.round(s / 60)} min ago`
  if (s < 86_400) return `Ran ${Math.round(s / 3600)} h ago`
  const d = Math.round(s / 86_400)
  return d === 1 ? 'Ran yesterday' : `Ran ${d} days ago`
}
