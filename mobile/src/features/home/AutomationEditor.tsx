// The automations editor as a sheet (web/src/home/AutomationEditor.tsx): the
// friendly form for the common cases, over the same model as the web
// (lib/home/automationModel.ts, shared byte for byte), so an untouched step is
// written back exactly as it was read. The phone's config view is read-only: a step
// the form can't fully show is drawn as its config, and its raw edit is the web's.
// The bridge checks every step against the control allowlist; its refusal is
// shown as it says it.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { colors } from '../../theme'
import { Hi } from '../../lib/icons'
import { AuthError } from '../../lib/api'
import { clearSecretStored } from '../../lib/connection'
import { deleteHomeAutomation, getHomeAutomation, saveHomeAutomation } from '../../lib/home/api'
import {
  blankAutomation, describeRow, editRow, moveRow, newRow, otherCount, readAutomation, removeRow, restoreRow, touch, writeAutomation, MODES,
  type ActionFields, type ActionRow, type AutomationModel, type ConditionFields, type ConditionRow, type Row, type TriggerFields, type TriggerRow,
} from '../../lib/home/automationModel'
import { isAlarmAutomation } from '../../lib/home/state'
import { pushError } from '../../lib/toast'
import { T } from '../../ui/Text'
import { Btn, IconBtn, Segmented, Spinner } from '../../ui/kit'
import { confirm, showMenu } from '../../ui/menu'
import { success } from '../../ui/haptics'
import { SheetFrame, Field, FieldInput, actionStyle } from '../productivity/SheetFrame'
import { useDiscardGuard } from '../settings/ui'
import { UndoLine, type UndoState } from '../todos/detail/bits'
import { useHomeLive } from './store'
import { opensAsConfig } from './logic'
import { ActionEditor, ConditionEditor, TriggerEditor } from './steps'
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from './parts'
import { alarmIdOf } from '../../lib/home/alarms/model'
import { openAlarm, openAlarms } from './alarms/AlarmsScreen'

const errorWords = (e: unknown) => (e instanceof Error ? e.message : String(e))

const MODE_WORDS: Record<string, string> = {
  single: 'Ignore the new start',
  restart: 'Start over',
  queued: 'Run again after',
  parallel: 'Run both at once',
}

export default function AutomationEditor() {
  const { id = 'new' } = useLocalSearchParams<{ id: string }>()
  const isNew = id === 'new'
  const home = useHomeLive()
  const snapshot = home.home.snapshot
  const listed = snapshot?.automations.find((a) => a.id === id)
  const alarm = !isNew && (id.startsWith('totem_alarm_') || (listed ? isAlarmAutomation(listed) : false))
  const [model, setModel] = useState<AutomationModel | null>(isNew ? blankAutomation() : null)
  const [initial, setInitial] = useState<string>(isNew ? JSON.stringify(writeAutomation(blankAutomation())) : '')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [view, setView] = useState<'form' | 'config'>('form')
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (isNew || alarm) return
    let cancelled = false
    getHomeAutomation(id).then(({ config }) => {
      if (cancelled) return
      const m = readAutomation(config)
      setModel(m)
      setInitial(JSON.stringify(writeAutomation(m)))
      // Nothing the form can show? Open on the config itself.
      if (opensAsConfig(m)) setView('config')
    }).catch((e) => {
      if (e instanceof AuthError) void clearSecretStored()
      else if (!cancelled) setLoadError(errorWords(e))
    })
    return () => { cancelled = true }
  }, [id, isNew, alarm])

  const changed = useMemo(() => Boolean(model) && JSON.stringify(writeAutomation(model!)) !== initial, [model, initial])
  // Back, the swipe and Close ask before dropping an edit; a save or delete closes without asking.
  useDiscardGuard(changed && !done)
  useEffect(() => { if (done) router.back() }, [done])

  const close = () => router.back()
  const entities = snapshot?.entities ?? []
  const scenes = snapshot?.scenes ?? []
  const nameOf = (eid: string) => entities.find((e) => e.id === eid)?.name ?? scenes.find((sc) => sc.id === eid)?.name ?? eid
  // Each Undo line acts on the form, so leaving it for the config view or saving drops them.
  const [undoGeneration, setUndoGeneration] = useState(0)
  const pickView = (next: 'form' | 'config') => { if (next !== view) { setUndoGeneration((g) => g + 1); setView(next) } }

  const save = async () => {
    if (!model) return
    if (!model.alias.trim()) { pushError('Give the automation a name first'); return }
    const config = writeAutomation(model)
    setUndoGeneration((g) => g + 1)
    setSaving(true)
    try {
      await saveHomeAutomation(isNew ? null : id, config)
      success()
      setDone(true)
    } catch (e) {
      if (e instanceof AuthError) void clearSecretStored()
      else pushError(`Couldn't save: ${errorWords(e)}`)
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!(await confirm(`Delete ${model?.alias || 'this automation'}?`, { message: 'It is removed from Home Assistant.' }))) return
    setSaving(true)
    try {
      await deleteHomeAutomation(id)
      success()
      setDone(true)
    } catch (e) {
      if (e instanceof AuthError) void clearSecretStored()
      else pushError(`Couldn't delete: ${errorWords(e)}`)
    } finally {
      setSaving(false)
    }
  }

  const title = isNew ? 'New automation' : model?.alias || listed?.name || 'Automation'
  const kicker = isNew ? 'Home' : listed ? (listed.enabled ? 'Automation · enabled' : 'Automation · disabled') : 'Automation'

  if (alarm) {
    const alarmId = alarmIdOf(id)
    return (
      <SheetFrame kicker="Alarm" title={title} onClose={close}>
        <T muted lineHeight={20}>This automation is one of Totem's alarms. Alarms are changed in Alarms, so the ring script, snooze and backup stay in step.</T>
        <Btn title="Open in Alarms" kind="primary" onPress={() => { router.back(); if (alarmId) openAlarm(alarmId); else openAlarms() }} style={{ minHeight: 44 }} />
      </SheetFrame>
    )
  }
  if (loadError) {
    return (
      <SheetFrame kicker={kicker} title={title} onClose={close}>
        <T muted>Couldn't read this automation: {loadError}</T>
      </SheetFrame>
    )
  }
  if (!model) return <SheetFrame kicker={kicker} title={title} onClose={close}><Spinner label="Loading…" /></SheetFrame>

  const set = (patch: Partial<AutomationModel>) => setModel((m) => m && { ...m, ...patch })
  const others = otherCount(model)
  const saveBtn = <Btn title={saving ? 'Saving…' : 'Save'} kind="primary" compact onPress={() => void save()} disabled={saving || (!changed && !isNew)} style={{ minHeight: 44, paddingHorizontal: 16 }} />

  return (
    <SheetFrame
      kicker={kicker} title={title} onClose={close} headerAction={saveBtn}
      actions={isNew ? null : <Btn title="Delete" icon={TrashIcon} kind="danger" onPress={() => void remove()} disabled={saving} style={actionStyle} />}
    >
      <Segmented
        options={[{ value: 'form', label: 'Form' }, { value: 'config', label: 'Config' }]}
        value={view} onChange={pickView}
      />
      {view === 'config' ? (
        <View style={{ gap: 8 }}>
          <T size={13} muted lineHeight={19}>
            Home Assistant's own config, as it will be saved. It is read-only on the phone: edit the raw config in Totem on the web.
          </T>
          <T mono size={12} selectable style={st.pre}>{JSON.stringify(writeAutomation(model), null, 2)}</T>
        </View>
      ) : (
        <>
          {others > 0 && (
            <T size={13} muted lineHeight={19}>
              {others === 1 ? 'One step' : `${others} steps`} can't be shown in the form and {others === 1 ? 'is' : 'are'} kept as {others === 1 ? 'it is' : 'they are'}; edit {others === 1 ? 'it' : 'them'} on the web.
            </T>
          )}
          <Field label="Name"><FieldInput value={model.alias} onChangeText={(alias) => set({ alias })} placeholder="Lights on at sunset" /></Field>
          <Field label="Description"><FieldInput value={model.description} onChangeText={(description) => set({ description })} placeholder="Optional" /></Field>
          <Field label="If it's already running">
            <Btn
              title={`${MODE_WORDS[model.mode] ?? model.mode} ▾`} style={{ alignSelf: 'flex-start', minHeight: 44 }}
              onPress={() => showMenu([...new Set([...MODES, model.mode])].map((m) => ({ label: MODE_WORDS[m] ?? m, onPress: () => set({ mode: m }) })), { title: "If it's already running" })}
            />
          </Field>

          <RowList
            title="When" hint="Any of these starts it." nameOf={nameOf} generation={undoGeneration} rows={model.triggers} empty="Nothing starts it yet."
            onRows={(rows) => setModel((m) => m && touch(m, 'triggers', rows as Row<unknown>[]))}
            onEdit={(uid, f) => setModel((m) => m && { ...m, triggers: editRow(m.triggers, uid, f as TriggerFields) })}
            render={(row, edit) => <TriggerEditor row={row as TriggerRow} edit={edit} entities={entities} />}
            add={[
              ['At a time', () => newRow<TriggerFields>({ kind: 'time', at: '07:00:00' })],
              ['At sunrise or sunset', () => newRow<TriggerFields>({ kind: 'sun', event: 'sunset', offsetMin: 0 })],
              ['When something changes', () => newRow<TriggerFields>({ kind: 'state', entities: [], to: 'on', from: '' })],
            ]}
          />
          <RowList
            title="Only if" hint="All of these must hold. Optional." nameOf={nameOf} generation={undoGeneration} rows={model.conditions} empty="No conditions: it always runs."
            onRows={(rows) => setModel((m) => m && touch(m, 'conditions', rows as Row<unknown>[]))}
            onEdit={(uid, f) => setModel((m) => m && { ...m, conditions: editRow(m.conditions, uid, f as ConditionFields) })}
            render={(row, edit) => <ConditionEditor row={row as ConditionRow} edit={edit} entities={entities} />}
            add={[
              ['Between times', () => newRow<ConditionFields>({ kind: 'time', after: '', before: '', weekdays: [] })],
              ['Something is in a state', () => newRow<ConditionFields>({ kind: 'state', entities: [], state: 'on' })],
            ]}
          />
          <RowList
            title="Then" hint="In order, top to bottom." nameOf={nameOf} generation={undoGeneration} rows={model.actions} empty="It does nothing yet."
            onRows={(rows) => setModel((m) => m && touch(m, 'actions', rows as Row<unknown>[]))}
            onEdit={(uid, f) => setModel((m) => m && { ...m, actions: editRow(m.actions, uid, f as ActionFields) })}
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
    </SheetFrame>
  )
}

let undoSeq = 0

function RowList<F extends { kind: string }>({ title, hint, rows, empty, onRows, onEdit, render, add, nameOf, generation }: {
  title: string
  hint: string
  rows: Row<F>[]
  empty: string
  onRows: (rows: Row<F>[]) => void
  onEdit: (uid: string, fields: F) => void
  render: (row: Row<F>, edit: (f: F) => void) => React.ReactNode
  add: [string, () => Row<F>][]
  nameOf: (id: string) => string
  /** Changes when the form is left for the config view: an Undo there would act on a form out of sight. */
  generation: number
}) {
  // A removed step comes back with Undo after the step it followed (removeRow and
  // restoreRow, the web's). The latest rows are read when Undo is pressed, so edits and
  // moves made since are kept.
  const latest = useRef(rows)
  latest.current = rows
  const [undo, setUndo] = useState<UndoState | null>(null)
  const clearUndo = useCallback(() => setUndo(null), [])
  useEffect(() => { setUndo(null) }, [generation])
  const remove = (uidOf: string) => {
    const { rows: next, removed } = removeRow(rows, uidOf)
    if (!removed) return
    onRows(next)
    setUndo({
      id: ++undoSeq,
      text: `Removed ${describeRow(removed.row.fields as never, nameOf)}`,
      action: { label: 'Undo', run: () => onRows(restoreRow(latest.current, removed)) },
    })
  }
  return (
    <View style={st.section} accessibilityLabel={title}>
      <View style={st.sectionHead}>
        <T size={15} weight={600} accessibilityRole="header">{title}</T>
        <T size={13} muted numberOfLines={1} style={{ flex: 1 }}>{hint}</T>
      </View>
      {!rows.length && <T size={14} muted>{empty}</T>}
      {rows.map((row, i) => (
        <View key={row.uid} style={[st.step, row.fields.kind === 'other' && st.other]}>
          <View style={{ gap: 10 }}>{render(row, (f) => onEdit(row.uid, f))}</View>
          <View style={st.tools}>
            <IconBtn icon={ArrowUpIcon} size={16} box={44} label="Move up" disabled={i === 0} onPress={() => onRows(moveRow(rows, i, i - 1))} />
            <IconBtn icon={ArrowDownIcon} size={16} box={44} label="Move down" disabled={i === rows.length - 1} onPress={() => onRows(moveRow(rows, i, i + 1))} />
            <IconBtn icon={TrashIcon} size={16} box={44} label="Remove" color={colors.red} onPress={() => remove(row.uid)} />
          </View>
        </View>
      ))}
      <UndoLine undo={undo} onDone={clearUndo} />
      <View style={st.add}>
        {add.map(([label, make]) => (
          <Btn key={label} compact onPress={() => onRows([...rows, make()])} style={{ minHeight: 44, paddingHorizontal: 14 }}>
            <Hi icon={PlusIcon} size={14} color={colors.text} />
            <T size={13}>{label}</T>
          </Btn>
        ))}
      </View>
    </View>
  )
}

const st = StyleSheet.create({
  section: { gap: 10, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.line },
  sectionHead: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  step: { gap: 6, padding: 12, borderRadius: 14, backgroundColor: colors.bg3, borderWidth: 1, borderColor: colors.line },
  other: { borderStyle: 'dashed' },
  tools: { flexDirection: 'row', justifyContent: 'flex-end', marginBottom: -8, marginRight: -8 },
  add: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pre: { padding: 12, borderRadius: 12, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.line, color: colors.text },
})
