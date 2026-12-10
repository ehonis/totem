// Which snooze options the app's menus offer: Settings → Chat › Snooze options from the
// chat store's settings, Settings → Tasks › Snooze options from the task board's
// preferences (both loaded with their lists; the drawer loads the board too). Until they
// answer, the defaults, which is what an install that never edited them stores (null).
//
// A native menu is built when the row draws, so each action carries its preset and the
// wake it showed (`snooze:<preset id>@<instant>`); snoozeWake works it out again on the
// press, as the web's menus do (pickSnoozePreset): a duration from the press, a set time
// as shown while it is still ahead.
import { useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { getT3SnoozePresets } from '../../lib/api'
import { getState as chatState, useChat } from '../../lib/chat/store'
import { pickSnoozePreset, resolveSnoozePresets, snoozePassedMessage, snoozePresetsError, snoozePresetsOrDefault, type SnoozePresetSetting } from '../../lib/snooze/presets'
import { pushError } from '../../lib/toast'
import { getBoard, useBoard } from '../todos/store'

export const chatSnoozePresets = () => snoozePresetsOrDefault(chatState().prefs.snoozePresets, 'chat')
export const useChatSnoozePresets = () => snoozePresetsOrDefault(useChat((s) => s.prefs.snoozePresets), 'chat')
export const taskSnoozePresets = () => snoozePresetsOrDefault(getBoard().preferences.snoozePresets, 'task')
export const useTaskSnoozePresets = () => snoozePresetsOrDefault(useBoard().preferences.snoozePresets, 'task')

// A T3 Code thread's menu offers T3 Code's own Snooze options (the bridge reads them from T3
// Code's settings), else the chat list. Read on first use and whenever the app comes back.
let t3Saved: unknown = null
let t3Read = false
let t3Asking: Promise<void> | null = null
const t3Subs = new Set<() => void>()
function readT3() {
  t3Asking ??= getT3SnoozePresets()
    .then((r) => { t3Read = true; t3Saved = r.presets ?? null; t3Subs.forEach((fn) => fn()) })
    .catch(() => {})
    .finally(() => { t3Asking = null })
  return t3Asking
}
AppState.addEventListener('change', (s) => { if (s === 'active' && t3Read) void readT3() })
const t3OrChat = (chat: readonly SnoozePresetSetting[]) =>
  t3Saved != null && snoozePresetsError(t3Saved) === null ? (t3Saved as SnoozePresetSetting[]) : chat
/**
 * For a menu built on a press: T3 Code's options, waiting for the first read to answer (the chat
 * list when it failed or holds none), so a cold first menu never shows the wrong list. Null when
 * that read takes longer than `wait`: a menu opened later could land on another screen, so the
 * caller asks again (the read carries on, and the next press has it).
 */
export async function t3SnoozePresetsNow(wait = 1_500): Promise<readonly SnoozePresetSetting[] | null> {
  if (!t3Read) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = await Promise.race([readT3().then(() => false), new Promise<boolean>((done) => { timer = setTimeout(() => done(true), wait) })])
    clearTimeout(timer)
    if (late) return null
  }
  return t3OrChat(chatSnoozePresets())
}
export function useT3SnoozePresets() {
  const chat = useChatSnoozePresets()
  useSyncExternalStore((fn) => {
    t3Subs.add(fn)
    if (!t3Read) void readT3()
    return () => { t3Subs.delete(fn) }
  }, () => t3Saved)
  return t3OrChat(chat)
}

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
