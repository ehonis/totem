// Small controls the Home screens share: a slider that sends once the thumb rests,
// an entity picker, and the icons (Heroicons; nothing drawn by hand).
import React, { useEffect, useRef, useState } from 'react'
import type { HomeEntity } from './types'
export {
  LightBulbIcon, PlayIcon, PauseIcon, SpeakerWaveIcon, SpeakerXMarkIcon, SparklesIcon, BellIcon, ChevronLeftIcon,
  ChevronRightIcon, PlusIcon, TrashIcon, ArrowPathIcon, ArrowUpIcon, ArrowDownIcon, SignalSlashIcon, Cog6ToothIcon,
  MusicalNoteIcon, PowerIcon, XMarkIcon, BoltIcon, CodeBracketIcon, PencilSquareIcon, HomeIcon, CloudIcon, MicrophoneIcon,
} from '@heroicons/react/24/outline'

/** A range input that shows the thumb at once and sends the value once it rests for a moment. */
export function Level({ value, min, max, step = 1, label, onCommit, disabled, className, style, format, valueText }: {
  value: number
  min: number
  max: number
  step?: number
  label: string
  onCommit: (value: number) => void
  disabled?: boolean
  className?: string
  style?: React.CSSProperties
  format?: (value: number) => string
  /** What a screen reader says for the value, when `format` alone says too little. */
  valueText?: (value: number) => string
}) {
  const [local, setLocal] = useState<number | null>(null)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const shown = local ?? value
  const send = (v: number) => { window.clearTimeout(timer.current); setLocal(null); onCommit(v) }
  return (
    <label className={`hm-level ${className ?? ''}`.trim()}>
      <span className="hm-level-l">{label}</span>
      <input
        type="range" min={min} max={max} step={step} value={shown} disabled={disabled} style={style}
        aria-label={label} aria-valuetext={valueText ? valueText(shown) : format ? format(shown) : String(shown)}
        onChange={(e) => {
          const v = Number(e.target.value)
          setLocal(v)
          window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => send(v), 300)
        }}
        // Only once the thumb moved: a tap on it alone sends nothing.
        onPointerUp={(e) => { if (local !== null) send(Number((e.target as HTMLInputElement).value)) }}
      />
      <output className="hm-level-v">{format ? format(shown) : shown}</output>
    </label>
  )
}

/** Chosen entities as chips, and a menu to add another from the given domains. */
export function EntityPicker({ value, entities, domains, onChange, label, single }: {
  value: string[]
  entities: HomeEntity[]
  domains: string[]
  onChange: (next: string[]) => void
  label: string
  single?: boolean
}) {
  const nameOf = (id: string) => entities.find((e) => e.id === id)?.name
  const offered = entities.filter((e) => domains.includes(e.domain) && !value.includes(e.id))
    .sort((a, b) => a.name.localeCompare(b.name))
  return (
    <div className="hm-pick" role="group" aria-label={label}>
      {value.map((id) => (
        <span key={id} className="hm-pick-chip" title={id}>
          {nameOf(id) ?? id}
          {!single && value.length > 1 && (
            <button type="button" aria-label={`Remove ${nameOf(id) ?? id}`} onClick={() => onChange(value.filter((v) => v !== id))}>×</button>
          )}
        </span>
      ))}
      {(!single || !value.length || offered.length > 0) && (
        <select
          className="hm-select hm-pick-add"
          aria-label={single && value.length ? `Change ${label.toLowerCase()}` : `Add ${label.toLowerCase()}`}
          value=""
          onChange={(e) => { const id = e.target.value; if (id) onChange(single ? [id] : [...value, id]) }}
        >
          <option value="">{single && value.length ? 'Change…' : value.length ? 'Add another…' : 'Choose…'}</option>
          {offered.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      )}
    </div>
  )
}
