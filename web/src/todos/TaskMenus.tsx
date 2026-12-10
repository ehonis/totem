// The menus a task row, a shortcut (d, p) and the detail pane share, so a task is
// rescheduled or reprioritised the same way from every door, and a sheet row is
// snoozed (for the owner only) the same way wherever it is listed.
import React, { useState } from 'react'
import { Hi, ArrowUturnLeftIcon, CalendarDaysIcon, FlagIcon, SunIcon } from '../icons'
import Menu, { type Flyout, type MenuEntry } from './Menu'
import { DUE_WHEN_DETAIL, DUE_WHEN_LABEL, DUE_WHEN_ORDER, dueChange, dueDateChoices, localDateTimeKey } from './format'
import { pickSnoozePreset, resolveSnoozePresets, snoozePassedMessage, type SnoozePresetSetting } from '../snooze/presets'
import { pushError } from '../toast'
import { useTaskSnoozePresets } from '../snooze/settings'
import { wakeLabel } from './board'
import { priorityLabel, type DueWhen, type Todo } from './types'
import type { SnoozeSubject } from '../work/groups'
import { DUE_WHEN_ICON } from './taskIcons'
import { repeatWords } from './TaskRow'

interface Common {
  anchor: HTMLElement | null
  point?: { x: number; y: number } | null
  /** Set when it flies out of another menu (a task's right-click menu). */
  flyout?: Flyout
  onClose: () => void
  now: Date
}

const realClock = () => new Date()

/** A sheet row's snooze menu, with Settings → Tasks › Snooze options. */
export function SnoozeMenu(props: Omit<React.ComponentProps<typeof PresetSnoozeMenu>, 'presets' | 'heading'>) {
  return <PresetSnoozeMenu {...props} presets={useTaskSnoozePresets()} />
}

/** The snooze menu over a given list of options (a T3 Code thread's are T3 Code's own, work/T3Threads.tsx). */
export function PresetSnoozeMenu({ todo, anchor, point, flyout, onClose, now, clock = realClock, onSnooze, onWake, presets, heading = 'Snooze' }: Common & {
  /** A sheet row (work/groups.ts snoozeSubject); tasks are not snoozed. */
  todo: SnoozeSubject
  /**
   * The time now, read as the menu opens and again on the pick. `now` is the page's minute tick,
   * which can be a minute old: a menu built from it offered 1:00 PM at 1:00:40 and snoozed into
   * the past, and "In 1 hour" counted from the tick. The Tasks page passes its own clock (tests fix it).
   */
  clock?: () => Date
  onSnooze: (until: Date) => void
  onWake: () => void
  /** The options it offers. */
  presets: readonly SnoozePresetSetting[]
  /** What it says above them. */
  heading?: string
}) {
  const [custom, setCustom] = useState('')
  const at = custom ? new Date(custom) : null
  const valid = at && !Number.isNaN(at.getTime()) && at > now
  const snoozed = Boolean(todo.snoozedUntil && new Date(todo.snoozedUntil) > now)
  // The options, worked out as the menu opens.
  const [opened] = useState(clock)
  const shown = resolveSnoozePresets(opened, presets)
  const items: MenuEntry[] = [
    { heading: snoozed ? `Snoozed until ${wakeLabel(new Date(todo.snoozedUntil!), now)}` : heading },
    ...shown.map((option) => ({
      key: option.id, label: option.label, detail: option.when, onSelect: () => {
        const chosen = pickSnoozePreset({ shown, id: option.id, now: clock(), presets })
        if (chosen) onSnooze(new Date(chosen.until))
        else pushError(snoozePassedMessage(option.until))
      },
    })),
    ...(snoozed ? ['separator' as const, { key: 'wake', label: 'Wake now', icon: SunIcon, onSelect: onWake }] : []),
  ]
  return (
    <Menu
      anchor={anchor} point={point} flyout={flyout} label={`Snooze ${todo.title}`} onClose={onClose} items={items}
      footer={(
        <form className="tk-menu-custom" onSubmit={(event) => { event.preventDefault(); if (valid) { onSnooze(at!); onClose() } }}>
          <label htmlFor={`tk-snooze-${todo.id}`}>Pick a time</label>
          <input id={`tk-snooze-${todo.id}`} type="datetime-local" min={localDateTimeKey(now)} value={custom} onChange={(event) => setCustom(event.target.value)} />
          <button type="submit" className="btn compact" disabled={!valid}>Snooze</button>
        </form>
      )}
    />
  )
}

/** A task's due date and its part of the day: every pick hands back both, through format.ts dueChange. */
export function DueMenu({ dueDate, dueWhen = null, status, title, idKey, anchor, point, flyout, onClose, now, onDue }: Common & {
  dueDate: string | null
  dueWhen?: DueWhen | null
  status?: Todo['status']
  title: string
  idKey: string
  onDue: (due: { dueDate: string | null; dueWhen: DueWhen | null }) => void
}) {
  const [custom, setCustom] = useState(dueDate ?? '')
  const current = { dueDate, dueWhen, status }
  const pick = (change: { dueDate?: string | null; dueWhen?: DueWhen | null }) => onDue(dueChange(current, change, now))
  const items: MenuEntry[] = [
    { heading: 'Due date' },
    ...dueDateChoices(now).map((option) => ({
      key: option.label, label: option.label, detail: option.detail, checked: dueDate === option.key, onSelect: () => pick({ dueDate: option.key }),
    })),
    { heading: 'Time of day' },
    ...DUE_WHEN_ORDER.map((when) => ({
      key: `when-${when}`, label: DUE_WHEN_LABEL[when], detail: DUE_WHEN_DETAIL[when], icon: DUE_WHEN_ICON[when],
      checked: dueWhen === when, onSelect: () => pick({ dueWhen: when }),
    })),
    ...(dueWhen ? [{ key: 'when-any', label: 'Any time', detail: 'That day', checked: false, onSelect: () => pick({ dueWhen: null }) }] : []),
    ...(dueDate ? ['separator' as const, { key: 'clear', label: 'Remove due date', icon: ArrowUturnLeftIcon, onSelect: () => pick({ dueDate: null }) }] : []),
  ]
  return (
    <Menu
      anchor={anchor} point={point} flyout={flyout} label={`Due date for ${title}`} onClose={onClose} items={items}
      footer={(
        <form className="tk-menu-custom" onSubmit={(event) => { event.preventDefault(); if (custom) { pick({ dueDate: custom }); onClose() } }}>
          <label htmlFor={`tk-due-${idKey}`}><Hi icon={CalendarDaysIcon} size={13} /> Pick a date</label>
          <input id={`tk-due-${idKey}`} type="date" value={custom} onChange={(event) => setCustom(event.target.value)} />
          <button type="submit" className="btn compact" disabled={!custom || custom === dueDate}>Set</button>
        </form>
      )}
    />
  )
}

/** P1 (stored 4) first; "No priority" is P4. */
export const PRIORITIES: readonly Todo['priority'][] = [4, 3, 2, 1]
export const priorityName = (priority: Todo['priority']) => (priority === 1 ? 'No priority' : priorityLabel(priority))

export function PriorityMenu({ priority, title, anchor, point, flyout, onClose, onPriority }: Omit<Common, 'now'> & {
  priority: Todo['priority']
  title: string
  onPriority: (priority: Todo['priority']) => void
}) {
  return (
    <Menu
      anchor={anchor} point={point} flyout={flyout} label={`Priority for ${title}`} onClose={onClose} width={220}
      items={[
        { heading: 'Priority' },
        ...PRIORITIES.map((value) => ({
          key: String(value), label: priorityName(value), icon: FlagIcon, iconClass: `tk-prio-${5 - value}`,
          checked: priority === value, onSelect: () => onPriority(value),
        })),
      ]}
    />
  )
}

export const REPEATS = ['', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly'] as const

/** How often a task repeats, or not at all; a rule the menu does not list is kept as a choice. */
export function RepeatMenu({ recurrence, title, anchor, point, flyout, onClose, onRepeat }: Omit<Common, 'now'> & {
  recurrence: string | null
  title: string
  onRepeat: (recurrence: string | null) => void
}) {
  const current = recurrence ?? ''
  const values: string[] = [...REPEATS, ...(current && !(REPEATS as readonly string[]).includes(current) ? [current] : [])]
  return (
    <Menu
      anchor={anchor} point={point} flyout={flyout} label={`Repeat ${title}`} onClose={onClose} width={220}
      items={[{ heading: 'Repeat' }, ...values.map((value) => ({
        key: value || 'none', label: value ? `Every ${repeatWords(value).replace(/^every /, '')}` : 'Does not repeat',
        checked: current === value, onSelect: () => { if (current !== value) onRepeat(value || null) },
      }))]}
    />
  )
}
