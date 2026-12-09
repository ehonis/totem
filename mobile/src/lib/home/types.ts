// Totem Home: the shapes the bridge's /api/home routes answer (home/service.ts).
// The contract every Home surface builds on (docs/home-design.md §3). Copied byte
// for byte to mobile/src/lib/home/types.ts (mobile/src/lib/home/shared.test.mjs
// checks). Extend these; never rename a field another surface reads.

/** One check on the Home tab's health row. */
export type Health = { ok: boolean; detail: string }

export type HomeArea = { id: string; name: string }

/** `attrs` holds only a per-domain allowlist of Home Assistant's attributes. */
export type HomeEntity = {
  id: string
  domain: string
  name: string
  areaId: string | null
  state: string
  available: boolean
  attrs: Record<string, unknown>
}

export type HomeScene = { id: string; name: string; areaId: string | null }

export type HomeMedia = {
  id: string
  name: string
  state: string
  title?: string
  artist?: string
  volume?: number
  muted?: boolean
  source?: 'spotify' | 'local' | 'other'
  /** The player can repeat one item (HA's REPEAT_SET), so a loop it plays keeps going. */
  canRepeat?: boolean
  /** The player keeps a queue (HA's MEDIA_ENQUEUE, Music Assistant's players), which play_media can replace. */
  canEnqueue?: boolean
}

export type HomeHealth = { ha: Health; satellite: Health; speaker: Health }

export type HomeAutomation = {
  /** The config id the automation routes take; the entity id when HA has none. */
  id: string
  name: string
  enabled: boolean
  lastTriggered: string | null
  /** Made by Totem: its config id starts with `totem_` (alarms are `totem_alarm_<id>`). */
  ownedByTotem: boolean
  /** The automation's entity id. */
  entityId: string
  /** Whether its config can be read and written (automations from YAML without an id cannot). */
  editable: boolean
}

/** The next alarm that will ring. Filled by the alarm engine (§4); null until then. */
export type AlarmSummary = {
  id: string
  label: string
  /** When it rings next, ISO 8601. */
  at: string
  /** The zone it rings in: Home Assistant's (alarms ring on its clock), else Totem's. Older bridges leave it out. */
  timeZone?: string
}

export type HomeSnapshot = {
  areas: HomeArea[]
  entities: HomeEntity[]
  scenes: HomeScene[]
  media: HomeMedia[]
  health: HomeHealth
  automations: HomeAutomation[]
  nextAlarm: AlarmSummary | null
  generatedAt: string
}

/** GET /api/home/status. `error` is scrubbed. */
export type HomeStatus = {
  configured: boolean
  connected: boolean
  haVersion: string | null
  error: string | null
}

/**
 * One entity changed. The derived item it belongs to rides along (a media player's
 * `media`, a scene's `scene`, an automation's `automation`), so a client can update
 * the snapshot without recomputing it. `removed`: the entity is gone.
 */
export type HomeEntityDelta = {
  entity: HomeEntity
  removed?: boolean
  media?: HomeMedia
  scene?: HomeScene
  automation?: HomeAutomation
}

/** An alarm ringing, snoozed, dismissed, rung by the backup or missed (the SSE `alarm` event, home/alarms/engine.ts). */
export type AlarmRing = {
  id: string
  state: 'ringing' | 'snoozed' | 'dismissed' | 'backup' | 'missed'
  /** When it happened, ISO 8601. */
  at: string
  snoozes: number
}

/** GET /api/home/events, as server-sent events: `snapshot` first, then the rest. */
export type HomeEvent =
  | { type: 'snapshot'; data: HomeSnapshot }
  | { type: 'entity'; data: HomeEntityDelta }
  | { type: 'health'; data: HomeHealth }
  | { type: 'alarm'; data: { alarm: AlarmRing } }
  /** The alarms after an edit: the list (shaped as GET /api/home/alarms answers it) and the next one. */
  | { type: 'alarms'; data: { alarms: unknown[]; nextAlarm: AlarmSummary | null } }

/** POST /api/home/call. Refused with a 400 outside the control allowlist. */
export type HomeServiceCall = {
  domain: string
  service: string
  target?: { entity_id?: string | string[]; area_id?: string | string[]; device_id?: string | string[] }
  data?: Record<string, unknown>
}

export type HomeServiceResult = { ok: boolean; domain: string; service: string; changed: HomeEntity[] }

/** An automation in Home Assistant's own config format. */
export type HomeAutomationConfig = {
  id?: string
  alias: string
  description?: string
  triggers?: unknown[]
  conditions?: unknown[]
  actions?: unknown[]
  mode?: string
  [key: string]: unknown
}
