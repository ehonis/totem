// One native control per field of a config-flow step, from the shared renderer
// model (lib/home/admin/flowModel.ts, the web's byte for byte): the app's half of
// the one generic renderer (web/src/home/admin/FlowForm.tsx). Choices open the
// picker sheet (features/home/PickSheet.tsx); everything else is inline.
import React, { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { colors } from '../../../theme'
import { Hi } from '../../../lib/icons'
import { inlineParts, optionsFor, type FlowField, type FlowValues, type Option } from '../../../lib/home/admin/flowModel'
import type { AdminRegistry } from '../../../lib/home/admin/types'
import { T } from '../../../ui/Text'
import { Press, Toggle } from '../../../ui/kit'
import { Field, FieldInput } from '../../productivity/SheetFrame'
import { openPick } from '../PickSheet'
import { CheckIcon, ChevronRightIcon } from '../parts'

/** HA's words, `inline code` in a monospace face (inside a <T>). */
export function Words({ text }: { text: string }) {
  return <>{inlineParts(text).map((p, i) => (p.code ? <T key={i} size={13} mono style={{ backgroundColor: colors.bg3 }}>{p.text}</T> : p.text))}</>
}

type Props = {
  fields: FlowField[]
  values: FlowValues
  onChange: (next: FlowValues) => void
  problems: Record<string, string>
  registry: AdminRegistry | null
  disabled?: boolean
}

export function FlowForm({ fields, values, onChange, problems, registry, disabled }: Props) {
  return (
    <View style={{ gap: 16 }}>
      {fields.map((f) => (
        <FieldView
          key={f.name} field={f} value={values[f.name]} registry={registry} disabled={disabled}
          problem={problems[f.name] ?? null} problems={problems}
          onChange={(v) => onChange({ ...values, [f.name]: v })}
        />
      ))}
    </View>
  )
}

const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')

function Problem({ text: words }: { text: string | null }) {
  return words ? <T size={12.5} color={colors.red} accessibilityRole="alert">{words}</T> : null
}

function FieldView({ field: f, value, onChange, problem, problems, registry, disabled }: {
  field: FlowField
  value: unknown
  onChange: (v: unknown) => void
  problem: string | null
  problems: Record<string, string>
  registry: AdminRegistry | null
  disabled?: boolean
}) {
  const [open, setOpen] = useState(f.kind === 'section' && f.expanded)
  // A choice that also takes a typed value (a serial port HA didn't list): typing, or picking.
  const [typing, setTyping] = useState(() => f.kind === 'select' && f.custom && !f.multiple
    && (!f.options.length || (typeof value === 'string' && value !== '' && !f.options.some((o) => o.value === value))))
  if (f.kind === 'constant') return null
  const error = problem || f.error
  const label = `${f.label}${f.required ? ' *' : ''}`
  if (f.kind === 'section') {
    const inner = (value && typeof value === 'object' ? value : {}) as FlowValues
    const innerProblems = Object.fromEntries(Object.entries(problems).filter(([k]) => k.startsWith(`${f.name}.`)).map(([k, v]) => [k.slice(f.name.length + 1), v]))
    const shown = open || Object.keys(innerProblems).length > 0
    return (
      <View style={st.section}>
        <Press haptic onPress={() => setOpen(!open)} style={st.sectionHead} accessibilityRole="button" accessibilityState={{ expanded: shown }}>
          <T size={14} weight={600} style={{ flex: 1 }}>{f.label}</T>
          <Hi icon={ChevronRightIcon} size={16} color={colors.muted} style={{ transform: [{ rotate: shown ? '90deg' : '0deg' }] }} />
        </Press>
        {shown && <FlowForm fields={f.fields} values={inner} onChange={onChange} problems={innerProblems} registry={registry} disabled={disabled} />}
      </View>
    )
  }
  if (f.kind === 'boolean') {
    return (
      <View style={{ gap: 4 }}>
        <View style={st.toggleRow}>
          <T size={15} style={{ flex: 1 }}>{f.label}</T>
          <Toggle value={value === true} onChange={onChange} disabled={disabled} label={f.label} />
        </View>
        {f.help ? <T size={11.5} muted lineHeight={17}>{f.help}</T> : null}
        <Problem text={error} />
      </View>
    )
  }
  let control: React.ReactNode = null
  switch (f.kind) {
    case 'text':
    case 'unknown': {
      const t = f.kind === 'text' ? f.inputType : 'text'
      control = (
        <FieldInput
          value={text(value)} onChangeText={onChange} editable={!disabled} multiline={f.kind === 'text' && f.multiline}
          secureTextEntry={f.kind === 'text' && f.secret} autoCapitalize="none" autoCorrect={false}
          keyboardType={t === 'email' ? 'email-address' : t === 'url' ? 'url' : t === 'tel' ? 'phone-pad' : t === 'number' ? 'decimal-pad' : 'default'}
          textContentType={f.kind === 'text' && f.secret ? 'password' : 'none'}
          accessibilityLabel={f.label}
        />
      )
      break
    }
    case 'number':
      control = (
        <View style={st.suffixed}>
          <FieldInput
            value={text(value)} onChangeText={onChange} editable={!disabled} style={{ flex: 1 }}
            keyboardType={f.integer ? 'number-pad' : 'decimal-pad'} accessibilityLabel={f.label}
          />
          {f.unit ? <T size={14} muted>{f.unit}</T> : null}
        </View>
      )
      break
    case 'select':
    case 'entity':
    case 'area':
    case 'device': {
      const options: Option[] = f.kind === 'select' ? f.options : optionsFor(f, registry)
      if (f.multiple && f.kind === 'select' && f.custom && !options.length) {
        // Values only the owner knows (Google Cast's known hosts): typed, one per line.
        control = (
          <FieldInput
            value={Array.isArray(value) ? value.join('\n') : text(value)} onChangeText={onChange} editable={!disabled} multiline
            autoCapitalize="none" autoCorrect={false} placeholder="One per line" accessibilityLabel={f.label}
          />
        )
      } else if (f.multiple) {
        const chosen = Array.isArray(value) ? value.map(String) : []
        control = (
          <View>
            {options.map((o, i) => {
              const on = chosen.includes(o.value)
              return (
                <Press
                  key={o.value} haptic disabled={disabled} style={[st.choice, i > 0 && st.rule]}
                  onPress={() => onChange(on ? chosen.filter((v) => v !== o.value) : [...chosen, o.value])}
                  accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={o.label}
                >
                  <T size={15} style={{ flex: 1 }} numberOfLines={2}>{o.label}</T>
                  {on ? <Hi icon={CheckIcon} size={18} color={colors.accent} /> : null}
                </Press>
              )
            })}
            {!options.length ? <T size={13} muted>Nothing to choose.</T> : null}
          </View>
        )
      } else if (typing) {
        control = (
          <View style={st.suffixed}>
            <FieldInput value={text(value)} onChangeText={onChange} editable={!disabled} autoCapitalize="none" autoCorrect={false} style={{ flex: 1 }} accessibilityLabel={f.label} />
            {options.length ? <Press haptic onPress={() => { setTyping(false); onChange(options[0].value) }} style={st.choose} accessibilityRole="button"><T size={14} color={colors.accent}>Choose</T></Press> : null}
          </View>
        )
      } else {
        const current = options.find((o) => o.value === text(value))
        const custom = f.kind === 'select' && f.custom
        const pick = () => openPick({
          title: f.label,
          noun: 'choices',
          items: [...(f.required ? [] : [{ id: '', name: 'None' }]), ...options.map((o) => ({ id: o.value, name: o.label })), ...(custom ? [{ id: '\u0000', name: 'Enter a value…' }] : [])],
          empty: 'Nothing to choose.',
          onPick: (id) => { if (id === '\u0000') { setTyping(true); onChange('') } else onChange(id) },
        })
        control = (
          <Press haptic disabled={disabled} onPress={pick} style={st.picker} accessibilityRole="button" accessibilityLabel={`${f.label}: ${current?.label ?? 'not chosen'}`}>
            <T size={15} style={{ flex: 1 }} muted={!current} numberOfLines={2}>{current?.label ?? (text(value) || (f.required ? 'Choose…' : 'None'))}</T>
            <Hi icon={ChevronRightIcon} size={16} color={colors.muted} />
          </Press>
        )
      }
      break
    }
    case 'duration':
    case 'location': {
      const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
      const parts = f.kind === 'duration' ? [...(f.days ? ['days'] : []), 'hours', 'minutes', 'seconds'] : ['latitude', 'longitude', ...(f.radius ? ['radius'] : [])]
      control = (
        <View style={st.parts}>
          {parts.map((p) => (
            <View key={p} style={st.part}>
              <FieldInput
                value={v[p] === undefined ? '' : String(v[p])} onChangeText={(t) => onChange({ ...v, [p]: t })} editable={!disabled}
                keyboardType={f.kind === 'duration' ? 'number-pad' : 'numbers-and-punctuation'} accessibilityLabel={`${f.label} ${p}`}
              />
              <T size={11.5} muted>{p}</T>
            </View>
          ))}
        </View>
      )
      break
    }
  }
  const note = f.kind === 'unknown' ? `Totem has no control for Home Assistant's “${f.selector}” field, so it is plain text here.` : null
  return (
    <Field label={label}>
      {control}
      {f.help ? <T size={11.5} muted lineHeight={17}><Words text={f.help} /></T> : null}
      {note ? <T size={11.5} muted lineHeight={17}>{note}</T> : null}
      <Problem text={error} />
    </Field>
  )
}

const st = StyleSheet.create({
  section: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingHorizontal: 12, paddingBottom: 12, gap: 12 },
  sectionHead: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  suffixed: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  choose: { minHeight: 44, minWidth: 44, justifyContent: 'center', paddingHorizontal: 6 },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingVertical: 6 },
  rule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  picker: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.bg3 },
  parts: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  part: { flexBasis: 96, flexGrow: 1, gap: 4 },
})
