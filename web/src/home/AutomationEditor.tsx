// The automations editor: a friendly form for the common cases and the raw config
// for everything else. Saves through /api/home/automations; the bridge checks every
// step against the control allowlist, and its refusal is shown as it says it.
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { AuthError } from '../api'
import { Hi } from '../icons'
import { dismissToast, pushToast } from '../toast'
import { deleteHomeAutomation, getHomeAutomation, saveHomeAutomation } from './api'
import {
  blankAutomation, describeRow, editRow, hms, moveRow, newRow, otherCount, parseRaw, readAutomation, removeRow, restoreRow, touch, writeAutomation, MEDIA_SERVICES, MODES, WEEKDAYS,
  type ActionFields, type ActionRow, type AutomationModel, type ConditionFields, type ConditionRow, type Row, type TriggerFields, type TriggerRow,
} from './automationModel'
import { ArrowDownIcon, ArrowUpIcon, ChevronLeftIcon, EntityPicker, TrashIcon } from './controls'
import { BROWN_NOISE_MEDIA, isAlarmAutomation } from './state'
import type { HomeSnapshot } from './types'

type Props = {
  id: string
  snapshot: HomeSnapshot | null
  onClose: () => void
  onSaved: (id: string) => void
  onAlarms: () => void
  onAuthError: () => void
}

const STATE_DOMAINS = ['light', 'switch', 'input_boolean', 'fan', 'media_player', 'binary_sensor', 'sensor', 'cover', 'climate', 'assist_satellite', 'timer', 'input_select']
const errorWords = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** HA writes "7:00:00"; a time input wants "07:00:00". */
const inputTime = (s: string) => (/^\d:\d{2}/.test(s) ? `0${s}` : s)

export default function AutomationEditor({ id, snapshot, onClose, onSaved, onAlarms, onAuthError }: Props) {
  const isNew = id === 'new'
  const listed = snapshot?.automations.find((a) => a.id === id)
  const alarm = !isNew && (id.startsWith('totem_alarm_') || (listed ? isAlarmAutomation(listed) : false))
  const [model, setModel] = useState<AutomationModel | null>(isNew ? blankAutomation() : null)
  const [initial, setInitial] = useState<string>(isNew ? JSON.stringify(writeAutomation(blankAutomation())) : '')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [view, setView] = useState<'friendly' | 'raw'>('friendly')
  const [raw, setRaw] = useState('')
  const [rawError, setRawError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  // Undo toasts for removed steps. They act on this form, so they go with it: on Save,
  // Close, the switch to Raw (whose text would not see the Undo) and when it unmounts.
  const undos = useRef(new Set<number>())
  const dropUndos = () => { for (const t of undos.current) dismissToast(t); undos.current.clear() }
  useEffect(() => dropUndos, [])
  const trackUndo = (toast: number | null) => { if (toast !== null) undos.current.add(toast) }
  const close = () => { dropUndos(); onClose() }

  useEffect(() => {
    if (isNew || alarm) return
    let cancelled = false
    getHomeAutomation(id).then(({ config }) => {
      if (cancelled) return
      const m = readAutomation(config)
      setModel(m)
      setInitial(JSON.stringify(writeAutomation(m)))
      // Nothing the friendly editor can show? Open on the config itself.
      if (m.triggers.length + m.actions.length > 0 && otherCount(m) === m.triggers.length + m.conditions.length + m.actions.length) {
        setRaw(JSON.stringify(config, null, 2))
        setView('raw')
      }
    }).catch((e) => {
      if (e instanceof AuthError) onAuthError()
      else if (!cancelled) setLoadError(errorWords(e))
    })
    return () => { cancelled = true }
  }, [id, isNew, alarm, onAuthError])

  const entities = snapshot?.entities ?? []
  const scenes = snapshot?.scenes ?? []
  const nameOf = (eid: string) => entities.find((e) => e.id === eid)?.name ?? scenes.find((sc) => sc.id === eid)?.name ?? eid

  const switchView = (next: 'friendly' | 'raw') => {
    if (next === view || !model) return
    if (next === 'raw') {
      dropUndos()
      setRaw(JSON.stringify(writeAutomation(model), null, 2))
      setRawError(null)
      setView('raw')
      return
    }
    const parsed = parseRaw(raw)
    if ('error' in parsed) { setRawError(parsed.error); return }
    setModel(readAutomation(parsed.config))
    setView('friendly')
  }

  const config = () => {
    if (view === 'raw') {
      const parsed = parseRaw(raw)
      if ('error' in parsed) { setRawError(parsed.error); return null }
      return parsed.config
    }
    if (!model) return null
    if (!model.alias.trim()) { pushToast('Give the automation a name first', 'error'); return null }
    return writeAutomation(model)
  }

  const save = async () => {
    const c = config()
    if (!c) return
    dropUndos()
    setSaving(true)
    try {
      const out = await saveHomeAutomation(isNew ? null : id, c)
      pushToast(`Saved ${c.alias}`, 'success')
      onSaved(out.id)
    } catch (e) {
      if (e instanceof AuthError) onAuthError()
      else pushToast(`Couldn't save: ${errorWords(e)}`, 'error')
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    setSaving(true)
    try {
      await deleteHomeAutomation(id)
      pushToast(`Deleted ${model?.alias || 'the automation'}`, 'success')
      onClose()
    } catch (e) {
      if (e instanceof AuthError) onAuthError()
      else pushToast(`Couldn't delete: ${errorWords(e)}`, 'error')
    } finally {
      setSaving(false)
      setConfirmDelete(false)
    }
  }

  const changed = useMemo(() => {
    if (!model) return false
    if (view === 'raw') return raw.trim() !== '' && raw !== JSON.stringify(JSON.parse(initial || '{}'), null, 2)
    return JSON.stringify(writeAutomation(model)) !== initial
  }, [model, view, raw, initial])

  const head = (
    <div className="pk-card hm-ed-head">
      <button type="button" className="pk-icon-btn pk-ghost" onClick={close} aria-label="Back to Home" title="Back"><Hi icon={ChevronLeftIcon} size={20} /></button>
      <div className="hm-ed-title">
        <h1 className="pk-title">{isNew ? 'New automation' : model?.alias || listed?.name || 'Automation'}</h1>
        {!isNew && listed && <span className="pk-sub">{listed.enabled ? 'Enabled' : 'Disabled'}</span>}
      </div>
      {!alarm && model && (
        <div className="hm-seg" role="tablist" aria-label="Editor">
          <button type="button" role="tab" aria-selected={view === 'friendly'} className="pk-chip" onClick={() => switchView('friendly')}>Form</button>
          <button type="button" role="tab" aria-selected={view === 'raw'} className="pk-chip" onClick={() => switchView('raw')}>Raw</button>
        </div>
      )}
    </div>
  )

  if (alarm) {
    return (
      <div className="hm-editor">
        {head}
        <div className="pk-card pk-empty">
          <p>This automation is one of Totem's alarms. Alarms are changed in the alarm editor, so the ring script, snooze and backup stay in step.</p>
          <button type="button" className="pk-btn pk-primary" onClick={onAlarms}>Open Alarms</button>
        </div>
      </div>
    )
  }
  if (loadError) {
    return (
      <div className="hm-editor">
        {head}
        <div className="pk-card pk-empty"><p>Couldn't read this automation: {loadError}</p><button type="button" className="pk-btn" onClick={close}>Back</button></div>
      </div>
    )
  }
  if (!model) return <div className="hm-editor">{head}<div className="pk-card pk-empty">Loading…</div></div>

  const set = (patch: Partial<AutomationModel>) => setModel({ ...model, ...patch })

  return (
    <div className="hm-editor">
      {head}
      {view === 'raw' ? (
        <div className="pk-card hm-raw">
          <p className="hm-meta">Home Assistant's own automation config, as JSON. Keys the form doesn't show are kept as they are.</p>
          <textarea
            className="hm-raw-text" spellCheck={false} wrap="off" value={raw} aria-label="Automation config (JSON)"
            onChange={(e) => { setRaw(e.target.value); setRawError(null) }}
          />
          {rawError && <p className="hm-error" role="alert">{rawError}</p>}
        </div>
      ) : (
        <>
          <StatesList />
          <div className="pk-card hm-ed-section">
            <label className="hm-field"><span>Name</span><input className="hm-input" value={model.alias} onChange={(e) => set({ alias: e.target.value })} placeholder="Lights on at sunset" /></label>
            <label className="hm-field"><span>Description</span><input className="hm-input" value={model.description} onChange={(e) => set({ description: e.target.value })} placeholder="Optional" /></label>
            <label className="hm-field hm-field-inline">
              <span>If it's already running</span>
              <select className="hm-select" value={model.mode} onChange={(e) => set({ mode: e.target.value })}>
                {[...new Set([...MODES, model.mode])].map((m) => <option key={m} value={m}>{MODE_WORDS[m] ?? m}</option>)}
              </select>
            </label>
          </div>

          <RowList
            title="When" hint="Any of these starts it." nameOf={nameOf} onUndoToast={trackUndo} rows={model.triggers} empty="Nothing starts it yet."
            onRows={(rows) => setModel((m) => m && touch(m, 'triggers', rows as Row<unknown>[]))}
            onEdit={(uid, f) => set({ triggers: editRow(model.triggers, uid, f as TriggerFields) })}
            render={(row, edit) => <TriggerEditor row={row as TriggerRow} edit={edit} entities={entities} />}
            add={[
              ['At a time', () => newRow<TriggerFields>({ kind: 'time', at: '07:00:00' })],
              ['At sunrise or sunset', () => newRow<TriggerFields>({ kind: 'sun', event: 'sunset', offsetMin: 0 })],
              ['When something changes', () => newRow<TriggerFields>({ kind: 'state', entities: [], to: 'on', from: '' })],
            ]}
          />
          <RowList
            title="Only if" hint="All of these must hold. Optional." nameOf={nameOf} onUndoToast={trackUndo} rows={model.conditions} empty="No conditions: it always runs."
            onRows={(rows) => setModel((m) => m && touch(m, 'conditions', rows as Row<unknown>[]))}
            onEdit={(uid, f) => set({ conditions: editRow(model.conditions, uid, f as ConditionFields) })}
            render={(row, edit) => <ConditionEditor row={row as ConditionRow} edit={edit} entities={entities} />}
            add={[
              ['Between times', () => newRow<ConditionFields>({ kind: 'time', after: '', before: '', weekdays: [] })],
              ['Something is in a state', () => newRow<ConditionFields>({ kind: 'state', entities: [], state: 'on' })],
            ]}
          />
          <RowList
            title="Then" hint="In order, top to bottom." nameOf={nameOf} onUndoToast={trackUndo} rows={model.actions} empty="It does nothing yet."
            onRows={(rows) => setModel((m) => m && touch(m, 'actions', rows as Row<unknown>[]))}
            onEdit={(uid, f) => set({ actions: editRow(model.actions, uid, f as ActionFields) })}
            render={(row, edit) => <ActionEditor row={row as ActionRow} edit={edit} entities={entities} scenes={scenes} />}
            add={[
              ['Lights', () => newRow<ActionFields>({ kind: 'light', service: 'turn_on', entities: [], brightness: null, kelvin: null })],
              ['Scene', () => newRow<ActionFields>({ kind: 'scene', scene: scenes[0]?.id ?? '' })],
              ['Media', () => newRow<ActionFields>({ kind: 'media', service: 'media_play', entities: [], volume: null, content: '' })],
              ['Announce', () => newRow<ActionFields>({ kind: 'announce', entities: entities.filter((e) => e.domain === 'assist_satellite').slice(0, 1).map((e) => e.id), message: '' })],
              ['Wait', () => newRow<ActionFields>({ kind: 'delay', seconds: 60 })],
            ]}
          />
        </>
      )}
      <div className="hm-ed-foot">
        {!isNew && (confirmDelete ? (
          <span className="hm-confirm">
            Delete it from Home Assistant?
            <button type="button" className="pk-btn pk-compact pk-danger" onClick={() => void remove()} disabled={saving}>Delete</button>
            <button type="button" className="pk-btn pk-compact pk-ghost" onClick={() => setConfirmDelete(false)}>Keep</button>
          </span>
        ) : (
          <button type="button" className="pk-btn pk-ghost pk-danger" onClick={() => setConfirmDelete(true)} disabled={saving}><Hi icon={TrashIcon} size={16} /> Delete</button>
        ))}
        <span className="hm-grow" />
        <button type="button" className="pk-btn" onClick={close} disabled={saving}>{changed ? 'Discard' : 'Close'}</button>
        <button type="button" className="pk-btn pk-primary" onClick={() => void save()} disabled={saving || (!changed && !isNew)}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  )
}

const MODE_WORDS: Record<string, string> = {
  single: 'Ignore the new start',
  restart: 'Start over',
  queued: 'Run again after',
  parallel: 'Run both at once',
}

function RowList<F extends { kind: string }>({ title, hint, rows, empty, onRows, onEdit, render, add, nameOf, onUndoToast }: {
  title: string
  hint: string
  rows: Row<F>[]
  empty: string
  onRows: (rows: Row<F>[]) => void
  onEdit: (uid: string, fields: F) => void
  render: (row: Row<F>, edit: (f: F) => void) => React.ReactNode
  add: [string, () => Row<F>][]
  nameOf: (id: string) => string
  onUndoToast: (toast: number | null) => void
}) {
  // A removed step comes back with Undo after the step it followed. The latest rows
  // are read when Undo is pressed, so edits and moves made since are kept.
  const latest = useRef(rows)
  latest.current = rows
  const remove = (uidOf: string) => {
    const { rows: next, removed } = removeRow(rows, uidOf)
    if (!removed) return
    onRows(next)
    onUndoToast(pushToast(`Removed ${describeRow(removed.row.fields as never, nameOf)}`, 'info', {
      action: { label: 'Undo', onClick: () => onRows(restoreRow(latest.current, removed)) },
    }))
  }
  return (
    <section className="pk-card hm-ed-section" aria-label={title}>
      <div className="hm-card-head"><h2 className="hm-h">{title}</h2><span className="hm-count">{hint}</span></div>
      {!rows.length && <p className="hm-empty-line">{empty}</p>}
      <ol className="hm-steps">
        {rows.map((row, i) => (
          <li key={row.uid} className={`hm-step${row.fields.kind === 'other' ? ' other' : ''}`}>
            <div className="hm-step-body">{render(row, (f) => onEdit(row.uid, f))}</div>
            <div className="hm-step-tools">
              <button type="button" className="pk-icon-btn pk-compact pk-ghost" aria-label="Move up" title="Move up" disabled={i === 0} onClick={() => onRows(moveRow(rows, i, i - 1))}><Hi icon={ArrowUpIcon} size={14} /></button>
              <button type="button" className="pk-icon-btn pk-compact pk-ghost" aria-label="Move down" title="Move down" disabled={i === rows.length - 1} onClick={() => onRows(moveRow(rows, i, i + 1))}><Hi icon={ArrowDownIcon} size={14} /></button>
              <button type="button" className="pk-icon-btn pk-compact pk-ghost" aria-label="Remove" title="Remove" onClick={() => remove(row.uid)}><Hi icon={TrashIcon} size={14} /></button>
            </div>
          </li>
        ))}
      </ol>
      <div className="hm-add">
        {add.map(([label, make]) => <button key={label} type="button" className="pk-chip" onClick={() => onRows([...rows, make()])}>+ {label}</button>)}
      </div>
    </section>
  )
}

function Other({ raw }: { raw: unknown }) {
  const text = JSON.stringify(raw, null, 2) ?? ''
  return (
    <div className="hm-other">
      <span className="hm-step-kind">Other step <span className="hm-meta">· edit in Raw</span></span>
      <pre>{text.length > 600 ? `${text.slice(0, 600)}…` : text}</pre>
    </div>
  )
}

function TriggerEditor({ row, edit, entities }: { row: TriggerRow; edit: (f: TriggerFields) => void; entities: HomeSnapshot['entities'] }) {
  const f = row.fields
  if (f.kind === 'other') return <Other raw={row.raw} />
  if (f.kind === 'time') {
    return <div className="hm-step-line"><span className="hm-step-kind">At</span><input className="hm-input hm-time" type="time" step={60} value={inputTime(f.at)} onChange={(e) => edit({ ...f, at: e.target.value })} aria-label="Time" /></div>
  }
  if (f.kind === 'sun') {
    const before = f.offsetMin < 0
    return (
      <div className="hm-step-line">
        <span className="hm-step-kind">Sun</span>
        <input className="hm-input hm-num" type="number" min={0} max={720} value={Math.abs(f.offsetMin)} aria-label="Minutes"
          onChange={(e) => { const n = Math.max(0, Number(e.target.value) || 0); edit({ ...f, offsetMin: before ? -n : n }) }} />
        <span>min</span>
        <select className="hm-select" value={before ? 'before' : 'after'} aria-label="Before or after" onChange={(e) => edit({ ...f, offsetMin: e.target.value === 'before' ? -Math.abs(f.offsetMin) : Math.abs(f.offsetMin) })}>
          <option value="before">before</option><option value="after">after</option>
        </select>
        <select className="hm-select" value={f.event} aria-label="Sun event" onChange={(e) => edit({ ...f, event: e.target.value as 'sunrise' | 'sunset' })}>
          <option value="sunrise">sunrise</option><option value="sunset">sunset</option>
        </select>
      </div>
    )
  }
  if (f.kind === 'state') {
    return (
      <div className="hm-step-grid">
        <span className="hm-step-kind">When</span>
        <EntityPicker label="Entities" value={f.entities} entities={entities} domains={STATE_DOMAINS} onChange={(v) => edit({ ...f, entities: v })} />
        <span className="hm-step-kind">turns</span>
        <StateInput value={f.to} onChange={(v) => edit({ ...f, to: v })} label="New state" placeholder="any change" />
        <span className="hm-step-kind">from</span>
        <StateInput value={f.from} onChange={(v) => edit({ ...f, from: v })} label="Old state" placeholder="anything" />
      </div>
    )
  }
  const types = [...new Set(['turned_on', 'turned_off', 'changed_states', f.type])]
  return (
    <div className="hm-step-line">
      <span className="hm-step-kind">Device</span>
      <span className="hm-meta">{f.entities.map((id) => entities.find((e) => e.id === id)?.name ?? id).join(', ') || f.domain}</span>
      <select className="hm-select" value={f.type} aria-label="Device trigger" onChange={(e) => edit({ ...f, type: e.target.value })}>
        {types.map((t) => <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>)}
      </select>
    </div>
  )
}

const COMMON_STATES = ['on', 'off', 'playing', 'paused', 'idle', 'open', 'closed', 'unavailable']
/** The one list of common states every state field suggests from (rendered once per editor). */
const STATES_LIST = 'hm-states'
function StatesList() {
  return <datalist id={STATES_LIST}>{COMMON_STATES.map((s) => <option key={s} value={s} />)}</datalist>
}
function StateInput({ value, onChange, label, placeholder }: { value: string; onChange: (v: string) => void; label: string; placeholder: string }) {
  return <input className="hm-input hm-state" list={STATES_LIST} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} placeholder={placeholder} />
}

function ConditionEditor({ row, edit, entities }: { row: ConditionRow; edit: (f: ConditionFields) => void; entities: HomeSnapshot['entities'] }) {
  const f = row.fields
  if (f.kind === 'other') return <Other raw={row.raw} />
  if (f.kind === 'time') {
    return (
      <div className="hm-step-grid">
        <span className="hm-step-kind">After</span>
        <input className="hm-input hm-time" type="time" step={60} value={inputTime(f.after)} onChange={(e) => edit({ ...f, after: e.target.value })} aria-label="After" />
        <span className="hm-step-kind">Before</span>
        <input className="hm-input hm-time" type="time" step={60} value={inputTime(f.before)} onChange={(e) => edit({ ...f, before: e.target.value })} aria-label="Before" />
        <span className="hm-step-kind">On</span>
        <div className="hm-days" role="group" aria-label="Days">
          {WEEKDAYS.map((d) => (
            <button key={d} type="button" className="pk-chip" aria-pressed={f.weekdays.includes(d)}
              onClick={() => edit({ ...f, weekdays: f.weekdays.includes(d) ? f.weekdays.filter((x) => x !== d) : [...f.weekdays, d] })}>
              {d[0].toUpperCase() + d.slice(1, 2)}
            </button>
          ))}
          {!f.weekdays.length && <span className="hm-meta">every day</span>}
        </div>
      </div>
    )
  }
  return (
    <div className="hm-step-grid">
      <span className="hm-step-kind">If</span>
      <EntityPicker label="Entities" value={f.entities} entities={entities} domains={STATE_DOMAINS} onChange={(v) => edit({ ...f, entities: v })} />
      <span className="hm-step-kind">is</span>
      <StateInput value={f.state} onChange={(v) => edit({ ...f, state: v })} label="State" placeholder="on" />
    </div>
  )
}

const MEDIA_WORDS: Record<string, string> = { media_play: 'Play', media_pause: 'Pause', media_stop: 'Stop', volume_set: 'Set volume', play_media: 'Play this' }

function ActionEditor({ row, edit, entities, scenes }: { row: ActionRow; edit: (f: ActionFields) => void; entities: HomeSnapshot['entities']; scenes: HomeSnapshot['scenes'] }) {
  const f = row.fields
  if (f.kind === 'other') return <Other raw={row.raw} />
  if (f.kind === 'delay') {
    const min = Math.floor(f.seconds / 60)
    const sec = f.seconds % 60
    return (
      <div className="hm-step-line">
        <span className="hm-step-kind">Wait</span>
        <input className="hm-input hm-num" type="number" min={0} value={min} aria-label="Minutes" onChange={(e) => edit({ seconds: Math.max(0, Number(e.target.value) || 0) * 60 + sec, kind: 'delay' })} /><span>min</span>
        <input className="hm-input hm-num" type="number" min={0} max={59} value={sec} aria-label="Seconds" onChange={(e) => edit({ seconds: min * 60 + Math.min(59, Math.max(0, Number(e.target.value) || 0)), kind: 'delay' })} /><span>s</span>
        <span className="hm-meta">{hms(f.seconds)}</span>
      </div>
    )
  }
  if (f.kind === 'scene') {
    const known = scenes.some((s) => s.id === f.scene)
    return (
      <div className="hm-step-line">
        <span className="hm-step-kind">Set scene</span>
        <select className="hm-select" value={f.scene} aria-label="Scene" onChange={(e) => edit({ ...f, scene: e.target.value })}>
          {!f.scene && <option value="">Choose…</option>}
          {!known && f.scene && <option value={f.scene}>{f.scene}</option>}
          {scenes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </div>
    )
  }
  if (f.kind === 'light') {
    return (
      <div className="hm-step-grid">
        <select className="hm-select hm-step-kind-select" value={f.service} aria-label="Light action" onChange={(e) => edit({ ...f, service: e.target.value as typeof f.service })}>
          <option value="turn_on">Turn on</option><option value="turn_off">Turn off</option><option value="toggle">Toggle</option>
        </select>
        <EntityPicker label="Lights" value={f.entities} entities={entities} domains={['light']} onChange={(v) => edit({ ...f, entities: v })} />
        {f.service === 'turn_on' && (
          <>
            <span className="hm-step-kind">Brightness</span>
            <span className="hm-step-line">
              <input className="hm-input hm-num" type="number" min={1} max={100} value={f.brightness ?? ''} placeholder="as is" aria-label="Brightness percent"
                onChange={(e) => edit({ ...f, brightness: e.target.value === '' ? null : Math.min(100, Math.max(1, Number(e.target.value))) })} /><span>%</span>
              <input className="hm-input hm-num hm-wide" type="number" min={1500} max={9000} step={100} value={f.kelvin ?? ''} placeholder="as is" aria-label="Colour temperature in kelvin"
                onChange={(e) => edit({ ...f, kelvin: e.target.value === '' ? null : Number(e.target.value) })} /><span>K</span>
            </span>
          </>
        )}
      </div>
    )
  }
  if (f.kind === 'media') {
    return (
      <div className="hm-step-grid">
        <select className="hm-select hm-step-kind-select" value={f.service} aria-label="Media action" onChange={(e) => edit({ ...f, service: e.target.value as typeof f.service })}>
          {MEDIA_SERVICES.map((s) => <option key={s} value={s}>{MEDIA_WORDS[s]}</option>)}
        </select>
        <EntityPicker label="Speakers" value={f.entities} entities={entities} domains={['media_player']} onChange={(v) => edit({ ...f, entities: v })} />
        {f.service === 'volume_set' && (
          <><span className="hm-step-kind">Volume</span>
            <span className="hm-step-line"><input className="hm-input hm-num" type="number" min={0} max={100} value={f.volume ?? ''} aria-label="Volume percent"
              onChange={(e) => edit({ ...f, volume: e.target.value === '' ? null : Math.min(100, Math.max(0, Number(e.target.value))) })} /><span>%</span></span></>
        )}
        {f.service === 'play_media' && (
          <><span className="hm-step-kind">What</span>
            <span className="hm-step-line hm-wrap">
              <input className="hm-input" value={f.content} onChange={(e) => edit({ ...f, content: e.target.value })} aria-label="Media to play" placeholder="media-source://… or a playlist URI" />
              <button type="button" className="pk-chip" onClick={() => edit({ ...f, content: BROWN_NOISE_MEDIA })}>Brown noise</button>
            </span></>
        )}
      </div>
    )
  }
  return (
    <div className="hm-step-grid">
      <span className="hm-step-kind">Announce on</span>
      <EntityPicker label="Voice satellites" value={f.entities} entities={entities} domains={['assist_satellite']} onChange={(v) => edit({ ...f, entities: v })} />
      <span className="hm-step-kind">Say</span>
      <input className="hm-input" value={f.message} onChange={(e) => edit({ ...f, message: e.target.value })} aria-label="Message" placeholder="Time to wind down" />
    </div>
  )
}
