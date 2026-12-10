// Which snooze options the web's menus offer right now. Chats read Settings → Chat ›
// Snooze options from the chat store's settings; sheet rows read Settings → Tasks › Snooze
// options from the task preferences, fetched on first use and replaced when that pane
// saves. Both are read again whenever the page wakes (onChatWake), so a list edited on the
// phone reaches an open tab, and a task read that failed is tried again by the next menu
// or wake. Until either has answered, the menus offer the defaults, which is also what an
// install that never edited them stores (null).
import { useSyncExternalStore } from 'react'
import { getTodoPreferences } from '../api'
import { getState as chatState, loadPrefs, onChatWake, useChat } from '../chat/store'
import { snoozePresetsOrDefault, type SnoozePresetSetting } from './presets'

export const chatSnoozePresets = (): readonly SnoozePresetSetting[] => snoozePresetsOrDefault(chatState().prefs.snoozePresets, 'chat')
export const useChatSnoozePresets = (): readonly SnoozePresetSetting[] => snoozePresetsOrDefault(useChat((s) => s.prefs.snoozePresets), 'chat')

let taskSaved: unknown = null
/** Whether the task list has been read (or saved) since load; a failed read leaves it false. */
let taskRead = false
let asking: Promise<void> | null = null
const subs = new Set<() => void>()

// Saves begun so far: a read that a save began after may answer with the list from before it,
// after the save's own answer, and is dropped rather than put back.
let taskSaves = 0

function adopt(value: unknown) {
  taskRead = true
  taskSaved = value ?? null
  subs.forEach((fn) => fn())
}

/** Settings → Tasks is saving the list: any read already out is older than this save. */
export function taskSnoozeSaveStarted() { taskSaves += 1 }

/** The task list as saved (null: the defaults), after Settings → Tasks saves it. */
export function setTaskSnoozePresets(value: unknown) {
  taskSaves += 1
  adopt(value)
}

/** Read the task list from the bridge; one read at a time, and a failure keeps what is shown. */
export function readTaskSnoozePresets(): Promise<void> {
  const began = taskSaves
  asking ??= getTodoPreferences()
    .then((r) => { if (began === taskSaves) adopt(r.preferences.snoozePresets) })
    .catch(() => {})
    .finally(() => { asking = null })
  return asking
}

onChatWake(() => {
  void loadPrefs()
  // Only once a task menu has wanted the list: a page that never shows one never asks.
  if (subs.size || taskRead) void readTaskSnoozePresets()
})

export function useTaskSnoozePresets(): readonly SnoozePresetSetting[] {
  const saved = useSyncExternalStore((fn) => {
    subs.add(fn)
    if (!taskRead) void readTaskSnoozePresets()
    return () => { subs.delete(fn) }
  }, () => taskSaved, () => taskSaved)
  return snoozePresetsOrDefault(saved, 'task')
}
