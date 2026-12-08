// Settings → Chat › Snooze options and Settings → Tasks › Snooze options on the phone
// (web components/settings/SnoozePresetsRow.tsx, after T3 Code's editor). Each option is
// a "When" picker and a time or a duration, with the menu row it makes right now under
// it. Every change saves the whole list (the bridge refuses a bad one whole); Reset saves
// null, which is the defaults. The rules and words are the web's (lib/snooze/presets.ts).
import React, { useEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import {
  MAX_SNOOZE_IN_DAYS, MAX_SNOOZE_PRESETS, MAX_SNOOZE_PRESET_MINUTES, MIN_SNOOZE_IN_DAYS, SNOOZE_TIME_HINT, SNOOZE_UNIT_MINUTES, SNOOZE_WHEN_LABELS,
  defaultSnoozePresets, nextSnoozeCandidate, reconcileSnoozeDraft, sameSnoozePresets, snoozeAmountHint, snoozeMenuSummary, snoozePresetsOrDefault, snoozeRowPreviews,
  snoozeWhenChoices, snoozeWhenOf, sortSnoozeRows, splitSnoozeMinutes, withSnoozeWhen,
  type SnoozeList, type SnoozePresetSetting, type SnoozeUnit, type SnoozeWhen,
} from '../../lib/snooze/presets'
import { Hi, PlusIcon, XMarkIcon } from '../../lib/icons'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, Press } from '../../ui/kit'
import { Field, Row, Select } from './ui'

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

/** The current minute, so each option's wake time stays true while the pane is open. */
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
  /** Saves the whole list, or null for the defaults; rejects when the bridge refuses. */
  onSave: (next: SnoozePresetSetting[] | null) => Promise<unknown>
  description: string
}) {
  const now = useNowMinute()
  const current = snoozePresetsOrDefault(saved, list)
  const nextKey = useRef(0)
  const fresh = (count: number) => Array.from({ length: count }, () => nextKey.current++)
  const [rows, setRows] = useState(() => sortSnoozeRows(current, fresh(current.length), now))
  // Saves on their way: an answer matching one is ours; anything else came from another device.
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
      pending.current = []
      setRows(sortSnoozeRows(current, fresh(current.length), new Date()))
    })
  }
  const { presets, keys } = rows
  const defaults = defaultSnoozePresets(list)
  const previews = snoozeRowPreviews(presets, now)
  const full = presets.length >= MAX_SNOOZE_PRESETS
  // Why a field's value was put back or changed, per option, until its next good entry.
  const [hints, setHints] = useState<Record<number, string | null>>({})

  return (
    <Row
      id={id}
      title="Snooze options"
      description={description}
      stacked
      onReset={saved == null && sameSnoozePresets(presets, defaults) ? undefined : () => {
        const sorted = sortSnoozeRows(defaults, fresh(defaults.length), now)
        save(sorted.presets, sorted.keys, true)
      }}
    >
      <View style={s.list}>
        {presets.map((preset, index) => {
          const preview = previews[index]
          return (
            <View key={keys[index]} style={s.option} accessibilityLabel={`Snooze option ${index + 1}`}>
              {/* The fields keep the whole width, so a kind, a number and a time stay on one line. */}
              <PresetFields list={list} preset={preset} onChange={(next) => {
                // A good entry in any field clears the row's hint; a field that kept a value in bounds sets its own after.
                setHints((h) => ({ ...h, [keys[index]]: null }))
                save(presets.map((p, i) => (i === index ? next : p)))
              }} onHint={(hint) => setHints((h) => ({ ...h, [keys[index]]: hint }))} />
              <View style={s.reading}>
                {preview.tone === 'menu'
                  ? <T size={12.5} lineHeight={17} style={{ flex: 1 }}>{preview.label}<T size={12.5} muted style={{ fontVariant: ['tabular-nums'] }}>{`  ${preview.when}`}</T></T>
                  : <T size={12.5} lineHeight={17} muted style={{ flex: 1 }}>{preview.text}</T>}
                <Press haptic hitSlop={8} style={s.remove} accessibilityRole="button" accessibilityLabel={`Remove snooze option ${index + 1}`}
                  onPress={() => save(presets.filter((_, i) => i !== index), keys.filter((_, i) => i !== index))}>
                  <Hi icon={XMarkIcon} size={16} color={colors.muted} />
                </Press>
              </View>
              {hints[keys[index]] ? <T size={12} lineHeight={16} color={colors.amber} accessibilityLiveRegion="polite">{hints[keys[index]]}</T> : null}
            </View>
          )
        })}
        <T size={12.5} muted lineHeight={17}>{snoozeMenuSummary(presets, now)}</T>
        <View style={s.add}>
          <Btn compact icon={PlusIcon} title="Add option" disabled={full}
            onPress={() => save([...presets, nextSnoozeCandidate(presets, list)], [...keys, ...fresh(1)])} />
          {full ? <T size={12} muted>Up to {MAX_SNOOZE_PRESETS} options</T> : null}
        </View>
      </View>
    </Row>
  )
}

function PresetFields({ list, preset, onChange, onHint }: { list: SnoozeList; preset: SnoozePresetSetting; onChange: (next: SnoozePresetSetting) => void; onHint: (hint: string | null) => void }) {
  const when = snoozeWhenOf(preset)
  // Switching kinds keeps the other kind's last value, so a mistaken pick undoes without retyping.
  const [memory, setMemory] = useState({ minutes: 60, time: '09:00', inDays: 3 })
  return (
    <View style={s.fieldRow}>
      <Select label="When" value={when} style={s.when}
        options={snoozeWhenChoices(list, when).map((w) => ({ value: w, label: SNOOZE_WHEN_LABELS[w] }))}
        onChange={(v) => {
          setMemory((m) => (preset.kind === 'after' ? { ...m, minutes: preset.minutes } : 'inDays' in preset ? { ...m, time: preset.time, inDays: preset.inDays } : { ...m, time: preset.time }))
          onHint(null)
          onChange(withSnoozeWhen(preset, v as SnoozeWhen, memory))
        }} />
      {preset.kind === 'after'
        ? <DurationFields minutes={preset.minutes} onChange={(minutes) => onChange({ kind: 'after', minutes })} onHint={onHint} />
        : <>
          {'inDays' in preset ? <NumberField label="Days ahead" unit="days" value={preset.inDays} min={MIN_SNOOZE_IN_DAYS} max={MAX_SNOOZE_IN_DAYS} onCommit={(inDays) => onChange({ ...preset, inDays })} onHint={onHint} /> : null}
          <T size={12.5} muted>at</T>
          <TimeField value={preset.time} onCommit={(time) => onChange({ ...preset, time })} onHint={onHint} />
        </>}
    </View>
  )
}

/** A 24-hour time typed as 13:00 and saved when the field is left; anything else goes back, saying why. */
function TimeField({ value, onCommit, onHint }: { value: string; onCommit: (time: string) => void; onHint: (hint: string | null) => void }) {
  const [draft, setDraft] = useState(value)
  const [from, setFrom] = useState(value)
  if (from !== value) { setFrom(value); setDraft(value) }
  const commit = () => {
    const typed = draft.trim().replace(/^(\d):/, '0$1:')
    if (!HHMM.test(typed)) { setDraft(value); onHint(SNOOZE_TIME_HINT); return }
    onHint(null)
    setDraft(typed)
    if (typed !== value) onCommit(typed)
  }
  return <Field value={draft} onChangeText={setDraft} onBlur={commit} keyboardType="numbers-and-punctuation" maxLength={5} placeholder="13:00" accessibilityLabel="Time, 24-hour" style={s.time} />
}

/** A whole number saved when the field is left, kept within its bounds, saying so when it was changed. */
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
  return <Field value={draft} onChangeText={setDraft} onBlur={commit} keyboardType="number-pad" maxLength={5} accessibilityLabel={label} style={s.num} />
}

function DurationFields({ minutes, onChange, onHint }: { minutes: number; onChange: (minutes: number) => void; onHint: (hint: string | null) => void }) {
  // The chosen unit stays put, so 59 → 60 minutes does not jump to hours.
  const [chosen, setChosen] = useState<SnoozeUnit>(() => splitSnoozeMinutes(minutes).unit)
  const unit = minutes % SNOOZE_UNIT_MINUTES[chosen] === 0 ? chosen : splitSnoozeMinutes(minutes).unit
  const amount = minutes / SNOOZE_UNIT_MINUTES[unit]
  const one = amount === 1
  return (
    <>
      <NumberField label="Amount" unit={unit} value={amount} min={1} max={Math.floor(MAX_SNOOZE_PRESET_MINUTES / SNOOZE_UNIT_MINUTES[unit])} onCommit={(n) => onChange(n * SNOOZE_UNIT_MINUTES[unit])} onHint={onHint} />
      <Select label="Unit" value={unit} style={s.unit}
        options={[{ value: 'minutes', label: one ? 'minute' : 'minutes' }, { value: 'hours', label: one ? 'hour' : 'hours' }, { value: 'days', label: one ? 'day' : 'days' }]}
        onChange={(v) => {
          const next = v as SnoozeUnit
          setChosen(next)
          const wanted = amount * SNOOZE_UNIT_MINUTES[next]
          onChange(Math.min(wanted, MAX_SNOOZE_PRESET_MINUTES))
          onHint(wanted > MAX_SNOOZE_PRESET_MINUTES ? 'Up to 30 days' : null)
        }} />
    </>
  )
}

const s = StyleSheet.create({
  list: { gap: 10, paddingTop: 4 },
  option: { gap: 4, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  reading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fieldRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, minWidth: 0 },
  when: { minWidth: 112 },
  unit: { minWidth: 96 },
  num: { width: 56, textAlign: 'center' },
  time: { width: 70, textAlign: 'center' },
  remove: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  add: { flexDirection: 'row', alignItems: 'center', gap: 10 },
})
