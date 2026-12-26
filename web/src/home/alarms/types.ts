// Totem's alarms as /api/home/alarms answers them (home/alarms/http.ts, engine.ts).
// Copied byte for byte to mobile/src/lib/home/alarms/types.ts
// (mobile/src/lib/home/alarms.shared.test.mjs checks). Extend; never rename.

export type Weekday = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat'
export type SoundKind = 'tone' | 'spotify' | 'brown'

/** The spec, as home/alarms/spec.ts normalizes it. Nothing else reaches the engine. */
export type AlarmSpec = {
  id: string
  /** Spoken and shown; at most 60 ordinary characters. */
  label: string
  enabled: boolean
  /** HH:MM, 24-hour, on Home Assistant's clock. */
  time: string
  /** Repeating days, Sunday first; null for a one-off. */
  days: Weekday[] | null
  /** A one-off's day, YYYY-MM-DD; null when it repeats. */
  date: string | null
  sound: { kind: SoundKind; playlist: string | null }
  /** 0.01–1 at the start, ramped to `max` over `rampMinutes`. */
  volume: { start: number; max: number; rampMinutes: number }
  /** After `afterMinutes` of ringing: the harsher tone at full volume, these lights to 100%. */
  escalate: { afterMinutes: number; lights: string[] }
  /** Lights ramped up over `minutes` before the ring; null for none. */
  sunrise: { minutes: number; lights: string[] } | null
  snooze: { minutes: number; max: number }
  /** What dismissing does: lights on, the weather and calendars spoken, a playlist. */
  dismiss: { lights: string[]; weather: string | null; calendars: string[]; playlist: string | null }
  /** No ring on the owner's away days. */
  skipAway: boolean
  /** A time-sensitive push when it first rings. */
  phoneAlert: boolean
  /** The one coming ring that is skipped, YYYY-MM-DD; cleared once its day passes. */
  skipNext: string | null
}

/** One alarm in the list: the spec, its summary and its next ring. */
export type AlarmView = AlarmSpec & {
  summary: string
  /** The next ring, ISO 8601; null when off or nothing is coming. */
  nextAt: string | null
  /** Totem's backup is ringing it on the satellite now. */
  backupRinging: boolean
  /** The last ring event within the hour, when the engine reports it. */
  ring?: AlarmRingState | null
  /** A one-off that is off and was never rung, by Home Assistant or the backup. A bridge before this says nothing. */
  missed?: boolean
}

/** What the SSE `alarm` event says about a ring. */
export type AlarmRingState = {
  id: string
  state: 'ringing' | 'snoozed' | 'dismissed' | 'backup' | 'missed'
  at: string
  snoozes: number
}

/** GET /api/home/alarms. */
export type AlarmsPayload = {
  alarms: AlarmView[]
  nextAlarm: { id: string; label: string; at: string } | null
  /** The last write to Home Assistant: `ok` null before the first. */
  sync: { ok: boolean | null; at: string | null; error: string | null; conflicts?: string[] } | null
  away: { written?: boolean; value?: string; reason?: string; at?: string } | null
  timeZone: { ha: string | null; totem: string; note: string | null }
  backup: { configured: boolean; ringing: string | null }
}

/** GET /api/home/music/search: Music Assistant playlists for a query. */
export type PlaylistHit = { name: string; uri: string }
export type MusicSearch = { query: string; playlists: PlaylistHit[] }

/** A create or an edit's answer. `synced: false` keeps it in Totem until Home Assistant is back. */
export type AlarmWriteResult = { alarm: AlarmView; created?: boolean; synced: boolean; error?: string }
