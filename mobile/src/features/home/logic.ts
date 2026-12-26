// The Home screens' own pure helpers: what the web draws with CSS and JSX
// (web/src/home/HomeView.tsx, Room.tsx, AutomationList.tsx), as values the app's
// views read. The shared rules stay in lib/home/state.ts and automationModel.ts.
// No React Native here, so logic.test.ts runs it in node.
import { agoWords, brightnessPct, isAlarmAutomation, isOn, supportsBrightness, supportsColor, supportsColorTemp, type RoomView } from '../../lib/home/state.ts'
import { otherCount, type AutomationModel } from '../../lib/home/automationModel.ts'
import type { HomeAutomation, HomeEntity } from '../../lib/home/types.ts'

/** The Overview's app row with Home in it after `after` when Home Assistant is set up (the web's withHomeTab). */
export function withHomeApp<T extends { id: string }>(apps: T[], configured: boolean, home: T, after = 'fleet'): T[] {
  if (!configured) return apps
  const at = apps.findIndex((a) => a.id === after)
  return at < 0 ? [...apps, home] : [...apps.slice(0, at + 1), home, ...apps.slice(at + 1)]
}

export type ConnWord = 'Reconnecting' | 'Offline'
/** The room head's pill: HA away first, then a dropped stream; none while both work. */
export const connectionWord = (connected: boolean, streamDown: boolean): ConnWord | null =>
  (!connected ? 'Offline' : streamDown ? 'Reconnecting' : null)

/** The room head's line: "1 of 3 lights on · 21.5 °C · 40 %". */
export function roomSummary(view: RoomView): string {
  const lights = view.lights.filter((e) => e.domain === 'light')
  const lit = lights.filter(isOn).length
  const climate = view.climate.map((e) => `${e.state}${typeof e.attrs.unit_of_measurement === 'string' ? ` ${e.attrs.unit_of_measurement}` : ''}`)
  const words = [lights.length ? (lit ? `${lit} of ${lights.length} light${lights.length === 1 ? '' : 's'} on` : 'Lights off') : null, ...climate]
  return words.filter(Boolean).join(' · ') || 'Nothing here yet'
}

/** A light's row: what it says, and whether a tap opens its sheet or switches it. */
export function lightWords(e: HomeEntity): string {
  if (!e.available) return 'Unavailable'
  if (!isOn(e)) return 'Off'
  const pct = brightnessPct(e)
  return pct === null ? 'On' : `On · ${pct}%`
}
export const hasMoreControls = (e: HomeEntity) => supportsBrightness(e) || supportsColorTemp(e) || supportsColor(e)

export const warmth = (k: number) => (k < 3300 ? 'Warm' : k < 5000 ? 'Neutral' : 'Cool')

/** A few colours a tap away; HA takes hue and saturation (the web's SWATCHES). */
export const SWATCHES: { name: string; hs: [number, number] }[] = [
  { name: 'Warm white', hs: [32, 50] },
  { name: 'Red', hs: [0, 90] },
  { name: 'Orange', hs: [24, 95] },
  { name: 'Yellow', hs: [52, 85] },
  { name: 'Green', hs: [130, 75] },
  { name: 'Teal', hs: [178, 80] },
  { name: 'Blue', hs: [222, 85] },
  { name: 'Purple', hs: [275, 75] },
  { name: 'Pink', hs: [325, 70] },
]

/** Whether the light shows this swatch now (HA rounds hue and saturation, so near enough counts). */
export function showing(e: HomeEntity, hs: [number, number]): boolean {
  const now = e.attrs.hs_color
  if (!isOn(e) || e.attrs.color_mode === 'color_temp' || !Array.isArray(now)) return false
  const dh = Math.abs(Number(now[0]) - hs[0])
  return Math.min(dh, 360 - dh) <= 8 && Math.abs(Number(now[1]) - hs[1]) <= 15
}

const hex = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')
/** hsl() as #rrggbb (React Native takes hsl, but a hex mixes with alpha the theme's way). */
export function hslHex(h: number, s: number, l: number): string {
  const sat = s / 100
  const lig = l / 100
  const k = (n: number) => (n + h / 30) % 12
  const a = sat * Math.min(lig, 1 - lig)
  const f = (n: number) => lig - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return `#${hex(f(0) * 255)}${hex(f(8) * 255)}${hex(f(4) * 255)}`
}

const AMBER = '#e3b341'
/** The bulb's glow: its colour, warm or cool white by its temperature, else amber; null when off. */
export function glowOf(e: HomeEntity): string | null {
  if (!isOn(e)) return null
  const hs = e.attrs.hs_color
  if (e.attrs.color_mode !== 'color_temp' && Array.isArray(hs) && typeof hs[0] === 'number' && typeof hs[1] === 'number') {
    return hslHex(hs[0], Math.max(35, hs[1]), 62)
  }
  const k = e.attrs.color_temp_kelvin
  if (typeof k === 'number') {
    // The web's color-mix of #ffb547 (warm) and #cfe3ff (cool) by the temperature.
    const t = Math.min(1, Math.max(0, (k - 2200) / 4300))
    const mix = (a: number, b: number) => a * (1 - t) + b * t
    return `#${hex(mix(0xff, 0xcf))}${hex(mix(0xb5, 0xe3))}${hex(mix(0x47, 0xff))}`
  }
  return AMBER
}

/** The automations list, Totem's alarms first, then by name (the web's order). */
export const sortAutomations = (list: HomeAutomation[]) =>
  list.slice().sort((a, b) => Number(isAlarmAutomation(b)) - Number(isAlarmAutomation(a)) || a.name.localeCompare(b.name))

/** What an automation row says under its name, and whether it opens the editor. */
export function automationRow(a: HomeAutomation, now = Date.now()): { meta: string; opens: boolean; alarm: boolean } {
  const alarm = isAlarmAutomation(a)
  if (alarm) return { alarm, opens: true, meta: 'Alarm · opens in Alarms' }
  if (!a.editable) return { alarm, opens: false, meta: `${agoWords(a.lastTriggered, now)} · in Home Assistant's YAML` }
  return { alarm, opens: true, meta: agoWords(a.lastTriggered, now) }
}

/**
 * Whether the editor opens on the read-only config: when the form could show none
 * of its steps (the web opens its raw view then; the phone shows it and points to the web).
 */
export function opensAsConfig(m: AutomationModel): boolean {
  const all = m.triggers.length + m.conditions.length + m.actions.length
  return m.triggers.length + m.actions.length > 0 && otherCount(m) === all
}

/** The entities a picker offers: the given domains, not already chosen, by name. */
export function entityChoices(entities: HomeEntity[], domains: string[], chosen: string[]): HomeEntity[] {
  return entities.filter((e) => domains.includes(e.domain) && !chosen.includes(e.id)).sort((a, b) => a.name.localeCompare(b.name))
}

const pad2 = (n: number) => String(n).padStart(2, '0')
/** HA's "7:00" or "07:00:00" as a Date today at that time, for the platform's time picker. */
export function timeToDate(s: string, today = new Date()): Date {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s)
  const d = new Date(today)
  d.setHours(m ? Number(m[1]) : 7, m ? Number(m[2]) : 0, m?.[3] ? Number(m[3]) : 0, 0)
  return d
}
/** A picked time as HA writes it, "HH:MM:SS". */
export const dateToTime = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`

/** A number typed in a field, kept in bounds; empty is null ("as is"). */
export function typedNumber(text: string, lo: number, hi: number): number | null {
  const t = text.trim()
  if (!t) return null
  const n = Number(t)
  if (!Number.isFinite(n)) return null
  return Math.min(hi, Math.max(lo, Math.round(n)))
}

export type PickItem = { id: string; name: string }
/** The picker sheet's filter: every word typed must appear in the name or the id, any case. */
export function filterPick<T extends PickItem>(items: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return items
  return items.filter((it) => {
    const hay = `${it.name} ${it.id}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}
