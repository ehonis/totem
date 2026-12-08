// The room's lights, plugs and scenes.
import React, { memo, useState } from 'react'
import { Hi } from '../icons'
import { pushToast } from '../toast'
import { Switch } from '../components/settings/ui'
import { callHomeService } from './api'
import { Level, LightBulbIcon, PowerIcon, SparklesIcon } from './controls'
import {
  brightnessPct, combine, isOn, kelvinRange, optimisticEntity, supportsBrightness, supportsColor, supportsColorTemp,
  type RoomView,
} from './state'
import type { HomeEntity } from './types'
import type { HomeControl } from './useHome'

/** A few colours a tap away; HA takes hue and saturation. */
const SWATCHES: { name: string; hs: [number, number] }[] = [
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

/** The bulb's glow: its colour when it has one, warm or cool white by its temperature, else amber. */
function glowOf(e: HomeEntity): string | undefined {
  if (!isOn(e)) return undefined
  const hs = e.attrs.hs_color
  if (e.attrs.color_mode !== 'color_temp' && Array.isArray(hs) && typeof hs[0] === 'number' && typeof hs[1] === 'number') {
    return `hsl(${hs[0]} ${Math.max(35, hs[1] as number)}% 62%)`
  }
  const k = e.attrs.color_temp_kelvin
  if (typeof k === 'number') {
    const t = Math.min(1, Math.max(0, (k - 2200) / 4300))
    return `color-mix(in srgb, #ffb547 ${Math.round((1 - t) * 100)}%, #cfe3ff)`
  }
  return 'var(--amber)'
}

const domainOf = (id: string) => id.split('.')[0]

function stateWords(e: HomeEntity): string {
  if (!e.available) return 'Unavailable'
  if (!isOn(e)) return 'Off'
  const pct = brightnessPct(e)
  return pct === null ? 'On' : `On · ${pct}%`
}

/** Whether the light shows this swatch now (HA rounds hue and saturation, so near enough counts). */
function showing(e: HomeEntity, hs: [number, number]) {
  const now = e.attrs.hs_color
  if (!isOn(e) || e.attrs.color_mode === 'color_temp' || !Array.isArray(now)) return false
  const dh = Math.abs(Number(now[0]) - hs[0])
  return Math.min(dh, 360 - dh) <= 8 && Math.abs(Number(now[1]) - hs[1]) <= 15
}

const warmth = (k: number) => (k < 3300 ? 'Warm' : k < 5000 ? 'Neutral' : 'Cool')

type Change = HomeControl['change']

// Memoised on its entity: a live event for one light redraws only that row.
const LightRow = memo(function LightRow({ entity, change, disabled }: { entity: HomeEntity; change: Change; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const on = isOn(entity)
  const off = disabled || !entity.available
  const dim = supportsBrightness(entity)
  const temp = supportsColorTemp(entity)
  const colour = supportsColor(entity)
  const more = dim || temp || colour
  const glow = glowOf(entity)
  const domain = domainOf(entity.id)

  const set = (patch: Parameters<typeof optimisticEntity>[2], service: string, data: Record<string, unknown> | undefined, failed: string) =>
    change((s) => optimisticEntity(s, entity.id, patch), () => callHomeService({ domain, service, target: { entity_id: entity.id }, ...(data ? { data } : {}) }), failed)

  const toggle = (next: boolean) => set({ state: next ? 'on' : 'off' }, next ? 'turn_on' : 'turn_off', undefined, `Couldn't turn ${entity.name} ${next ? 'on' : 'off'}`)
  const [kLo, kHi] = kelvinRange(entity)
  const kelvin = typeof entity.attrs.color_temp_kelvin === 'number' ? entity.attrs.color_temp_kelvin : Math.round((kLo + kHi) / 2)

  return (
    <li className={`hm-light${on ? ' on' : ''}${off ? ' off' : ''}`} style={glow ? { ['--glow' as string]: glow } : undefined}>
      <div className="hm-light-row">
        <button
          type="button" className="hm-light-main" aria-expanded={more ? open : undefined} disabled={off}
          // A row with nothing to open switches on a tap anywhere on it.
          onClick={() => (more ? setOpen(!open) : void toggle(!on))}
          aria-label={more ? undefined : `${entity.name}, ${stateWords(entity)}. Turn ${on ? 'off' : 'on'}`}
          title={more ? (open ? 'Fewer controls' : 'Brightness and colour') : `Turn ${on ? 'off' : 'on'}`}
        >
          <span className="hm-bulb" aria-hidden><Hi icon={domain === 'light' ? LightBulbIcon : PowerIcon} size={20} /></span>
          <span className="hm-light-text">
            <span className="hm-name">{entity.name}</span>
            <span className="hm-meta">{stateWords(entity)}</span>
          </span>
        </button>
        <Switch checked={on} onChange={toggle} label={entity.name} disabled={off} />
      </div>
      {open && more && !off && (
        <div className="hm-light-more">
          {dim && (
            <Level
              label="Brightness" min={1} max={100} value={brightnessPct(entity) ?? 0} format={(v) => (v ? `${v}%` : 'Off')}
              onCommit={(v) => set({ state: 'on', attrs: { brightness: Math.round(v * 2.55) } }, 'turn_on', { brightness_pct: v }, `Couldn't dim ${entity.name}`)}
            />
          )}
          {temp && (
            <Level
              className="hm-level-temp" label="Warmth" min={kLo} max={kHi} step={50} value={kelvin} format={warmth} valueText={(v) => `${warmth(v)}, ${v} kelvin`}
              onCommit={(v) => set({ state: 'on', attrs: { color_temp_kelvin: v, color_mode: 'color_temp' } }, 'turn_on', { color_temp_kelvin: v }, `Couldn't change ${entity.name}'s warmth`)}
            />
          )}
          {colour && (
            <div className="hm-swatches" role="group" aria-label="Colour">
              {SWATCHES.map((c) => (
                <button
                  key={c.name} type="button" className={`hm-swatch${showing(entity, c.hs) ? ' on' : ''}`} title={c.name} aria-label={c.name}
                  aria-pressed={showing(entity, c.hs)}
                  style={{ background: `hsl(${c.hs[0]} ${c.hs[1]}% 60%)` }}
                  onClick={() => set({ state: 'on', attrs: { hs_color: c.hs, color_mode: 'hs' } }, 'turn_on', { hs_color: c.hs }, `Couldn't colour ${entity.name}`)}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </li>
  )
})

export function Lights({ view, change, disabled, roomName }: { view: RoomView; change: Change; disabled: boolean; roomName: string }) {
  const onLights = view.lights.filter((e) => isOn(e) && e.available)
  const allOff = () => {
    const ids = onLights.map((e) => e.id)
    void change(
      (s) => combine(s, ...ids.map((id) => (st: typeof s) => optimisticEntity(st, id, { state: 'off' }))),
      // One call per domain: a call may only target its own domain's entities.
      () => Promise.all([...new Set(ids.map(domainOf))].map((domain) =>
        callHomeService({ domain, service: 'turn_off', target: { entity_id: ids.filter((id) => domainOf(id) === domain) } }))),
      `Couldn't turn everything off in ${roomName}`,
    )
  }
  return (
    <section className="pk-card hm-card hm-lights-card" aria-label="Lights">
      <div className="hm-card-head">
        <h2 className="hm-h">Lights</h2>
        <span className="hm-count">{onLights.length ? `${onLights.length} on` : 'All off'}</span>
        {onLights.length > 0 && (
          <button type="button" className="pk-btn pk-compact" onClick={allOff} disabled={disabled}>All off</button>
        )}
      </div>
      <ul className="hm-lights">
        {view.lights.map((e) => <LightRow key={e.id} entity={e} change={change} disabled={disabled} />)}
      </ul>
    </section>
  )
}

export function Scenes({ view, disabled }: { view: RoomView; disabled: boolean }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const run = async (id: string, name: string) => {
    setBusy(id)
    try {
      await callHomeService({ domain: 'scene', service: 'turn_on', target: { entity_id: id } })
      setDone(id)
      window.setTimeout(() => setDone((d) => (d === id ? null : d)), 1600)
    } catch (e) {
      pushToast(`Couldn't set ${name}: ${e instanceof Error ? e.message : e}`, 'error')
    } finally {
      setBusy(null)
    }
  }
  if (!view.scenes.length) return null
  return (
    <section className="pk-card hm-card hm-scenes-card" aria-label="Scenes">
      <div className="hm-card-head"><h2 className="hm-h">Scenes</h2></div>
      <div className="hm-scenes">
        {view.scenes.map((s) => (
          <button
            key={s.id} type="button" className={`hm-scene${done === s.id ? ' done' : ''}`} disabled={disabled || busy === s.id}
            onClick={() => void run(s.id, s.name)}
          >
            <Hi icon={SparklesIcon} size={18} />
            <span>{s.name}</span>
            {done === s.id && <span className="hm-scene-done">Set</span>}
          </button>
        ))}
      </div>
    </section>
  )
}
