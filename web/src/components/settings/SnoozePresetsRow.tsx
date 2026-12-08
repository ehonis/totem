import React, { useEffect, useRef, useState } from 'react'
import { Hi, PlusIcon, XMarkIcon } from '../../icons'
import {
  MAX_SNOOZE_IN_DAYS, MAX_SNOOZE_PRESETS, MAX_SNOOZE_PRESET_MINUTES, MIN_SNOOZE_IN_DAYS, SNOOZE_TIME_HINT, SNOOZE_UNIT_MINUTES, SNOOZE_WHEN_LABELS,
  defaultSnoozePresets, nextSnoozeCandidate, reconcileSnoozeDraft, sameSnoozePresets, snoozeAmountHint, snoozeMenuSummary, snoozePresetsOrDefault, snoozeRowPreviews,
  snoozeWhenChoices, snoozeWhenOf, sortSnoozeRows, splitSnoozeMinutes, withSnoozeWhen,
  type SnoozeList, type SnoozePresetSetting, type SnoozeUnit, type SnoozeWhen,
} from '../../snooze/presets'
import { SettingsRow } from './ui'

// Settings → Chat › Snooze options and Settings → Tasks › Snooze options: T3 Code's
// editor (SnoozePresetsSettings.tsx). Each row is a "When" and a time or duration with its
// live menu reading beside it; rows sort by wake time like the menu, but only once focus
// leaves the list, so a row never moves under the pointer. Every change saves the whole
// list (the bridge refuses a bad one whole); Reset saves null, which is the defaults.

/** The current minute, so each row's wake time stays true while the pane is open. */
function useNowMinute() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const tick = () => { setNow(new Date()); timer = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50) }
    timer = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50)
    return () => clearTimeout(timer)
  }, [])
  return now
}

const sameList = (a: readonly SnoozePresetSetting[], b: readonly SnoozePresetSetting[]) => JSON.stringify(a) === JSON.stringify(b)

export function SnoozePresetsRow({ id, list, saved, onSave, description }: {
  id: string
  list: SnoozeList
  /** What the bridge holds: null for the defaults. */
  saved: unknown
  /** Saves the whole list, or null to go back to the defaults; rejects when the bridge refuses. */
  onSave: (next: SnoozePresetSetting[] | null) => Promise<unknown>
  description: string
}) {
  const now = useNowMinute()
  const current = snoozePresetsOrDefault(saved, list)
  const nextKey = useRef(0)
  const fresh = (count: number) => Array.from({ length: count }, () => nextKey.current++)
  const [rows, setRows] = useState(() => sortSnoozeRows(current, fresh(current.length), now))
  // Writes still on their way: an answer that matches one is ours, anything else came from elsewhere.
  const pending = useRef<SnoozePresetSetting[][]>([])
  const [source, setSource] = useState(current)
  if (!sameList(source, current)) {
    setSource(current)
    const seen = reconcileSnoozeDraft(pending.current, current)
    if ('pending' in seen) pending.current = seen.pending
    else { pending.current = []; setRows(sortSnoozeRows(current, fresh(current.length), now)) }
  }

  const save = (presets: SnoozePresetSetting[], keys: number[] = rows.keys, toDefaults = false) => {
    setRows({ presets, keys })
    pending.current = [...pending.current, presets]
    onSave(toDefaults ? null : presets).catch(() => {
      // Refused: back to what the bridge holds.
      pending.current = []
      setRows(sortSnoozeRows(current, fresh(current.length), new Date()))
    })
  }
  const { presets, keys } = rows
  const defaults = defaultSnoozePresets(list)
  const previews = snoozeRowPreviews(presets, now)
  const listRef = useRef<HTMLDivElement>(null)
  // Why a field's value was put back or changed, per row, until its next good entry.
  const [hints, setHints] = useState<Record<number, string | null>>({})

  return (
    <SettingsRow
      id={id}
      title="Snooze options"
      description={description}
      stack
      onReset={saved == null && sameSnoozePresets(presets, defaults) ? undefined : () => {
        const sorted = sortSnoozeRows(defaults, fresh(defaults.length), now)
        save(sorted.presets, sorted.keys, true)
      }}
    >
      <div
        ref={listRef}
        className="snz-list"
        onBlur={(event) => {
          if (listRef.current?.contains(event.relatedTarget as Node | null)) return
          // After the field's own blur has committed.
          queueMicrotask(() => {
            if (!listRef.current?.contains(document.activeElement)) setRows((r) => sortSnoozeRows(r.presets, r.keys, new Date()))
          })
        }}
      >
        {presets.map((preset, index) => {
          const preview = previews[index]
          return (
            <div key={keys[index]} className="snz-row" role="group" aria-label={`Snooze option ${index + 1}`}>
              <PresetFields list={list} preset={preset} onChange={(next) => {
                // A good entry in any field clears the row's hint; a field that kept a value in bounds sets its own after.
                setHints((h) => ({ ...h, [keys[index]]: null }))
                save(presets.map((p, i) => (i === index ? next : p)))
              }} onHint={(hint) => setHints((h) => ({ ...h, [keys[index]]: hint }))} />
              <span className="snz-preview">
                {preview.tone === 'menu'
                  ? <><span className="snz-label">{preview.label}</span><span className="snz-when">{preview.when}</span></>
                  : <span className="snz-muted">{preview.text}</span>}
              </span>
              <button type="button" className="stg-icon-btn snz-remove" aria-label={`Remove snooze option ${index + 1}`} title="Remove"
                onClick={() => save(presets.filter((_, i) => i !== index), keys.filter((_, i) => i !== index))}>
                <Hi icon={XMarkIcon} size={15} />
              </button>
              {hints[keys[index]] && <span className="snz-hint" role="status">{hints[keys[index]]}</span>}
            </div>
          )
        })}
        <p className="snz-summary">{snoozeMenuSummary(presets, now)}</p>
        <div className="snz-add">
          <button type="button" className="btn compact" disabled={presets.length >= MAX_SNOOZE_PRESETS}
            onClick={() => save([...presets, nextSnoozeCandidate(presets, list)], [...keys, ...fresh(1)])}>
            <Hi icon={PlusIcon} size={14} /> Add option
          </button>
          {presets.length >= MAX_SNOOZE_PRESETS && <span className="snz-muted">Up to {MAX_SNOOZE_PRESETS} options</span>}
        </div>
      </div>
    </SettingsRow>
  )
}

function PresetFields({ list, preset, onChange, onHint }: { list: SnoozeList; preset: SnoozePresetSetting; onChange: (next: SnoozePresetSetting) => void; onHint: (hint: string | null) => void }) {
  const when = snoozeWhenOf(preset)
  // Switching kinds keeps the other kind's last value, so a misclick undoes without retyping.
  const [memory, setMemory] = useState({ minutes: 60, time: '09:00', inDays: 3 })
  return (
    <span className="snz-fields">
      <select className="model-select snz-when-pick" aria-label="When" value={when} onChange={(e) => {
        const next = withSnoozeWhen(preset, e.target.value as SnoozeWhen, memory)
        setMemory((m) => (preset.kind === 'after' ? { ...m, minutes: preset.minutes } : 'inDays' in preset ? { ...m, time: preset.time, inDays: preset.inDays } : { ...m, time: preset.time }))
        onHint(null)
        onChange(next)
      }}>
        {snoozeWhenChoices(list, when).map((w) => <option key={w} value={w}>{SNOOZE_WHEN_LABELS[w]}</option>)}
      </select>
      {preset.kind === 'after'
        ? <DurationFields minutes={preset.minutes} onChange={(minutes) => onChange({ kind: 'after', minutes })} onHint={onHint} />
        : <>
          {'inDays' in preset && (
            <NumberField label="Days ahead" unit="days" value={preset.inDays} min={MIN_SNOOZE_IN_DAYS} max={MAX_SNOOZE_IN_DAYS} onCommit={(inDays) => onChange({ ...preset, inDays })} onHint={onHint} />
          )}
          <span className="snz-at">at</span>
          <TimeField value={preset.time} onCommit={(time) => onChange({ ...preset, time })} onHint={onHint} />
        </>}
    </span>
  )
}

/**
 * A time, saved when the field is left or Enter is pressed: the browser's time input changes
 * once per segment typed, and saving each would store a half-typed "01:00" for a moment.
 */
export function TimeField({ value, onCommit, onHint }: { value: string; onCommit: (time: string) => void; onHint: (hint: string | null) => void }) {
  const [draft, setDraft] = useState(value)
  const [from, setFrom] = useState(value)
  if (from !== value) { setFrom(value); setDraft(value) }
  const commit = (typed: string) => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(typed)) { setDraft(value); onHint(SNOOZE_TIME_HINT); return }
    onHint(null)
    if (typed !== value) onCommit(typed)
  }
  return (
    <input className="s-input snz-time" type="time" aria-label="Time" value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(e.currentTarget.value) } }} />
  )
}

/** A whole number typed freely and saved on blur or Enter, kept within its bounds, saying so when it was changed. */
function NumberField({ label, unit, value, min, max, onCommit, onHint }: { label: string; unit: string; value: number; min: number; max: number; onCommit: (n: number) => void; onHint: (hint: string | null) => void }) {
  const [draft, setDraft] = useState(String(value))
  const [from, setFrom] = useState(value)
  if (from !== value) { setFrom(value); setDraft(String(value)) }
  const commit = () => {
    const n = Math.round(Number(draft))
    if (!draft.trim() || !Number.isFinite(n)) { setDraft(String(value)); onHint(`Enter ${min} to ${max} ${unit}`); return }
    const next = Math.min(max, Math.max(min, n))
    setDraft(String(next))
    if (next !== value) onCommit(next)
    // After the commit, which clears the row's hint, so "Up to 30 days" stays to say why.
    onHint(snoozeAmountHint(n, min, max, unit))
  }
  return (
    <input className="s-input snz-num" type="number" inputMode="numeric" min={min} max={max} aria-label={label} value={draft}
      onChange={(e) => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit() } }} />
  )
}

function DurationFields({ minutes, onChange, onHint }: { minutes: number; onChange: (minutes: number) => void; onHint: (hint: string | null) => void }) {
  // The chosen unit stays put while typing, so 59 → 60 minutes does not jump to hours.
  const [chosen, setChosen] = useState<SnoozeUnit>(() => splitSnoozeMinutes(minutes).unit)
  const unit = minutes % SNOOZE_UNIT_MINUTES[chosen] === 0 ? chosen : splitSnoozeMinutes(minutes).unit
  const amount = minutes / SNOOZE_UNIT_MINUTES[unit]
  const max = Math.floor(MAX_SNOOZE_PRESET_MINUTES / SNOOZE_UNIT_MINUTES[unit])
  const one = amount === 1
  return (
    <>
      <NumberField label="Amount" unit={unit} value={amount} min={1} max={max} onCommit={(n) => onChange(n * SNOOZE_UNIT_MINUTES[unit])} onHint={onHint} />
      <select className="model-select snz-unit" aria-label="Unit" value={unit} onChange={(e) => {
        const next = e.target.value as SnoozeUnit
        setChosen(next)
        const wanted = amount * SNOOZE_UNIT_MINUTES[next]
        onChange(Math.min(wanted, MAX_SNOOZE_PRESET_MINUTES))
        onHint(wanted > MAX_SNOOZE_PRESET_MINUTES ? 'Up to 30 days' : null)
      }}>
        <option value="minutes">{one ? 'minute' : 'minutes'}</option>
        <option value="hours">{one ? 'hour' : 'hours'}</option>
        <option value="days">{one ? 'day' : 'days'}</option>
      </select>
    </>
  )
}
