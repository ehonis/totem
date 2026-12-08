// Every HA automation (web/src/home/AutomationList.tsx): switch it on or off, run
// it now, open it in the editor sheet. Totem's alarms are listed and open in Alarms.
import React, { memo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { router } from 'expo-router'
import { colors } from '../../theme'
import { Hi } from '../../lib/icons'
import { runHomeAutomation } from '../../lib/home/api'
import { confirmAutomation, optimisticAutomation } from '../../lib/home/state'
import type { HomeAutomation } from '../../lib/home/types'
import { pushError } from '../../lib/toast'
import { T } from '../../ui/Text'
import { Btn, IconBtn, Press, Toggle } from '../../ui/kit'
import { success } from '../../ui/haptics'
import { homeStore } from './store'
import { automationRow, sortAutomations } from './logic'
import { alarmIdOf } from '../../lib/home/alarms/model'
import { openAlarm, openAlarms } from './alarms/AlarmsScreen'
import { BellIcon, CardHead, ChevronRightIcon, HmCard, PlayIcon, PlusIcon, st as kit } from './parts'

export function openAutomation(id: string) {
  router.push({ pathname: '/home/automation', params: { id } })
}

const setEnabled = (a: HomeAutomation, enabled: boolean) => void homeStore.change(
  (s) => optimisticAutomation(s, a.id, { enabled }),
  () => runHomeAutomation(a.id, enabled ? 'enable' : 'disable'),
  `Couldn't ${enabled ? 'enable' : 'disable'} ${a.name}`,
  // The answer says what HA now holds, so a later failure puts back that, not the old value.
  (s, result) => confirmAutomation(s, a.id, result),
)

// Memoised on the snapshot's automations list, which a light's event leaves alone.
export const AutomationList = memo(function AutomationList({ automations, disabled }: { automations: HomeAutomation[]; disabled: boolean }) {
  const [running, setRunning] = useState<string | null>(null)
  const run = async (a: HomeAutomation) => {
    setRunning(a.id)
    try {
      await runHomeAutomation(a.id, 'trigger')
      success()
    } catch (e) {
      pushError(`Couldn't run ${a.name}: ${e instanceof Error ? e.message : e}`)
    } finally {
      setRunning(null)
    }
  }
  return (
    <HmCard label="Automations" style={{ gap: 4 }}>
      <CardHead
        title="Automations"
        count={automations.length || null}
        right={<Btn title="New" icon={PlusIcon} compact onPress={() => openAutomation('new')} disabled={disabled} style={{ minHeight: 44, paddingHorizontal: 14 }} />}
      />
      {!automations.length
        ? <T size={14} muted lineHeight={20} style={{ paddingVertical: 8 }}>No automations yet. Make one to turn lights on at a time, at sunset, or when something changes.</T>
        : null}
      {sortAutomations(automations).map((a, i) => {
        const row = automationRow(a)
        const text = (
          <>
            {row.alarm ? <Hi icon={BellIcon} size={16} color={colors.amber} /> : null}
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <T size={15} weight={600} numberOfLines={1}>{a.name}</T>
              <T size={13} muted numberOfLines={1}>{row.meta}</T>
            </View>
          </>
        )
        return (
          <View key={a.id} style={[kit.row, i > 0 && kit.rule]}>
            {row.opens ? (
              <Press
                style={[l.main, !a.enabled && l.off]}
                onPress={() => {
                  if (!row.alarm) { openAutomation(a.id); return }
                  const alarmId = alarmIdOf(a.id) ?? alarmIdOf(a.entityId)
                  if (alarmId) openAlarm(alarmId)
                  else openAlarms()
                }}
                accessibilityRole="button"
                accessibilityLabel={`${a.name}, ${row.meta}${a.enabled ? '' : ', off'}`}
                accessibilityHint={row.alarm ? 'Opens the alarm' : 'Opens the editor'}
              >
                {text}
                <Hi icon={ChevronRightIcon} size={16} color={colors.muted} />
              </Press>
            ) : (
              // Not a disabled button: a row that reads as it is, an alarm or a YAML automation.
              <View style={[l.main, !a.enabled && !row.alarm && l.off]} accessible accessibilityLabel={`${a.name}, ${row.meta}`}>
                {text}
              </View>
            )}
            {row.alarm ? (
              <T size={13} weight={600} muted style={{ paddingHorizontal: 8 }}>{a.enabled ? 'On' : 'Off'}</T>
            ) : (
              <>
                <IconBtn icon={PlayIcon} size={18} box={44} onPress={() => void run(a)} disabled={disabled || running === a.id} label={`Run ${a.name} now`} />
                <Toggle value={a.enabled} onChange={(v) => setEnabled(a, v)} disabled={disabled} label={a.name} />
              </>
            )}
          </View>
        )
      })}
    </HmCard>
  )
})

const l = StyleSheet.create({
  main: { flex: 1, minWidth: 0, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
  // A switched-off automation is quieter; its switch says Off.
  off: { opacity: 0.6 },
})
