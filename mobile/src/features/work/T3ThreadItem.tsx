// A T3 Code thread linked to a task, in the drawer beside the chats (web
// work/T3ThreadItem.tsx; which threads, and where, is lib/tasksnav/lists.ts t3InPlay):
// drawn as a chat is, a card in the list or a slim row under its task in By task, but
// a tap opens the thread in T3 Code's app, or on the web without it (lib/t3code.ts).
// Totem cannot see what the thread is doing, so where a chat's card says that, this
// one says "T3 Code ↗". A long-press offers Snooze (here and in T3 Code, which takes it
// out of the list until it wakes), the web, its link and Unlink.
import React from 'react'
import { StyleSheet, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { colors, textAlpha } from '../../theme'
import { T } from '../../ui/Text'
import { Press } from '../../ui/kit'
import { impact, tap } from '../../ui/haptics'
import { showActionTree } from '../../ui/menu'
import { pushError } from '../../lib/toast'
import { linkT3Thread, snoozeT3Thread, unlinkT3Thread } from '../../lib/api'
import { openT3Thread, openT3Web, t3CopyText } from '../../lib/t3code'
import type { T3Row } from '../../lib/tasksnav/lists'
import type { Project } from '../../lib/chat/types'
import { acceptTodo, loadBoard } from '../todos/store'
import { ProjectIcon } from '../chat/ThreadIcon'
import { TI } from '../chat/ui'
import { IconArrowUpRight, IconHome, IconTerminal2 } from '../chat/icons'
import TaskBadge from './TaskBadge'
import { showUndo } from './undoDockState'
import { t3Label } from '../todos/detail/sections'
import { isSnoozeAction, snoozeActions, snoozeWake, t3SnoozePresetsNow } from '../snooze/options'
import { wakeLabel } from '../../lib/todos/board'
import type { T3SnoozeSent, Todo, TodoT3Thread } from '../../lib/todos/types'

const muted80 = 'rgba(138, 145, 163, 0.8)'

async function unlink({ task, thread }: T3Row) {
  try {
    acceptTodo((await unlinkT3Thread(task.ref, thread.id)).todo)
  } catch (e) {
    pushError(e)
    return
  }
  // The drawer's Undo line: the phone shows no info toasts (ui/ToastHost.tsx).
  showUndo({
    id: Date.now(),
    text: `Unlinked ${t3Label(thread)}`,
    action: {
      label: 'Undo',
      run: () => void linkT3Thread(task.ref, thread.webUrl, thread.title || undefined).then(({ todo }) => acceptTodo(todo), pushError),
    },
  })
}

/**
 * Snooze a linked thread here and in T3 Code (or wake it with null), then say so on an Undo
 * line, which puts back what it was. The task page passes its own Undo line and `accept`.
 * The snooze is the thread's, so other tasks linking it change too: the board is read again.
 */
export async function snoozeT3(ref: string, thread: TodoT3Thread, until: Date | null, { undo = showUndo, accept = acceptTodo }: {
  undo?: typeof showUndo; accept?: (todo: Todo) => void
} = {}) {
  const at = thread.snoozedUntil ? Date.parse(thread.snoozedUntil) : NaN
  const before = Number.isFinite(at) && at > Date.now() ? new Date(at) : null
  const save = async (when: Date | null) => {
    const answer = await snoozeT3Thread(ref, thread.id, when)
    accept(answer.todo)
    void loadBoard()
    return answer.t3
  }
  let sent: T3SnoozeSent
  try {
    sent = await save(until)
  } catch (e) {
    pushError(e)
    return
  }
  const label = t3Label(thread)
  const elsewhere = sent.ok ? ''
    : sent.connected === false ? ' (only here: T3 Code is not connected)'
    : sent.pending ? ' (T3 Code gets it when it answers)' : ' (T3 Code gets it on the next try)'
  undo({
    id: Date.now(),
    text: `${until ? `Snoozed ${label} until ${wakeLabel(until, new Date())}` : `${label} is back`}${elsewhere}`,
    // A wake that has passed meanwhile is no snooze to put back (the bridge refuses a past time).
    action: { label: 'Undo', run: () => void save(before && before.getTime() > Date.now() ? before : null).catch(pushError) },
  })
}

/** The snooze times, asked for once Snooze is pressed, so a cold first menu shows T3 Code's own options. */
async function snoozeMenu(row: T3Row, heading: string) {
  const presets = await t3SnoozePresetsNow()
  if (!presets) { pushError(new Error('T3 Code\'s snooze options are still loading. Try Snooze again.')); return }
  setTimeout(() => showActionTree(snoozeActions(presets, new Date()), (id) => {
    tap()
    const until = isSnoozeAction(id) ? snoozeWake(id, presets) : null
    if (until) void snoozeT3(row.task.ref, row.thread, until)
  }, heading), 350)
}

function more(row: T3Row) {
  const { thread } = row
  const asleep = !!thread.snoozedUntil && Date.parse(thread.snoozedUntil) > Date.now()
  showActionTree([
    { id: 'open', title: 'Open in T3 Code' },
    ...(asleep ? [{ id: 'wake', title: 'Wake now (here and in T3 Code)' }] : []),
    { id: 'snooze', title: `${asleep ? 'Snooze again' : 'Snooze'} (here and in T3 Code) …` },
    { id: 'web', title: 'Open on the web' },
    { id: 'copy', title: 'Copy link' },
    { id: 'unlink', title: 'Unlink from the task', attributes: { destructive: true } },
  ], (id) => {
    tap()
    if (id === 'open') void openT3Thread(thread)
    else if (id === 'web') void openT3Web(thread)
    else if (id === 'copy') void Clipboard.setStringAsync(t3CopyText(thread))
    else if (id === 'unlink') void unlink(row)
    else if (id === 'wake') void snoozeT3(row.task.ref, thread, null)
    else if (id === 'snooze') void snoozeMenu(row, asleep ? 'Snooze again' : 'Snooze')
  }, t3Label(thread))
}

export default function T3ThreadItem({ row, card = false, place }: {
  row: T3Row
  /** A card in the list (its task under it), else a slim row under its task. */
  card?: boolean
  /** The task's project or folder for a card's first line; a null project is Home, as for a chat. */
  place?: { project: Project | null; label: string }
}) {
  const { thread, task } = row
  const title = t3Label(thread)
  const press = {
    onPress: () => { tap(); void openT3Thread(thread) },
    onLongPress: () => { impact(); more(row) },
    accessibilityRole: 'link' as const,
    accessibilityLabel: `${title}, T3 Code thread${card ? `, ${place?.label || 'Home'}` : ''}`,
    accessibilityHint: 'Opens in T3 Code. Long-press for more',
  }
  if (!card) {
    return (
      <View style={st.thread}>
        <Press style={st.threadMain} {...press}>
          <TI icon={IconTerminal2} size={16} color={textAlpha(70)} />
          <T size={15} numberOfLines={1} color={textAlpha(86)} style={{ flex: 1 }}>{title}</T>
          <TI icon={IconArrowUpRight} size={14} color={muted80} />
        </Press>
      </View>
    )
  }
  return (
    <View style={st.card}>
      <Press style={st.cardMain} {...press}>
        <View style={st.line}>
          {place?.project ? <ProjectIcon p={place.project} size={12} color={muted80} /> : <TI icon={IconHome} size={12} color={muted80} />}
          <T size={11.5} color={muted80} numberOfLines={1} style={{ flex: 1 }}>{place?.label || 'Home'}</T>
          <View style={st.status}>
            <T size={11.5} color={muted80}>T3 Code</T>
            <TI icon={IconArrowUpRight} size={12} color={muted80} />
          </View>
        </View>
        <View style={st.line}>
          <TI icon={IconTerminal2} size={15} color={textAlpha(70)} />
          <T size={15} numberOfLines={1} color={textAlpha(74)} style={{ flex: 1 }}>{title}</T>
        </View>
      </Press>
      <View style={st.meta} pointerEvents="box-none">
        <TaskBadge taskRef={task.ref} />
      </View>
    </View>
  )
}

// The drawer's chat card and row (features/chat/ChatsNav.tsx st.card, st.thread), so the two read as one list.
const st = StyleSheet.create({
  thread: { flexDirection: 'row', alignItems: 'center', borderRadius: 10, backgroundColor: colors.bg2 },
  threadMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 44, paddingVertical: 6, paddingLeft: 12, paddingRight: 12 },
  card: { borderRadius: 10, marginBottom: 2, backgroundColor: colors.bg2 },
  cardMain: { gap: 3, paddingTop: 8, paddingBottom: 7, paddingLeft: 12, paddingRight: 10 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 0 },
  status: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 2 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, marginTop: -9, paddingTop: 6, paddingBottom: 6, paddingLeft: 12, paddingRight: 4 },
})
