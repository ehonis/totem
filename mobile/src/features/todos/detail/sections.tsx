// The task page below its fields: notes (append-only), related tasks, the linked
// GitHub issue, the T3 Code threads working on it, and the task's history.
import React, { useEffect, useState } from 'react'
import { StyleSheet, TextInput, View, type LayoutChangeEvent } from 'react-native'
import { MenuView, type MenuAction } from '@react-native-menu/menu'
import { colors, fonts, radius } from '../../../theme'
import { T } from '../../../ui/Text'
import IconBrandGithub from '@tabler/icons-react-native/dist/esm/icons/IconBrandGithub.mjs'
import { Btn, IconBtn, Press } from '../../../ui/kit'
import { tap } from '../../../ui/haptics'
import * as Clipboard from 'expo-clipboard'
import {
  Hi, ArrowTopRightOnSquareIcon, ArrowUpSolidIcon, CommandLineIcon, EllipsisHorizontalIcon, LinkIcon, PlusIcon, XMarkIcon,
} from '../../../lib/icons'
import { looksLikeT3Link, t3ChoiceLink, type IssueState, type T3ThreadChoice, type T3ThreadSearch, type Todo, type TodoIssueLink, type TodoT3Thread } from '../../../lib/todos/types'
import { searchT3Threads } from '../../../lib/api'
import { ago } from '../../../lib/chat/settle'
import { openT3Thread, openT3Web, t3CopyText } from '../../../lib/t3code'
import { wakeLabel } from '../../../lib/todos/board'
import { isSnoozeAction, snoozeActions, snoozeWake, useT3SnoozePresets } from '../../snooze/options'
import { openUrl } from '../../../lib/siblingApps'
import { historyRows } from './model'
import { SectionTitle, whenLabel } from './bits'
import { StatusDot } from './CompleteCircle'
import { ISSUE_COLOR, readIssueLink } from '../issueLink'

export function NotesSection({ notes, draft, onDraft, onSend, sending, inputRef, onLayout, feedback }: {
  notes: Todo['notes']
  draft: string
  onDraft: (value: string) => void
  onSend: () => void
  sending: boolean
  inputRef: React.Ref<TextInput>
  onLayout?: (event: LayoutChangeEvent) => void
  feedback: React.ReactNode
}) {
  const canSend = Boolean(draft.trim()) && !sending
  return (
    <View style={st.section} onLayout={onLayout}>
      <SectionTitle title="Notes" aside={notes.length ? 'Append-only' : undefined} />
      {notes.length ? (
        <View style={st.timeline}>
          {notes.map((item, index) => (
            <View key={item.id} style={st.note}>
              <View style={st.rail}>
                <View style={st.railDot} />
                {index < notes.length - 1 ? <View style={st.railLine} /> : null}
              </View>
              <View style={{ flex: 1, gap: 3, paddingBottom: index < notes.length - 1 ? 14 : 0 }}>
                <T size={15} lineHeight={21} selectable>{item.body}</T>
                <T size={12} muted>{whenLabel(item.createdAt)}</T>
              </View>
            </View>
          ))}
        </View>
      ) : <T size={14} muted>Notes are kept in order and never rewritten. Add the first below.</T>}
      <View style={st.compose}>
        <TextInput
          ref={inputRef}
          value={draft}
          onChangeText={onDraft}
          placeholder="Add a note"
          placeholderTextColor={colors.muted}
          selectionColor={colors.accent}
          keyboardAppearance="dark"
          accessibilityLabel="New note"
          // A note may run to several lines; the arrow sends it.
          multiline
          style={st.composeInput}
        />
        <Press
          haptic
          onPress={onSend}
          disabled={!canSend}
          hitSlop={6}
          style={[st.send, canSend && { backgroundColor: colors.accent }]}
          accessibilityRole="button"
          accessibilityLabel="Append note"
        >
          <Hi icon={ArrowUpSolidIcon} size={16} color={canSend ? colors.white : colors.muted} />
        </Press>
      </View>
      {feedback}
    </View>
  )
}

export function RelatedSection({ relations, relatable, onOpen, onRelate, onUnlink, busy, feedback }: {
  relations: Todo['relations']
  relatable: Todo[]
  onOpen: (id: string) => void
  onRelate: (id: string) => void
  onUnlink: (id: string) => void
  busy: boolean
  feedback: React.ReactNode
}) {
  const actions: MenuAction[] = relatable.length
    ? relatable.map((item) => ({ id: item.id, title: item.title }))
    : [{ id: '', title: 'No other tasks to relate', attributes: { disabled: true } }]
  return (
    <View style={st.section}>
      <SectionTitle title="Related tasks" aside={relations.length || undefined} />
      {relations.map((relation) => (
        <View key={relation.id} style={st.relation}>
          <Press onPress={() => onOpen(relation.id)} style={st.relationBody} accessibilityRole="button" accessibilityLabel={`Open ${relation.title}`}>
            <StatusDot status={relation.status} />
            <T size={15} numberOfLines={2} style={{ flex: 1 }} color={relation.status === 'done' ? colors.muted : colors.text}>{relation.title}</T>
          </Press>
          <IconBtn icon={XMarkIcon} size={16} box={44} color={colors.muted} label={`Remove relation to ${relation.title}`} disabled={busy} onPress={() => onUnlink(relation.id)} />
        </View>
      ))}
      <MenuView title="Relate a task" actions={actions} themeVariant="dark" onPressAction={({ nativeEvent }) => { if (nativeEvent.event) { tap(); onRelate(nativeEvent.event) } }}>
        <View style={[st.addRow, busy && { opacity: 0.5 }]} accessibilityRole="button" accessibilityLabel="Relate a task">
          <Hi icon={PlusIcon} size={16} color={colors.accent} />
          <T size={15} color={colors.accent}>Relate a task</T>
        </View>
      </MenuView>
      {feedback}
    </View>
  )
}

/**
 * The task's GitHub issue: a plain link (no sync; the issue does not decide when the
 * task is done) with its live open/closed state once read, set or cleared here.
 */
export function IssueLinkSection({ link, state, onSave, busy, feedback, disabled }: {
  link: TodoIssueLink | null
  state: IssueState | undefined
  /** A link to set, or null to clear it. Resolves true once the bridge took it. */
  onSave: (url: string | null) => Promise<boolean>
  busy: boolean
  feedback: React.ReactNode
  disabled?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [problem, setProblem] = useState('')
  const start = () => { tap(); setText(link?.url ?? ''); setProblem(''); setEditing(true) }
  async function save() {
    const read = readIssueLink(text)
    if ('error' in read) { setProblem(read.error); return }
    setProblem('')
    if (await onSave(read.url)) setEditing(false)
  }
  return (
    <View style={st.section}>
      <SectionTitle title="GitHub issue" />
      {link && !editing ? (
        <View style={st.relation}>
          <Press onPress={() => void openUrl(link.url)} style={st.relationBody} accessibilityRole="link"
            accessibilityLabel={`Open issue ${link.repo}#${link.number}${state ? `, ${state.state}` : ''}${state?.title ? `: ${state.title}` : ''}`}>
            <IconBrandGithub size={18} color={colors.text} strokeWidth={1.8} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size={15} numberOfLines={1}>
                {`${link.repo}#${link.number}`}
                {state ? <T size={15} color={ISSUE_COLOR[state.state]}>{`  ${state.state === 'open' ? 'Open' : 'Closed'}`}</T> : null}
              </T>
              {state?.title ? <T size={13} muted numberOfLines={2}>{state.title}</T> : null}
            </View>
            <Hi icon={ArrowTopRightOnSquareIcon} size={14} color={colors.accent} />
          </Press>
        </View>
      ) : null}
      {editing ? (
        <View style={{ gap: 8 }}>
          <TextInput
            value={text}
            onChangeText={(value) => { setText(value); if (problem) setProblem('') }}
            placeholder="https://github.com/owner/repo/issues/12"
            placeholderTextColor={colors.muted}
            selectionColor={colors.accent}
            keyboardAppearance="dark"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="done"
            autoFocus
            onSubmitEditing={() => void save()}
            accessibilityLabel="GitHub issue link"
            style={st.linkInput}
          />
          {problem ? <T size={13} color="#ff9caf">{problem}</T> : null}
          <View style={st.btnRow}>
            <Btn title="Cancel" onPress={() => { setEditing(false); setProblem('') }} disabled={busy} style={[st.btn, { flex: 1 }]} />
            <Btn kind="primary" title="Save link" loading={busy} disabled={!text.trim()} onPress={() => void save()} style={[st.btn, { flex: 1 }]} />
          </View>
        </View>
      ) : disabled ? null : (
        <View style={st.btnRow}>
          <Press onPress={start} style={[st.addRow, { flex: 1 }]} accessibilityRole="button" accessibilityLabel={link ? 'Change the issue link' : 'Link a GitHub issue'}>
            <Hi icon={link ? LinkIcon : PlusIcon} size={16} color={colors.accent} />
            <T size={15} color={colors.accent}>{link ? 'Change link' : 'Link a GitHub issue'}</T>
          </Press>
          {link ? (
            <Press onPress={() => { tap(); void onSave(null) }} disabled={busy} style={st.addRow} accessibilityRole="button" accessibilityLabel="Remove the issue link. The issue is unchanged">
              <T size={15} color="#f0879e">{busy ? 'Removing…' : 'Remove'}</T>
            </Press>
          ) : null}
        </View>
      )}
      {feedback}
    </View>
  )
}

export const t3Label = (thread: Pick<TodoT3Thread, 'title' | 'threadId'>) =>
  thread.title || `T3 Code thread ${thread.threadId.slice(0, 8)}`

/**
 * T3 Code's threads matching `query` (recent ones when it is empty), for the link picker:
 * asked a beat after the owner stops typing, and not at all while `off` or for a pasted link.
 */
function useT3ThreadSearch(query: string, off: boolean) {
  // Each answer keeps the words it was for: a list for older words is never picked from.
  const [found, setFound] = useState<(T3ThreadSearch & { query: string }) | null>(null)
  // A failure keeps the words it was for too: words not yet answered are still being searched.
  const [failed, setFailed] = useState<{ query: string; kind: 'failed' | 'unconnected' } | null>(null)
  const pasting = looksLikeT3Link(query)
  const words = query.trim()
  useEffect(() => {
    if (off) { setFound(null); return }
    if (pasting) return
    // An earlier failure for these same words is no answer for this search.
    setFailed(null)
    let current = true
    const timer = setTimeout(async () => {
      try {
        const answer = await searchT3Threads(words)
        if (current) { setFound({ ...answer, query: words }); setFailed(null) }
      } catch (e) {
        if (current) { setFound(null); setFailed({ query: words, kind: (e as { code?: string })?.code === 'T3_LOOKUP_UNAVAILABLE' ? 'unconnected' : 'failed' }) }
      }
    }, words ? 300 : 0)
    return () => { current = false; clearTimeout(timer) }
  }, [off, pasting, words])
  const answered = pasting || found?.query !== words ? null : found
  const state = pasting || answered ? 'idle' as const : failed?.query === words ? failed.kind : 'searching' as const
  return { found: answered, state }
}

/**
 * The T3 Code threads working on the task: a tap opens one in T3 Code's app (or on the
 * web without it), "…" snoozes (here and in T3 Code), copies or unlinks it. Linked by
 * picking it from T3 Code's threads (searched by title on every machine T3 Code reaches),
 * or by pasting what T3 Code's thread menu copies: Copy → Thread ID (the bridge finds its
 * machine and title) or Copy → Thread.
 */
export function T3ThreadsSection({ threads, onLink, onUnlink, onSnooze, busy, feedback, disabled }: {
  threads: TodoT3Thread[]
  /** Resolves true once the bridge took it; the page shows the refusal in `feedback`. */
  onLink: (link: string, title?: string) => Promise<boolean>
  onUnlink: (thread: TodoT3Thread) => void
  /** Snooze it here and in T3 Code, or wake it (null). */
  onSnooze?: (thread: TodoT3Thread, until: Date | null) => void
  busy: boolean
  feedback: React.ReactNode
  disabled?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const presets = useT3SnoozePresets()
  const now = new Date()
  const { found, state } = useT3ThreadSearch(text, !editing)
  const linked = new Set(threads.map((t) => `${t.environmentId}/${t.threadId}`))
  const choices = (found?.threads ?? []).filter((c) => !linked.has(`${c.environmentId}/${c.threadId}`)).slice(0, 12)
  async function pick(choice: T3ThreadChoice) {
    tap()
    if (await onLink(t3ChoiceLink(choice), choice.title || undefined)) { setEditing(false); setText('') }
  }
  const asleep = (thread: TodoT3Thread) => {
    const at = thread.snoozedUntil ? Date.parse(thread.snoozedUntil) : NaN
    return Number.isFinite(at) && at > now.getTime() ? new Date(at) : null
  }
  async function save(value = text) {
    if (!value.trim()) return
    // Words typed to search link the top match; a link or id is linked as it is.
    if (!looksLikeT3Link(value) && choices[0]) { void pick(choices[0]); return }
    // Words still being searched for wait for their list (Done again once it is in).
    if (!looksLikeT3Link(value) && state === 'searching') return
    if (await onLink(value.trim())) { setEditing(false); setText('') }
  }
  async function pasteAndLink() {
    tap()
    const pasted = (await Clipboard.getStringAsync().catch(() => '')).trim()
    if (!pasted) { setEditing(true); return }
    setText(pasted)
    if (!(await onLink(pasted))) setEditing(true)
    else setText('')
  }
  return (
    <View style={st.section}>
      <SectionTitle title="T3 Code" aside={threads.length || undefined} />
      {threads.map((thread) => (
        <View key={thread.id} style={st.relation}>
          <Press onPress={() => { tap(); void openT3Thread(thread) }} style={st.relationBody} accessibilityRole="link" accessibilityLabel={`Open ${t3Label(thread)} in T3 Code`}>
            <Hi icon={CommandLineIcon} size={18} color={asleep(thread) ? colors.muted : colors.text} />
            <View style={{ flex: 1 }}>
              <T size={15} numberOfLines={2} color={asleep(thread) ? colors.muted : undefined}>{t3Label(thread)}</T>
              {asleep(thread) && <T size={12.5} color={colors.muted}>Snoozed until {wakeLabel(asleep(thread)!, now)}</T>}
            </View>
            <Hi icon={ArrowTopRightOnSquareIcon} size={14} color={colors.accent} />
          </Press>
          <MenuView
            title={t3Label(thread)}
            themeVariant="dark"
            actions={[
              ...(onSnooze && !disabled
                ? [
                  ...(asleep(thread) ? [{ id: 'wake', title: 'Wake now', image: 'alarm' }] : []),
                  { id: 'snooze', title: asleep(thread) ? 'Snooze longer' : 'Snooze', subtitle: 'Here and in T3 Code', image: 'clock', subactions: snoozeActions(presets, new Date()) },
                ]
                : []),
              { id: 'web', title: 'Open on the web' },
              { id: 'copy', title: 'Copy link' },
              ...(disabled ? [] : [{ id: 'unlink', title: 'Unlink', attributes: { destructive: true } }]),
            ]}
            onPressAction={({ nativeEvent }) => {
              tap()
              if (nativeEvent.event === 'web') void openT3Web(thread)
              else if (nativeEvent.event === 'copy') void Clipboard.setStringAsync(t3CopyText(thread))
              else if (nativeEvent.event === 'unlink') onUnlink(thread)
              else if (nativeEvent.event === 'wake') onSnooze?.(thread, null)
              else if (isSnoozeAction(nativeEvent.event)) {
                const until = snoozeWake(nativeEvent.event, presets)
                if (until) onSnooze?.(thread, until)
              }
            }}
          >
            <View style={st.menuBtn} accessibilityRole="button" accessibilityLabel={`More for ${t3Label(thread)}`}>
              <Hi icon={EllipsisHorizontalIcon} size={18} color={colors.muted} />
            </View>
          </MenuView>
        </View>
      ))}
      {editing ? (
        <View style={{ gap: 8 }}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="Search T3 Code threads, or paste a link"
            placeholderTextColor={colors.muted}
            selectionColor={colors.accent}
            keyboardAppearance="dark"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            autoFocus
            onSubmitEditing={() => void save()}
            accessibilityLabel="Search T3 Code threads, or paste a link"
            style={st.linkInput}
          />
          {choices.map((choice) => (
            <Press
              key={`${choice.environmentId}/${choice.threadId}`}
              onPress={() => void pick(choice)}
              disabled={busy}
              style={st.relationBody}
              accessibilityRole="button"
              accessibilityLabel={`Link ${choice.title || 'the thread'} (${choice.machine})`}
            >
              <Hi icon={CommandLineIcon} size={18} color={colors.muted} />
              <View style={{ flex: 1 }}>
                <T size={15} numberOfLines={1}>{choice.title || `Thread ${choice.threadId.slice(0, 8)}`}</T>
                <T size={12.5} color={colors.muted} numberOfLines={1}>
                  {[
                    choice.machine,
                    choice.snoozedUntil ? 'snoozed' : choice.settled ? 'settled' : null,
                    choice.updatedAt ? ago(Date.parse(choice.updatedAt), now.getTime()) : null,
                  ].filter(Boolean).join(' · ')}
                </T>
              </View>
            </Press>
          ))}
          {state === 'searching' && !choices.length && <T size={13} color={colors.muted}>Searching T3 Code…</T>}
          {state === 'failed' && <T size={13} color={colors.muted}>T3 Code could not be searched. Paste a thread's link instead.</T>}
          {state === 'unconnected' && <T size={13} color={colors.muted}>Searching needs the T3 Code connection (Settings → Connections). Paste a thread's link instead.</T>}
          {state === 'idle' && found && !choices.length && (
            <T size={13} color={colors.muted}>{text.trim() ? `No T3 Code thread called "${text.trim()}".` : 'No T3 Code threads to link.'}</T>
          )}
          {state === 'idle' && found && found.unreachable.length > 0 && (
            <T size={13} color={colors.muted}>Could not reach {found.unreachable.join(', ')}.</T>
          )}
          <View style={st.btnRow}>
            <Btn title="Cancel" onPress={() => { setEditing(false); setText('') }} disabled={busy} style={[st.btn, { flex: 1 }]} />
            <Btn kind="primary" title="Link thread" loading={busy} disabled={!text.trim()} onPress={() => void save()} style={[st.btn, { flex: 1 }]} />
          </View>
        </View>
      ) : disabled ? null : (
        <View style={st.btnRow}>
          <Press onPress={() => void pasteAndLink()} disabled={busy} style={[st.addRow, { flex: 1 }]} accessibilityRole="button" accessibilityLabel="Link the T3 Code thread whose ID or link you copied">
            <Hi icon={PlusIcon} size={16} color={colors.accent} />
            <T size={15} color={colors.accent}>{busy ? 'Finding the thread…' : 'Paste a T3 Code thread ID'}</T>
          </Press>
          <Press onPress={() => { tap(); setEditing(true) }} style={st.addRow} accessibilityRole="button" accessibilityLabel="Search T3 Code threads to link">
            <T size={15} color={colors.muted}>Search</T>
          </Press>
        </View>
      )}
      {feedback}
    </View>
  )
}

export function HistorySection({ todo }: { todo: Todo }) {
  const rows = historyRows(todo)
  return (
    <View style={st.section}>
      <SectionTitle title="History" />
      {rows.map((row) => (
        <View key={row.key} style={st.history}>
          <T size={14} muted style={{ flex: 1 }}>{row.label}</T>
          <T size={14} muted>{whenLabel(row.at)}</T>
        </View>
      ))}
      {todo.lists.length ? (
        <View style={st.history}>
          <T size={14} muted style={{ flex: 1 }}>{todo.lists.length === 1 ? 'In the list' : 'In the lists'}</T>
          <T size={14} muted numberOfLines={2} style={{ flexShrink: 1, textAlign: 'right' }}>{todo.lists.map((list) => list.title).join(', ')}</T>
        </View>
      ) : null}
    </View>
  )
}

const st = StyleSheet.create({
  section: { gap: 10, paddingTop: 18, marginTop: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  timeline: { paddingTop: 2 },
  note: { flexDirection: 'row', gap: 10 },
  rail: { width: 10, alignItems: 'center', paddingTop: 7 },
  railDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accent },
  railLine: { flex: 1, width: 1, marginTop: 4, backgroundColor: colors.line },
  compose: {
    flexDirection: 'row', alignItems: 'flex-end', gap: 6, paddingLeft: 12, paddingRight: 5, paddingVertical: 5,
    backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.line, borderRadius: 22,
  },
  composeInput: {
    flex: 1, minHeight: 34, maxHeight: 140, paddingTop: 8, paddingBottom: 8, color: colors.text, fontFamily: fonts[400], fontSize: 16,
  },
  send: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg3 },
  relation: { flexDirection: 'row', alignItems: 'center', minHeight: 44 },
  relationBody: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 },
  btn: { minHeight: 44 },
  linkInput: {
    minHeight: 44, paddingHorizontal: 12, color: colors.text, fontFamily: fonts[400], fontSize: 16,
    backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.line, borderRadius: radius.md,
  },
  btnRow: { flexDirection: 'row', gap: 8 },
  menuBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  history: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
})
