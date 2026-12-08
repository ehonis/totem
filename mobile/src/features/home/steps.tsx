// The editor's step rows (web/src/home/AutomationEditor.tsx: TriggerEditor,
// ConditionEditor, ActionEditor) with the phone's controls: the platform's time
// picker, segmented choices, native menus for lists, chips for entities. A step the
// form can't fully show is drawn read-only as its config ("edit on the web").
import React, { useEffect, useMemo, useState } from 'react'
import { StyleSheet, TextInput, View } from 'react-native'
import { colors, fonts } from '../../theme'
import { Hi } from '../../lib/icons'
import { BROWN_NOISE_MEDIA } from '../../lib/home/state'
import {
  hms, MEDIA_SERVICES, WEEKDAYS, type ActionFields, type ActionRow, type ConditionFields, type ConditionRow, type TriggerFields, type TriggerRow,
} from '../../lib/home/automationModel'
import type { HomeEntity, HomeScene } from '../../lib/home/types'
import { T } from '../../ui/Text'
import { Btn, Chip, Press, Segmented } from '../../ui/kit'
import { showMenu } from '../../ui/menu'
import WhenPicker from '../todos/WhenPicker'
import { dateToTime, entityChoices, timeToDate, typedNumber } from './logic'
import { openPick } from './PickSheet'
import { PlusIcon, XMarkIcon } from './parts'

const STATE_DOMAINS = ['light', 'switch', 'input_boolean', 'fan', 'media_player', 'binary_sensor', 'sensor', 'cover', 'climate', 'assist_satellite', 'timer', 'input_select']
// Constants, so EntityPicker's memoised choices are not rebuilt on every render.
const LIGHT_DOMAINS = ['light']
const MEDIA_DOMAINS = ['media_player']
const SATELLITE_DOMAINS = ['assist_satellite']
const COMMON_STATES = ['on', 'off', 'playing', 'paused', 'idle', 'open', 'closed']
const MEDIA_WORDS: Record<string, string> = { media_play: 'Play', media_pause: 'Pause', media_stop: 'Stop', volume_set: 'Set volume', play_media: 'Play this' }

/** A label above its control, the form's one line of layout. */
function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={s.line}>
      <T size={12.5} muted>{label}</T>
      {children}
    </View>
  )
}

function Field({ value, onChange, placeholder, label, numeric, wide }: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  label: string
  numeric?: boolean
  wide?: boolean
}) {
  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={colors.muted}
      keyboardType={numeric ? 'number-pad' : 'default'}
      keyboardAppearance="dark"
      selectionColor={colors.accent}
      autoCapitalize="none"
      autoCorrect={false}
      accessibilityLabel={label}
      style={[s.input, numeric && !wide && s.num, wide && s.wide]}
    />
  )
}

/** A number field that shows what was typed while it is being typed, and sends the bounded number. */
function NumberField({ value, onChange, lo, hi, label, placeholder, wide }: {
  value: number | null
  onChange: (v: number | null) => void
  lo: number
  hi: number
  label: string
  placeholder?: string
  wide?: boolean
}) {
  const [text, setText] = useState(value === null ? '' : String(value))
  useEffect(() => { setText((t) => (typedNumber(t, lo, hi) === value ? t : value === null ? '' : String(value))) }, [value, lo, hi])
  return (
    <Field
      numeric wide={wide} label={label} placeholder={placeholder} value={text}
      onChange={(t) => { setText(t); onChange(typedNumber(t, lo, hi)) }}
    />
  )
}

/** A time the platform's picker sets; `optional` adds "Any" for an empty one. */
function TimeField({ value, onChange, label, optional }: { value: string; onChange: (v: string) => void; label: string; optional?: boolean }) {
  if (optional && !value) return <Btn title="Any time" compact icon={PlusIcon} onPress={() => onChange('22:00:00')} style={s.small} />
  return (
    <View style={s.row} accessibilityLabel={label}>
      <WhenPicker mode="time" value={timeToDate(value)} onChange={(d) => onChange(dateToTime(d))} />
      {optional ? <Press haptic onPress={() => onChange('')} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Clear ${label.toLowerCase()}`} style={s.clear}><Hi icon={XMarkIcon} size={16} color={colors.muted} /></Press> : null}
    </View>
  )
}

/** A value picked from a native menu, shown as a button. */
function MenuPick<V extends string>({ value, options, onChange, label }: { value: V; options: { value: V; label: string }[]; onChange: (v: V) => void; label: string }) {
  const shown = options.find((o) => o.value === value)?.label ?? value
  return (
    <Btn
      title={`${shown} ▾`} compact style={s.small}
      onPress={() => showMenu(options.map((o) => ({ label: o.label, onPress: () => onChange(o.value) })), { title: label })}
    />
  )
}

/** Chosen entities as chips, and a searchable sheet to add another from the given domains. */
export function EntityPicker({ value, entities, domains, onChange, label, single }: {
  value: string[]
  entities: HomeEntity[]
  domains: string[]
  onChange: (next: string[]) => void
  label: string
  single?: boolean
}) {
  const nameOf = (id: string) => entities.find((e) => e.id === id)?.name ?? id
  // Sorted once per change of the house or the choice, not on every keystroke elsewhere in the form.
  const offered = useMemo(() => entityChoices(entities, domains, value), [entities, domains, value])
  const add = () => openPick({
    title: label,
    items: offered.map((e) => ({ id: e.id, name: e.name })),
    empty: value.length ? `Every one of the ${label.toLowerCase()} Home Assistant has is already here.` : `Home Assistant has no ${label.toLowerCase()} yet.`,
    onPick: (id) => onChange(single ? [id] : [...value, id]),
  })
  return (
    <View style={s.chips} accessibilityLabel={label}>
      {value.map((id) => (
        <View key={id} style={s.pick}>
          <T size={13.5} numberOfLines={1} style={{ flexShrink: 1 }}>{nameOf(id)}</T>
          {!single && value.length > 1 ? (
            <Press haptic onPress={() => onChange(value.filter((v) => v !== id))} accessibilityRole="button" accessibilityLabel={`Remove ${nameOf(id)}`} style={s.chipX}>
              <Hi icon={XMarkIcon} size={14} color={colors.muted} />
            </Press>
          ) : null}
        </View>
      ))}
      {(!single || !value.length || offered.length > 0) && (
        <Btn compact title={single && value.length ? 'Change…' : value.length ? 'Add another…' : 'Choose…'} onPress={add} style={s.small} />
      )}
    </View>
  )
}

function StateField({ value, onChange, label, placeholder }: { value: string; onChange: (v: string) => void; label: string; placeholder: string }) {
  return (
    <View style={{ gap: 6 }}>
      <Field value={value} onChange={onChange} label={label} placeholder={placeholder} wide />
      <View style={s.chips}>
        {COMMON_STATES.map((v) => <Chip key={v} label={v} active={value === v} onPress={() => onChange(value === v ? '' : v)} style={s.stateChip} />)}
      </View>
    </View>
  )
}

/** A step the form can't fully show: its config, read-only. */
export function Other({ raw }: { raw: unknown }) {
  const text = JSON.stringify(raw, null, 2) ?? ''
  return (
    <View style={{ gap: 6 }}>
      <T size={12.5} muted><T size={12.5} weight={600}>Other step</T> · edit it on the web</T>
      <T mono size={12} selectable color={colors.text} style={s.pre}>{text.length > 600 ? `${text.slice(0, 600)}…` : text}</T>
    </View>
  )
}

export function TriggerEditor({ row, edit, entities }: { row: TriggerRow; edit: (f: TriggerFields) => void; entities: HomeEntity[] }) {
  const f = row.fields
  if (f.kind === 'other') return <Other raw={row.raw} />
  if (f.kind === 'time') return <Line label="At"><TimeField value={f.at} onChange={(at) => edit({ ...f, at })} label="Time" /></Line>
  if (f.kind === 'sun') {
    const before = f.offsetMin < 0
    const mins = Math.abs(f.offsetMin)
    return (
      <View style={{ gap: 10 }}>
        <Segmented options={[{ value: 'sunrise', label: 'Sunrise' }, { value: 'sunset', label: 'Sunset' }]} value={f.event} onChange={(event) => edit({ ...f, event })} />
        <View style={s.row}>
          <NumberField value={mins} lo={0} hi={720} label="Minutes" onChange={(n) => edit({ ...f, offsetMin: (before ? -1 : 1) * (n ?? 0) })} />
          <T size={14} muted>min</T>
        </View>
        <Segmented
          options={[{ value: 'before', label: `Before ${f.event}` }, { value: 'after', label: `After ${f.event}` }]} value={before ? 'before' : 'after'}
          onChange={(v) => edit({ ...f, offsetMin: v === 'before' ? -mins : mins })}
        />
      </View>
    )
  }
  if (f.kind === 'state') {
    return (
      <View style={{ gap: 10 }}>
        <Line label="When"><EntityPicker label="Entities" value={f.entities} entities={entities} domains={STATE_DOMAINS} onChange={(v) => edit({ ...f, entities: v })} /></Line>
        <Line label="turns"><StateField value={f.to} onChange={(to) => edit({ ...f, to })} label="New state" placeholder="any change" /></Line>
        <Line label="from"><StateField value={f.from} onChange={(from) => edit({ ...f, from })} label="Old state" placeholder="anything" /></Line>
      </View>
    )
  }
  const types = [...new Set(['turned_on', 'turned_off', 'changed_states', f.type])]
  return (
    <Line label={`Device · ${f.entities.map((id) => entities.find((e) => e.id === id)?.name ?? id).join(', ') || f.domain}`}>
      <MenuPick label="Device trigger" value={f.type} options={types.map((t) => ({ value: t, label: t.replace(/_/g, ' ') }))} onChange={(type) => edit({ ...f, type })} />
    </Line>
  )
}

export function ConditionEditor({ row, edit, entities }: { row: ConditionRow; edit: (f: ConditionFields) => void; entities: HomeEntity[] }) {
  const f = row.fields
  if (f.kind === 'other') return <Other raw={row.raw} />
  if (f.kind === 'time') {
    return (
      <View style={{ gap: 10 }}>
        <View style={s.row}>
          <Line label="After"><TimeField optional value={f.after} onChange={(after) => edit({ ...f, after })} label="After" /></Line>
          <Line label="Before"><TimeField optional value={f.before} onChange={(before) => edit({ ...f, before })} label="Before" /></Line>
        </View>
        <Line label={f.weekdays.length ? 'On' : 'On · every day'}>
          <View style={s.chips}>
            {WEEKDAYS.map((d) => (
              <Chip
                key={d} label={d[0].toUpperCase() + d.slice(1, 3)} active={f.weekdays.includes(d)} style={s.day}
                onPress={() => edit({ ...f, weekdays: f.weekdays.includes(d) ? f.weekdays.filter((x) => x !== d) : [...f.weekdays, d] })}
              />
            ))}
          </View>
        </Line>
      </View>
    )
  }
  return (
    <View style={{ gap: 10 }}>
      <Line label="If"><EntityPicker label="Entities" value={f.entities} entities={entities} domains={STATE_DOMAINS} onChange={(v) => edit({ ...f, entities: v })} /></Line>
      <Line label="is"><StateField value={f.state} onChange={(state) => edit({ ...f, state })} label="State" placeholder="on" /></Line>
    </View>
  )
}

export function ActionEditor({ row, edit, entities, scenes }: { row: ActionRow; edit: (f: ActionFields) => void; entities: HomeEntity[]; scenes: HomeScene[] }) {
  const f = row.fields
  if (f.kind === 'other') return <Other raw={row.raw} />
  if (f.kind === 'delay') {
    const min = Math.floor(f.seconds / 60)
    const sec = f.seconds % 60
    return (
      <Line label={`Wait · ${hms(f.seconds)}`}>
        <View style={s.row}>
          <NumberField value={min} lo={0} hi={1440} label="Minutes" onChange={(n) => edit({ kind: 'delay', seconds: (n ?? 0) * 60 + sec })} /><T size={14} muted>min</T>
          <NumberField value={sec} lo={0} hi={59} label="Seconds" onChange={(n) => edit({ kind: 'delay', seconds: min * 60 + (n ?? 0) })} /><T size={14} muted>s</T>
        </View>
      </Line>
    )
  }
  if (f.kind === 'scene') {
    const name = scenes.find((sc) => sc.id === f.scene)?.name ?? f.scene
    return (
      <Line label="Set scene">
        <Btn
          compact style={[s.small, { alignSelf: 'flex-start' }]} title={f.scene ? `${name} ▾` : 'Choose…'}
          onPress={() => openPick({
            title: 'Scenes',
            noun: 'scenes',
            items: scenes.filter((sc) => sc.id !== f.scene).map((sc) => ({ id: sc.id, name: sc.name })).sort((a, b) => a.name.localeCompare(b.name)),
            empty: f.scene ? 'Home Assistant has no other scene.' : 'Home Assistant has no scenes yet.',
            onPick: (scene) => edit({ ...f, scene }),
          })}
        />
      </Line>
    )
  }
  if (f.kind === 'light') {
    return (
      <View style={{ gap: 10 }}>
        <Segmented options={[{ value: 'turn_on', label: 'Turn on' }, { value: 'turn_off', label: 'Turn off' }, { value: 'toggle', label: 'Toggle' }]} value={f.service} onChange={(service) => edit({ ...f, service })} />
        <EntityPicker label="Lights" value={f.entities} entities={entities} domains={LIGHT_DOMAINS} onChange={(v) => edit({ ...f, entities: v })} />
        {f.service === 'turn_on' && (
          <View style={s.row}>
            <NumberField value={f.brightness} lo={1} hi={100} label="Brightness percent" placeholder="as is" onChange={(brightness) => edit({ ...f, brightness })} /><T size={14} muted>%</T>
            <NumberField value={f.kelvin} lo={1500} hi={9000} label="Colour temperature in kelvin" placeholder="as is" onChange={(kelvin) => edit({ ...f, kelvin })} /><T size={14} muted>K</T>
          </View>
        )}
      </View>
    )
  }
  if (f.kind === 'media') {
    return (
      <View style={{ gap: 10 }}>
        <MenuPick label="Media action" value={f.service} options={MEDIA_SERVICES.map((m) => ({ value: m, label: MEDIA_WORDS[m] }))} onChange={(service) => edit({ ...f, service })} />
        <EntityPicker label="Speakers" value={f.entities} entities={entities} domains={MEDIA_DOMAINS} onChange={(v) => edit({ ...f, entities: v })} />
        {f.service === 'volume_set' && (
          <View style={s.row}><NumberField value={f.volume} lo={0} hi={100} label="Volume percent" onChange={(volume) => edit({ ...f, volume })} /><T size={14} muted>%</T></View>
        )}
        {f.service === 'play_media' && (
          <View style={{ gap: 6 }}>
            <Field wide value={f.content} onChange={(content) => edit({ ...f, content })} label="Media to play" placeholder="media-source://… or a playlist URI" />
            <Chip label="Brown noise" active={f.content === BROWN_NOISE_MEDIA} onPress={() => edit({ ...f, content: BROWN_NOISE_MEDIA })} style={s.stateChip} />
          </View>
        )}
      </View>
    )
  }
  return (
    <View style={{ gap: 10 }}>
      <Line label="Announce on"><EntityPicker label="Voice satellites" value={f.entities} entities={entities} domains={SATELLITE_DOMAINS} onChange={(v) => edit({ ...f, entities: v })} /></Line>
      <Line label="Say"><Field wide value={f.message} onChange={(message) => edit({ ...f, message })} label="Message" placeholder="Time to wind down" /></Line>
    </View>
  )
}

const s = StyleSheet.create({
  line: { gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  pick: {
    flexDirection: 'row', alignItems: 'center', gap: 2, maxWidth: '100%', minHeight: 44,
    paddingLeft: 14, paddingRight: 0, borderRadius: 999, backgroundColor: colors.bg3, borderWidth: 1, borderColor: colors.line,
  },
  // The remove × is a full 44 × 44 at the chip's end, over its border.
  chipX: { width: 44, height: 44, marginVertical: -1, alignItems: 'center', justifyContent: 'center' },
  // Every target in the editor is at least 44 pt (docs/home.md).
  small: { minHeight: 44, paddingHorizontal: 14 },
  stateChip: { minHeight: 44, paddingHorizontal: 14, alignSelf: 'auto', justifyContent: 'center' },
  day: { minWidth: 48, minHeight: 44, justifyContent: 'center' },
  clear: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  input: {
    minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.line,
    backgroundColor: colors.bg, color: colors.text, fontFamily: fonts[400], fontSize: 16,
  },
  num: { width: 88, textAlign: 'center' },
  wide: { flexGrow: 1, minWidth: 120 },
  pre: { padding: 10, borderRadius: 10, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.line },
})
