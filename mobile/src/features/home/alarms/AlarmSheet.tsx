// One alarm's editor, a full-height sheet (web/src/home/alarms/AlarmsView.tsx Editor):
// the form with More, Save in the head, Delete at the foot. Leaving with an unsaved
// edit asks first. A new alarm opens with More out and the quick add's draft.
import React, { useEffect, useMemo, useState } from 'react'
import { View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { AuthError } from '../../../lib/api'
import { clearSecretStored } from '../../../lib/connection'
import { awayDaysOf, blankAlarm, inSentence, nextWords, normalizeAlarm, sameAlarm, specOf, timeWords } from '../../../lib/home/alarms/model'
import type { AlarmSpec } from '../../../lib/home/alarms/types'
import { pushError } from '../../../lib/toast'
import { T } from '../../../ui/Text'
import { Btn, Spinner } from '../../../ui/kit'
import { confirm } from '../../../ui/menu'
import { success } from '../../../ui/haptics'
import { SheetFrame } from '../../productivity/SheetFrame'
import { useDiscardGuard } from '../../settings/ui'
import { useHomeLive } from '../store'
import { TrashIcon } from '../parts'
import { deleteAlarm, listAlarms } from './api'
import AlarmForm, { useProblem } from './AlarmForm'
import { saveFromSheet, takePendingDraft } from './AlarmsScreen'
import { announceAlarm, useMinute, uses24h, zoneOf } from './useAlarms'
import type { AlarmsPayload } from '../../../lib/home/alarms/types'

const words = (e: unknown) => (e instanceof Error ? e.message : String(e))
const filled = (spec: AlarmSpec) => { try { return normalizeAlarm(spec) } catch { return spec } }

export default function AlarmSheet() {
  const { id = 'new' } = useLocalSearchParams<{ id: string }>()
  const isNew = id === 'new'
  const home = useHomeLive()
  const [pending] = useState(() => takePendingDraft())
  const [list, setList] = useState<AlarmsPayload | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [initial, setInitial] = useState<AlarmSpec | null>(() => (isNew ? filled(pending ?? blankAlarm()) : null))
  const [draft, setDraft] = useState<AlarmSpec | null>(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const now = useMinute()
  const clock24 = useMemo(uses24h, [])
  const tz = zoneOf(list)

  useEffect(() => {
    let cancelled = false
    listAlarms().then((d) => {
      if (cancelled) return
      setList(d)
      if (isNew) return
      const alarm = d.alarms.find((a) => a.id === id)
      if (!alarm) { setLoadError('This alarm isn\'t in Totem any more. It may have been deleted on another device.'); return }
      const spec = filled(specOf(alarm))
      setInitial(spec)
      setDraft(spec)
    }).catch((e) => {
      if (e instanceof AuthError) void clearSecretStored()
      else if (!cancelled) setLoadError(words(e))
    })
    return () => { cancelled = true }
  }, [id, isNew])

  // An untouched new alarm closes without asking; Add still saves it.
  const changed = Boolean(draft && initial && !sameAlarm(draft, initial))
  useDiscardGuard(changed && !done)
  useEffect(() => { if (done) router.back() }, [done])
  const problem = useProblem(draft ?? blankAlarm(), now, tz)

  const save = async () => {
    if (!draft || problem) return
    setSaving(true)
    setError(null)
    try {
      await saveFromSheet(draft, isNew, initial)
      success()
      setDone(true)
    } catch (e) {
      if (e instanceof AuthError) void clearSecretStored()
      else setError(words(e))
    } finally {
      setSaving(false)
    }
  }
  const remove = async () => {
    if (!(await confirm('Delete this alarm?', { message: 'It is removed from Home Assistant too.' }))) return
    setSaving(true)
    try {
      await deleteAlarm(id)
      success()
      announceAlarm({ removed: id })
      setDone(true)
    } catch (e) {
      if (e instanceof AuthError) void clearSecretStored()
      else pushError(`Couldn't delete: ${words(e)}`)
    } finally {
      setSaving(false)
    }
  }

  const close = () => router.back()
  const w = draft ? nextWords({ ...draft, nextAt: null }, now, tz, { clock24, awayDays: awayDaysOf(list) }) : null
  const title = isNew ? 'New alarm' : draft ? draft.label || `${timeWords(draft.time, clock24)} alarm` : 'Alarm'
  const kicker = w ? (w.skipped ? `${w.skipped} · then ${inSentence(w.when)}` : w.until ? `${w.when} · ${w.until}` : w.when) : 'Alarm'
  const saveBtn = <Btn title={saving ? 'Saving…' : isNew ? 'Add' : 'Save'} kind="primary" compact disabled={!draft || saving || Boolean(problem) || (!isNew && !changed)} onPress={() => void save()} style={{ minHeight: 44, paddingHorizontal: 16 }} />

  if (loadError) return <SheetFrame kicker="Alarm" title="Alarm" onClose={close}><T muted lineHeight={20}>{loadError}</T></SheetFrame>
  if (!draft) return <SheetFrame kicker="Alarm" title={title} onClose={close}><Spinner label="Loading…" /></SheetFrame>
  return (
    <SheetFrame kicker={kicker} title={title} onClose={close} headerAction={saveBtn}>
      <AlarmForm draft={draft} onChange={(d) => { setDraft(d); setError(null) }} tz={tz} now={now} entities={home.home.snapshot?.entities ?? []} media={home.home.snapshot?.media ?? []} error={error} expanded={isNew} />
      {!isNew ? (
        <View style={{ paddingTop: 8 }}>
          <Btn title="Delete alarm" icon={TrashIcon} kind="danger" disabled={saving} onPress={() => void remove()} style={{ minHeight: 44 }} />
        </View>
      ) : null}
    </SheetFrame>
  )
}
