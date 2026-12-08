// Which snooze options the app's menus offer: Settings → Chat › Snooze options from the
// chat store's settings, Settings → Tasks › Snooze options from the task board's
// preferences (both loaded with their lists; the drawer loads the board too). Until they
// answer, the defaults, which is what an install that never edited them stores (null).
//
// A native menu is built when the row draws, so each action carries its preset and the
// wake it showed (`snooze:<preset id>@<instant>`); snoozeWake works it out again on the
// press, as the web's menus do (pickSnoozePreset): a duration from the press, a set time
// as shown while it is still ahead.
import { getState as chatState, useChat } from '../../lib/chat/store'
import { pickSnoozePreset, resolveSnoozePresets, snoozePassedMessage, snoozePresetsOrDefault, type SnoozePresetSetting } from '../../lib/snooze/presets'
import { pushError } from '../../lib/toast'
import { getBoard, useBoard } from '../todos/store'

export const chatSnoozePresets = () => snoozePresetsOrDefault(chatState().prefs.snoozePresets, 'chat')
export const useChatSnoozePresets = () => snoozePresetsOrDefault(useChat((s) => s.prefs.snoozePresets), 'chat')
export const taskSnoozePresets = () => snoozePresetsOrDefault(getBoard().preferences.snoozePresets, 'task')
export const useTaskSnoozePresets = () => snoozePresetsOrDefault(useBoard().preferences.snoozePresets, 'task')

const PREFIX = 'snooze:'

/** A menu's preset rows, soonest first: `snooze:<preset>@<ms>`, the label, and the wake time as a subtitle. */
export function snoozeActions(presets: readonly SnoozePresetSetting[], now: Date) {
  return resolveSnoozePresets(now, presets).map((p) => ({ id: `${PREFIX}${p.id}@${p.until}`, title: p.label, subtitle: p.when }))
}

/** Whether a pressed action is one of snoozeActions' rows. */
export const isSnoozeAction = (id: string) => id.startsWith(PREFIX) && id.lastIndexOf('@') > PREFIX.length

/**
 * The wake for a pressed row, or null when it can't be had: a set time that has passed while
 * the menu was open, which says so in a toast ("1:00 PM has passed. Choose another time.").
 */
export function snoozeWake(id: string, presets: readonly SnoozePresetSetting[], now = new Date()): Date | null {
  if (!isSnoozeAction(id)) return null
  const at = id.lastIndexOf('@')
  const presetId = id.slice(PREFIX.length, at)
  const until = Number(id.slice(at + 1))
  if (!Number.isFinite(until)) return null
  const chosen = pickSnoozePreset({ shown: [{ id: presetId, label: '', when: '', until }], id: presetId, now, presets })
  if (!chosen) pushError(snoozePassedMessage(until))
  return chosen ? new Date(chosen.until) : null
}
