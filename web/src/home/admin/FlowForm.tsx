// One control per field of a config-flow step, drawn from flowModel.ts's fields:
// the one generic renderer for every integration (docs/home.md § Admin).
import React from 'react'
import { inlineParts, optionsFor, type FlowField, type FlowValues } from './flowModel'
import type { AdminRegistry } from './types'

/** HA's words, with its `inline code` in a monospace face. */
export function Words({ text }: { text: string }) {
  return <>{inlineParts(text).map((p, i) => (p.code ? <code key={i} className="hm-ad-code">{p.text}</code> : <React.Fragment key={i}>{p.text}</React.Fragment>))}</>
}

type Props = {
  fields: FlowField[]
  values: FlowValues
  onChange: (next: FlowValues) => void
  problems: Record<string, string>
  registry: AdminRegistry | null
  disabled?: boolean
  /** Field ids are prefixed with it, so two forms on a page never share one. */
  idPrefix?: string
}

export function FlowForm({ fields, values, onChange, problems, registry, disabled, idPrefix = 'flow' }: Props) {
  return (
    <div className="hm-ad-form">
      {fields.map((f) => (
        <Field
          key={f.name} field={f} value={values[f.name]} registry={registry} disabled={disabled}
          problem={problems[f.name] ?? null} problems={problems} id={`${idPrefix}-${f.name}`}
          onChange={(v) => onChange({ ...values, [f.name]: v })}
        />
      ))}
    </div>
  )
}

/**
 * A choice that also takes a typed value (a serial port HA didn't list, a custom option):
 * the choices as a list, and "Enter a value…" to type one.
 */
function CustomPick({ id, common, options, value, onChange }: {
  id: string
  common: Record<string, unknown>
  options: { value: string; label: string }[]
  value: string
  onChange: (v: unknown) => void
}) {
  const listed = options.some((o) => o.value === value)
  const [typing, setTyping] = React.useState(!options.length || (value !== '' && !listed))
  if (typing) {
    return (
      <span className="hm-ad-suffixed">
        <input {...common} className="hm-input" value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoCapitalize="off" />
        {options.length > 0 && <button type="button" className="pk-btn pk-compact" onClick={() => { setTyping(false); onChange(options[0].value) }}>Choose</button>}
      </span>
    )
  }
  return (
    <select {...common} className="hm-select hm-ad-select" value={listed ? value : ''} onChange={(e) => { if (e.target.value === '\u0000') { setTyping(true); onChange('') } else onChange(e.target.value) }}>
      {!listed && <option value="">Choose…</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      <option value={'\u0000'}>Enter a value…</option>
    </select>
  )
}

function Field({ field: f, value, onChange, problem, problems, registry, disabled, id }: {
  field: FlowField
  value: unknown
  onChange: (v: unknown) => void
  problem: string | null
  problems: Record<string, string>
  registry: AdminRegistry | null
  disabled?: boolean
  id: string
}) {
  if (f.kind === 'constant') return null
  if (f.kind === 'section') {
    const inner = (value && typeof value === 'object' ? value : {}) as FlowValues
    const innerProblems = Object.fromEntries(Object.entries(problems).filter(([k]) => k.startsWith(`${f.name}.`)).map(([k, v]) => [k.slice(f.name.length + 1), v]))
    return (
      <details className="hm-ad-section" open={f.expanded || Object.keys(innerProblems).length > 0}>
        <summary>{f.label}</summary>
        {f.help && <p className="hm-ad-help"><Words text={f.help} /></p>}
        <FlowForm fields={f.fields} values={inner} onChange={onChange} problems={innerProblems} registry={registry} disabled={disabled} idPrefix={id} />
      </details>
    )
  }
  const error = problem || f.error
  const describedBy = [f.help ? `${id}-help` : '', error ? `${id}-err` : ''].filter(Boolean).join(' ') || undefined
  const common = { id, disabled, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy }
  let control: React.ReactNode
  const str = typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  switch (f.kind) {
    case 'boolean':
      return (
        <div className="hm-ad-field hm-ad-check">
          <label htmlFor={id}>
            <input type="checkbox" {...common} checked={value === true} onChange={(e) => onChange(e.target.checked)} />
            <span>{f.label}</span>
          </label>
          {f.help && <span id={`${id}-help`} className="hm-ad-help"><Words text={f.help} /></span>}
          {error && <span id={`${id}-err`} className="hm-error" role="alert">{error}</span>}
        </div>
      )
    case 'text':
    case 'unknown':
      control = f.kind === 'text' && f.multiline
        ? <textarea {...common} className="hm-input hm-ad-area" value={str} onChange={(e) => onChange(e.target.value)} rows={4} />
        : (
          <span className="hm-ad-suffixed">
            <input
              {...common} className="hm-input" value={str} onChange={(e) => onChange(e.target.value)}
              type={f.kind === 'text' ? f.inputType : 'text'} autoComplete={f.kind === 'text' && f.secret ? 'new-password' : 'off'}
              spellCheck={false} autoCapitalize="off"
            />
            {f.kind === 'text' && f.suffix && <span className="hm-meta">{f.suffix}</span>}
          </span>
        )
      break
    case 'number':
      control = (
        <span className="hm-ad-suffixed">
          <input
            {...common} className="hm-input hm-ad-num" type="number" inputMode={f.integer ? 'numeric' : 'decimal'}
            min={f.min ?? undefined} max={f.max ?? undefined} step={f.step ?? 'any'} value={str} onChange={(e) => onChange(e.target.value)}
          />
          {f.unit && <span className="hm-meta">{f.unit}</span>}
        </span>
      )
      break
    case 'select':
    case 'entity':
    case 'area':
    case 'device': {
      const options = f.kind === 'select' ? f.options : optionsFor(f, registry)
      const multiple = f.multiple
      if (multiple && f.kind === 'select' && f.custom && !options.length) {
        // Values only the owner knows (Google Cast's known hosts): typed, one per line.
        control = <textarea {...common} className="hm-input hm-ad-area" rows={3} value={Array.isArray(value) ? value.join('\n') : str} onChange={(e) => onChange(e.target.value)} placeholder="One per line" />
      } else if (multiple) {
        const chosen = Array.isArray(value) ? value.map(String) : []
        control = (
          <div className="hm-ad-multi" role="group" aria-labelledby={`${id}-label`}>
            {options.map((o) => (
              <label key={o.value} className="hm-ad-check-row">
                <input type="checkbox" disabled={disabled} checked={chosen.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...chosen, o.value] : chosen.filter((v) => v !== o.value))} />
                <span>{o.label}</span>
              </label>
            ))}
            {!options.length && <span className="hm-meta">Nothing to choose.</span>}
          </div>
        )
      } else if (f.kind === 'select' && f.custom) {
        control = <CustomPick id={id} common={common} options={options} value={str} onChange={onChange} />
      } else {
        control = (
          <select {...common} className="hm-select hm-ad-select" value={str} onChange={(e) => onChange(e.target.value)}>
            {(!f.required || !str) && <option value="">{f.required ? 'Choose…' : 'None'}</option>}
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        )
      }
      break
    }
    case 'duration': {
      const d = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
      const parts = [...(f.days ? ['days'] : []), 'hours', 'minutes', 'seconds']
      control = (
        <span className="hm-ad-parts" role="group" aria-labelledby={`${id}-label`}>
          {parts.map((p) => (
            <label key={p} className="hm-ad-part">
              <input className="hm-input hm-ad-num" type="number" min={0} inputMode="numeric" disabled={disabled} value={d[p] === undefined ? '' : String(d[p])} onChange={(e) => onChange({ ...d, [p]: e.target.value })} aria-label={p} />
              <span className="hm-meta">{p}</span>
            </label>
          ))}
        </span>
      )
      break
    }
    case 'location': {
      const loc = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
      const parts = ['latitude', 'longitude', ...(f.radius ? ['radius'] : [])]
      control = (
        <span className="hm-ad-parts" role="group" aria-labelledby={`${id}-label`}>
          {parts.map((p) => (
            <label key={p} className="hm-ad-part">
              <input className="hm-input hm-ad-coord" type="number" step="any" inputMode="decimal" disabled={disabled} value={loc[p] === undefined ? '' : String(loc[p])} onChange={(e) => onChange({ ...loc, [p]: e.target.value })} aria-label={p} />
              <span className="hm-meta">{p}</span>
            </label>
          ))}
        </span>
      )
      break
    }
  }
  return (
    <div className="hm-ad-field">
      <label id={`${id}-label`} htmlFor={id} className="hm-ad-label">{f.label}{f.required && <span className="hm-quiet" aria-hidden> *</span>}</label>
      {control}
      {f.kind === 'unknown' && <span className="hm-ad-help">Totem has no control for Home Assistant's “{f.selector}” field, so it is plain text here; type the value as Home Assistant expects it.</span>}
      {f.help && <span id={`${id}-help`} className="hm-ad-help"><Words text={f.help} /></span>}
      {error && <span id={`${id}-err`} className="hm-error" role="alert">{error}</span>}
    </div>
  )
}
