// Every HA automation: enable or disable, run now, open the editor. Totem's
// alarms are listed but read-only here; they open the alarm editor.
import React, { memo, useState } from 'react'
import { Hi } from '../icons'
import { pushToast } from '../toast'
import { Switch } from '../components/settings/ui'
import { runHomeAutomation } from './api'
import { BellIcon, ChevronRightIcon, PlayIcon, PlusIcon } from './controls'
import { agoWords, confirmAutomation, isAlarmAutomation, optimisticAutomation } from './state'
import { alarmIdOf } from './alarms/model'
import type { HomeAutomation } from './types'
import type { HomeControl } from './useHome'

// Memoised on the snapshot's automations list, which a light's event leaves alone.
export const AutomationList = memo(function AutomationList({ automations, change, disabled, onEdit, onNew, onAlarms }: {
  automations: HomeAutomation[]
  change: HomeControl['change']
  disabled: boolean
  onEdit: (id: string) => void
  onNew: () => void
  /** An alarm's id opens its editor; none opens the alarms list. */
  onAlarms: (id?: string) => void
}) {
  const [running, setRunning] = useState<string | null>(null)
  const sorted = automations.slice().sort((a, b) => Number(isAlarmAutomation(b)) - Number(isAlarmAutomation(a)) || a.name.localeCompare(b.name))

  const setEnabled = (a: HomeAutomation, enabled: boolean) => void change(
    (s) => optimisticAutomation(s, a.id, { enabled }),
    () => runHomeAutomation(a.id, enabled ? 'enable' : 'disable'),
    `Couldn't ${enabled ? 'enable' : 'disable'} ${a.name}`,
    (s, result) => confirmAutomation(s, a.id, result),
  )
  const run = async (a: HomeAutomation) => {
    setRunning(a.id)
    try {
      await runHomeAutomation(a.id, 'trigger')
      pushToast(`Ran ${a.name}`, 'success')
    } catch (e) {
      pushToast(`Couldn't run ${a.name}: ${e instanceof Error ? e.message : e}`, 'error')
    } finally {
      setRunning(null)
    }
  }

  return (
    <section className="pk-card hm-card hm-autos" aria-label="Automations">
      <div className="hm-card-head">
        <h2 className="hm-h">Automations</h2>
        <span className="hm-count">{automations.length || ''}</span>
        <button type="button" className="pk-btn pk-compact" onClick={onNew} disabled={disabled}><Hi icon={PlusIcon} size={14} /> New</button>
      </div>
      {!automations.length && <p className="hm-empty-line">No automations yet. Make one to turn lights on at a time, at sunset, or when something changes.</p>}
      <ul className="hm-auto-list">
        {sorted.map((a) => {
          const alarm = isAlarmAutomation(a)
          const open = alarm ? () => onAlarms(alarmIdOf(a.id) ?? alarmIdOf(a.entityId) ?? undefined) : a.editable ? () => onEdit(a.id) : undefined
          const meta = alarm ? 'Alarm · opens in Alarms' : !a.editable ? `${agoWords(a.lastTriggered)} · in Home Assistant's YAML` : agoWords(a.lastTriggered)
          return (
            <li key={a.id} className={`hm-auto${a.enabled ? '' : ' disabled'}`}>
              <button type="button" className="hm-auto-main" onClick={open} disabled={!open} title={open ? (alarm ? 'Open in Alarms' : 'Edit') : 'Written in YAML without an id, so it can only be edited in Home Assistant'}>
                {alarm && <span className="hm-auto-icon" aria-hidden><Hi icon={BellIcon} size={16} /></span>}
                <span className="hm-light-text">
                  <span className="hm-name">{a.name}</span>
                  <span className="hm-meta">{meta}</span>
                </span>
                {open && <Hi icon={ChevronRightIcon} size={16} className="hm-chev" />}
              </button>
              {alarm ? (
                <span className="hm-auto-state">{a.enabled ? 'On' : 'Off'}</span>
              ) : (
                <>
                  <button
                    type="button" className="pk-icon-btn pk-compact pk-ghost" onClick={() => void run(a)} disabled={disabled || running === a.id}
                    aria-label={`Run ${a.name} now`} title="Run now"
                  >
                    <Hi icon={PlayIcon} size={16} />
                  </button>
                  <Switch checked={a.enabled} onChange={(v) => setEnabled(a, v)} label={a.name} disabled={disabled} />
                </>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
})
