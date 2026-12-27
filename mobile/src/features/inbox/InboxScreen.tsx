// Inbox: proposals waiting on a yes/no (web InboxView.tsx, styles.css .inbox-*).
// On a phone a card also swipes: right to accept, left to deny, each confirmed
// first, because a swipe is easier to do by accident than a tap on a button.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Linking, RefreshControl, ScrollView, StyleSheet, TextInput, View } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import IconBrandLinkedin from '@tabler/icons-react-native/dist/esm/icons/IconBrandLinkedin.mjs'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable'
import { ApiError, AuthError, getApprovalCodeStatus, getInbox, releaseInboxItem, resolveInboxItem } from '../../lib/api'
import { approvalBanner, useHasApprovalCode, APPROVAL_REFUSALS, type ApprovalCodeStatus } from '../../lib/approvalCode'
import { notifyInboxChanged } from '../../lib/useInboxCount'
import { pushError } from '../../lib/toast'
import {
  Hi, ArrowPathIcon, CheckCircleIcon, XMarkIcon, InboxStackIcon, EnvelopeIcon, CalendarDaysIcon,
  DocumentTextIcon, CircleStackIcon, ChevronRightIcon, CommandLineIcon, WarnIcon, GlobeAltIcon, SparklesIcon,
} from '../../lib/icons'
import { ChatBubbleOvalLeftIcon } from 'react-native-heroicons/outline'
import Markdown from '../../ui/Markdown'
import { Screen, FAB_CLEARANCE } from '../../shell/Screen'
import { colors, fonts, alpha } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, Empty, IconBtn, Press, Spinner } from '../../ui/kit'
import { confirm } from '../../ui/menu'
import { success, tap, warn } from '../../ui/haptics'
import { holdReload } from '../../shell/otaUpdates'
import { ACTION_LABEL, metaEntries, metaLabel } from './card'
import { refreshInbox } from './refresh'

// Per-kind glyph for the destination chip, so "where is this going" reads at a
// glance. Unknown kinds (future sources) fall back to the generic inbox icon.
// `agent` is a retired kind that now files a plain issue, same as `github`.
const KIND_ICON: Record<string, any> = {
  todo: DocumentTextIcon, calendar: CalendarDaysIcon, agent: CircleStackIcon, github: CircleStackIcon,
  command: CommandLineIcon, prompt: CommandLineIcon, imessage: ChatBubbleOvalLeftIcon, email: EnvelopeIcon,
  away: GlobeAltIcon, linkedin: IconBrandLinkedin, skill: SparklesIcon,
}

const DETAIL_LABEL: Record<string, string> = {
  imessage: 'message', email: 'email', prompt: 'prompt', linkedin: 'post and draft', command: 'command', skill: 'proposed section',
}

// Something to do on LinkedIn, which the owner does himself (the web's LinkedinCard):
// what they wrote, the draft (his to edit before copying; nothing here sends it), and
// the link. Mark done only records that he did it.
export function LinkedinCard({ card }: { card: { action: string; url: string; author: string; excerpt?: string; draft?: string } }) {
  const [draft, setDraft] = useState(card.draft || '')
  const [copied, setCopied] = useState(false)
  useEffect(() => { setDraft(card.draft || '') }, [card.draft])
  // His edits to the draft live only here: they hold off an over-the-air reload (shell/otaUpdates.tsx).
  const edited = draft !== (card.draft || '')
  useEffect(() => (edited ? holdReload() : undefined), [edited])
  const what = ({ like: 'Like this post', repost: 'Repost this', comment: 'Comment on this post', reply: 'Reply', connect: 'Send a connection request' } as Record<string, string>)[card.action] || card.action
  const copy = async () => {
    try {
      await Clipboard.setStringAsync(draft)
      success()
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { pushError('Could not copy; select the text and copy it yourself.') }
  }
  return (
    <View style={st.linkedin}>
      <T size={15} weight={600}>{what}</T>
      <T size={12.5} muted>{card.author}</T>
      {card.excerpt ? <T size={12.5} muted lineHeight={18} style={st.quote} selectable>{card.excerpt}</T> : null}
      {card.action !== 'like' ? (
        <View style={{ gap: 5 }}>
          <T size={11.5} muted>{card.action === 'connect' ? 'Note (optional, 300 characters)' : card.action === 'repost' ? 'Your words (optional)' : 'Draft, yours to edit'}</T>
          <TextInput style={st.draft} value={draft} onChangeText={setDraft} multiline accessibilityLabel="Draft to copy" placeholderTextColor={colors.muted} />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Press onPress={() => { tap(); Linking.openURL(card.url).catch(() => {}) }} accessibilityRole="link" style={st.pill}>
          <T size={13} weight={600}>Open on LinkedIn</T>
        </Press>
        {card.action !== 'like' && draft.trim() ? (
          <Press onPress={() => { void copy() }} accessibilityRole="button" style={st.pill}>
            <T size={13} weight={600}>{copied ? 'Copied' : `Copy ${card.action === 'connect' ? 'note' : card.action === 'reply' ? 'reply' : 'text'}`}</T>
          </Press>
        ) : null}
      </View>
    </View>
  )
}

function EmailPreview({ email }: { email: any }) {
  const reply = email.inReplyTo
  return (
    <View style={st.email}>
      <T size={16} weight={600} selectable>{email.subject}</T>
      <View>
        <T selectable><T muted>From </T>{email.from || email.account}</T>
        <T selectable><T muted>To </T>{email.to}</T>
        {email.cc ? <T selectable><T muted>Cc </T>{email.cc}</T> : null}
        {email.bcc ? <T selectable><T muted>Bcc </T>{email.bcc}</T> : null}
      </View>
      <T lineHeight={22} selectable>{email.body}</T>
      {reply ? (
        <T size={13} muted style={st.quote} selectable>
          On {reply.date || 'an earlier date'}, {reply.from || 'they'} wrote:{'\n'}{reply.snippet}
        </T>
      ) : null}
    </View>
  )
}

// Everything the bridge says accepting will actually do: the payload fields, the
// literal command, and the finished issue body rendered as it will appear.
// Chat also renders these details. Only the Inbox page already shows the
// proposal title and any preview error immediately above the disclosure.
export function InboxDetails({ item, inInbox = false }: { item: any; inInbox?: boolean }) {
  const p = item.preview || {}
  const isMessage = item.kind === 'imessage'
  const repeatsCommand = inInbox && item.kind === 'command' && p.body === p.command
  const isSkill = item.kind === 'skill'
  const showBody = p.body && !isMessage && !isSkill && !repeatsCommand
  const fields = inInbox
    ? p.fields?.filter(([key, value]: [string, string]) => value !== item.title || !['Task', 'Event', 'Issue title'].includes(key))
    : p.fields
  return (
    <View style={st.details}>
      {p.summary ? <T size={12} muted>{p.summary}</T> : null}
      {!inInbox && p.error ? (
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
          <WarnIcon size={13} />
          <T size={12} color={colors.red} style={{ flex: 1 }}>{p.error}</T>
        </View>
      ) : null}
      {inInbox && p.email ? <EmailPreview email={p.email} /> : null}
      {p.linkedin ? <LinkedinCard card={p.linkedin} /> : null}
      {fields?.length > 0 ? (
        <View style={{ gap: 4 }}>
          {fields.map(([k, v]: [string, string]) => (
            <View key={k} style={{ flexDirection: 'row', gap: 12 }}>
              <T size={12.5} muted style={{ minWidth: 64 }}>{k}</T>
              <T size={12.5} style={{ flex: 1 }} selectable>{v}</T>
            </View>
          ))}
        </View>
      ) : null}
      {p.command ? (
        <View>
          <T size={11.5} muted style={{ marginBottom: 5 }}>Runs on accept</T>
          <T size={11.5} lineHeight={17} style={st.command} selectable>{p.command}</T>
        </View>
      ) : null}
      {isMessage && p.body ? (
        <View>
          <T size={11.5} muted style={{ marginBottom: 5 }}>Message, exactly as it will be sent</T>
          <T size={11.5} lineHeight={17} style={st.command} selectable>{p.body}</T>
        </View>
      ) : null}
      {isSkill && p.skill ? (
        <View style={{ gap: 5 }}>
          <T size={11.5} muted>Section it writes at the end of /{p.skill.name}, between Totem's markers, exactly as it will be written</T>
          <T size={11.5} lineHeight={17} style={st.command} selectable>{p.skill.section}</T>
          <T size={11.5} muted>{p.skill.previous ? 'Replaces' : 'Replaces nothing: the skill has no taste section yet'}</T>
          {p.skill.previous ? <T size={11.5} lineHeight={17} style={[st.command, { opacity: 0.7 }]} selectable>{p.skill.previous}</T> : null}
        </View>
      ) : null}
      {showBody ? (
        <View>
          <T size={11.5} muted style={{ marginBottom: 5 }}>{item.kind === 'prompt' ? 'Prompt' : 'Issue body'}</T>
          <View style={st.issueBody}><Markdown text={p.body} size={13} /></View>
        </View>
      ) : null}
      {item.raw ? (
        <View>
          <T size={11.5} muted style={{ marginBottom: 5 }}>Inbox line</T>
          <T size={11.5} lineHeight={17} muted style={st.command} selectable>{item.raw}</T>
        </View>
      ) : null}
    </View>
  )
}

function SwipeAction({ kind, label, disabled }: { kind: 'accept' | 'deny'; label: string; disabled?: boolean }) {
  const accept = kind === 'accept'
  const tint = disabled ? colors.muted : accept ? colors.green : colors.red
  return (
    <View style={[st.swipe, { backgroundColor: alpha(tint, 0.16) }, accept ? { marginRight: 8 } : { marginLeft: 8 }]}>
      {!disabled && <Hi icon={accept ? CheckCircleIcon : XMarkIcon} size={22} color={tint} />}
      <T size={13} weight={600} color={tint} align="center">{label}</T>
    </View>
  )
}

function InboxCard({ item, busy, focused, onResolve, onRelease }: {
  item: any
  busy: boolean
  focused: boolean
  onResolve: (item: any, action: 'accept' | 'deny') => Promise<void>
  /** For a held card: show it with the open ones after all. */
  onRelease?: (item: any) => void
}) {
  const KindIcon = KIND_ICON[item.kind] || InboxStackIcon
  // A card arrived at from a notification opens with its details already showing:
  // the whole point of the deep link is to read what will run before saying yes.
  // As on the web, show the email or the LinkedIn post and draft up front.
  const isEmail = item.kind === 'email'
  const isLinkedin = item.kind === 'linkedin'
  const actionLabel = ACTION_LABEL[item.kind] || 'Accept'
  // A proposed skill edit opens showing the section: reading it is the decision.
  const isSkill = item.kind === 'skill'
  const [open, setOpen] = useState(focused || isEmail || isLinkedin || isSkill)
  const swipe = useRef<SwipeableMethods>(null)
  const isPrompt = item.kind === 'prompt'
  const detailLabel = DETAIL_LABEL[item.kind] || (item.preview?.body ? 'proposed issue' : 'details')
  const acceptLabel = item.kind === 'imessage' ? `Send message to ${item.meta?.recipient || 'them'}`
    : isEmail ? `Send email to ${item.preview?.email?.to || item.meta?.recipient || 'them'} now`
      : isPrompt ? 'Open in T3 Code as a new thread'
        : isLinkedin ? 'Mark done after you do it on LinkedIn'
          : isSkill ? `Write this section into your /${item.meta?.skill || ''} skill`
          : item.kind === 'github' || item.kind === 'agent' ? 'File a GitHub issue'
            : item.kind === 'away' ? actionLabel : `${actionLabel} in ${item.destination}`
  // A prompt is accepted by opening it as a new T3 Code thread.
  const t3Url: string | undefined = isPrompt ? item.preview?.openUrl : undefined
  const warning = item.refused
    ? `Refused: ${item.refused}`
    : item.preview?.error || (isPrompt && !t3Url && 'Missing T3 Code link.')
  // A refused proposal (a hidden character in it), one that could not be read as
  // staged, or a held one is not accepted from here: the bridge refuses it too.
  const acceptDisabled = Boolean(item.refused || item.preview?.error || item.held || (isPrompt && !t3Url))
  async function accept() {
    if (acceptDisabled) return
    if (t3Url) Linking.openURL(t3Url).catch(() => {})
    await onResolve(item, 'accept')
  }

  async function swiped(direction: 'left' | 'right') {
    const action = direction === 'right' ? 'accept' : 'deny'
    if (action === 'accept' && acceptDisabled) { swipe.current?.close(); return }
    const ok = await confirm(action === 'accept' ? `${actionLabel} “${item.title}”?` : `Skip “${item.title}”?`, {
      message: action === 'accept' ? `${acceptLabel}.` : 'It won’t be added anywhere.',
      confirmLabel: action === 'accept' ? actionLabel : 'Deny',
      destructive: action === 'deny',
    })
    swipe.current?.close()
    if (ok) await (action === 'accept' ? accept() : onResolve(item, action))
  }

  return (
    <ReanimatedSwipeable
      ref={swipe}
      enabled={!busy}
      friction={1.6}
      leftThreshold={80}
      rightThreshold={80}
      overshootFriction={8}
      renderLeftActions={() => <SwipeAction kind="accept" label={actionLabel} disabled={acceptDisabled} />}
      renderRightActions={() => <SwipeAction kind="deny" label="Deny" />}
      onSwipeableOpen={(d) => { void swiped(d) }}
      containerStyle={{ borderRadius: 12 }}
    >
      <View style={[st.card, open && { borderColor: '#39405288' }, focused && st.focused]}>
        <View style={st.top}>
          <View style={st.dest}>
            <Hi icon={KindIcon} size={16} color={colors.accent} style={{ flexShrink: 0 }} />
            <T size={13} weight={600} style={{ minWidth: 0, flexShrink: 1 }}>{item.destination}</T>
          </View>
          <T size={13} muted style={{ minWidth: 0, flexShrink: 1 }}>{item.source?.replace(/^./, (c: string) => c.toUpperCase())}</T>
          <T size={13} muted style={{ marginLeft: 'auto', fontVariant: ['tabular-nums'] }}>{item.id}</T>
        </View>
        <T size={16} weight={600}>{item.title}</T>
        {warning ? (
          <View style={st.warning}>
            <WarnIcon size={15} />
            <T color={colors.red} style={{ flex: 1 }}>{warning}</T>
          </View>
        ) : null}
        {item.held ? (
          <T color={colors.amber} style={{ marginTop: 6 }}>
            You denied this proposal ({item.held.id}) on {new Date(item.held.deniedAt).toLocaleDateString()}. Choose “Show anyway” to reconsider.
          </T>
        ) : null}
        <View style={st.meta}>
          {metaEntries(item).map(([k, v]) => (
            <T key={k} style={st.metaEntry}>
              <T muted>{metaLabel(k, item.kind)} </T>{v}
            </T>
          ))}
          {!item.when && (item.kind === 'todo' || item.kind === 'calendar') ? <T muted style={st.metaEntry}>No date</T> : null}
        </View>
        <View style={st.row}>
          <Press onPress={() => { tap(); setOpen((v) => !v) }} accessibilityRole="button" accessibilityState={{ expanded: open }} style={st.disclose}>
            <View style={open ? { transform: [{ rotate: '90deg' }] } : null}>
              <Hi icon={ChevronRightIcon} size={13} color={colors.muted} />
            </View>
            <T size={13} style={{ flexShrink: 1 }}>{open ? `Hide ${detailLabel}` : `Show ${detailLabel}`}</T>
          </Press>
          <View style={st.actions}>
            {item.held && onRelease ? (
              <Press disabled={busy} accessibilityRole="button" accessibilityLabel="Show anyway - decide it after all" onPress={() => onRelease(item)} style={st.btn}>
                <T weight={500}>Show anyway</T>
              </Press>
            ) : (
              <Press
                disabled={busy || acceptDisabled}
                accessibilityRole="button"
                accessibilityLabel={acceptLabel}
                onPress={() => { void accept() }}
                style={[st.btn, st.accept]}
              >
                <T weight={500}>{actionLabel}</T>
              </Press>
            )}
            <Press
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="Deny - skip this item"
              onPress={() => onResolve(item, 'deny')}
              style={st.btn}
            >
              <T weight={500}>Deny</T>
            </Press>
          </View>
        </View>
        {open ? <InboxDetails item={item} inInbox /> : null}
      </View>
    </ReanimatedSwipeable>
  )
}

export default function InboxScreen() {
  // Proposal id from a deep link (a release notification's "tap to update").
  const { focus } = useLocalSearchParams<{ focus?: string }>()
  const focusId = focus || null
  const [items, setItems] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [failed, setFailed] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const scroll = useRef<ScrollView>(null)
  const offsets = useRef<Record<string, number>>({})
  const scrolledTo = useRef<string | null>(null)
  const [approval, setApproval] = useState<ApprovalCodeStatus | null>(null)
  const hasCode = useHasApprovalCode()
  const loadApproval = useCallback(() => { getApprovalCodeStatus().then(setApproval).catch(() => {}) }, [])
  useEffect(() => { loadApproval() }, [loadApproval])

  const listed = useRef(false)
  listed.current = items.length > 0
  // Reads overlap, and only the newest counts: an older one may lack a new proposal, or still
  // hold one he has decided since, so a decision reads again too.
  const latest = useRef(0)
  const load = useCallback(async () => {
    const mine = ++latest.current
    const newest = () => mine === latest.current
    await refreshInbox({
      read: getInbox,
      newest,
      listed: () => listed.current,
      show: (list) => {
        setItems(list)
        setFailed('')
        // Keep the drawer badge in step with the list actually on screen.
        notifyInboxChanged()
      },
      fail: setFailed,
      say: pushError,
    })
    if (!newest()) return
    setLoading(false)
    setRefreshing(false)
  }, [])

  // This page stays mounted behind the others, so its first read is not enough. A notification
  // tapped with the Inbox already in view changes only `focusId`.
  useFocusEffect(useCallback(() => {
    if (!listed.current) setLoading(true)
    void load()
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void load() })
    return () => sub.remove()
  }, [load, focusId])) // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll the deep-linked proposal into view once it has laid out. Keyed on the
  // id, so a later refresh doesn't yank the list back to it.
  const scrollToFocus = useCallback(() => {
    if (!focusId || scrolledTo.current === focusId) return
    const y = offsets.current[focusId]
    if (y == null) return
    scrolledTo.current = focusId
    scroll.current?.scrollTo({ y: Math.max(0, y - 80), animated: true })
  }, [focusId])

  const onResolve = useCallback(async (item: any, action: 'accept' | 'deny') => {
    setBusyId(item.id)
    setNotice(null)
    try {
      const res: any = await resolveInboxItem(item.id, action, item.digest)
      if (action === 'accept') success(); else warn()
      // Drop the resolved item out of the list; it won't come back from the API.
      setItems((prev) => prev.filter((it) => it.id !== item.id))
      setFailed('')
      notifyInboxChanged()
      void load()
      setNotice(action === 'accept'
        ? `Accepted “${item.title}” - ${res?.note || `added to ${item.destination}`}`
        : `Skipped “${item.title}”`)
    } catch (e: any) {
      // Refused by the approval gate: the banner says what this phone is missing.
      if (e instanceof ApiError && APPROVAL_REFUSALS.has(e.code)) loadApproval()
      if (!(e instanceof AuthError)) pushError(`Couldn't ${action} “${item.title}”: ${e.message}`)
      // It may have changed, been held, or been settled as uncertain: show it as it is now.
      void load()
    } finally {
      setBusyId(null)
    }
  }, [loadApproval, load])

  const onRelease = useCallback(async (item: any) => {
    setBusyId(item.id)
    try {
      await releaseInboxItem(item.id)
      setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, held: null } : it)))
      notifyInboxChanged()
      void load()
    } catch (e: any) {
      if (!(e instanceof AuthError)) pushError(`Couldn't show “${item.title}”: ${e.message}`)
    } finally {
      setBusyId(null)
    }
  }, [load])

  const waiting = items.filter((it) => !it.held)
  const held = items.filter((it) => it.held)
  const banner = approvalBanner(approval, hasCode)

  return (
    <Screen title="Inbox" glow="inbox">
      <ScrollView
        ref={scroll}
        contentContainerStyle={{ flexGrow: 1, paddingTop: 4, paddingHorizontal: 16, paddingBottom: FAB_CLEARANCE }}
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={colors.muted} onRefresh={() => { setRefreshing(true); void load() }} />}
      >
        <View style={st.heading}>
          <T size={16} weight={600} accessibilityRole="header">{items.length ? `${waiting.length} waiting` : ''}</T>
          <IconBtn icon={ArrowPathIcon} size={17} box={44} label="Refresh" onPress={() => { void load() }} />
        </View>

        {banner ? (
          <Press accessibilityRole="link" onPress={() => router.push({ pathname: '/settings/[pane]', params: { pane: 'security', row: 'approval-code' } })} style={[st.notice, banner.tone === 'warn' && st.noticeWarn]}>
            <WarnIcon size={15} />
            <View style={{ flex: 1 }}>
              <T>{banner.text}</T>
              <T style={{ textDecorationLine: 'underline' }}>Approval code settings</T>
            </View>
          </Press>
        ) : null}

        {notice ? (
          <View style={st.notice}>
            <T size={13} style={{ flex: 1 }}>{notice}</T>
            <Press onPress={() => setNotice(null)} hitSlop={8}><T size={13} color={colors.accent}>dismiss</T></Press>
          </View>
        ) : null}

        {loading ? (
          <Spinner label="Loading your inbox…" style={st.empty} />
        ) : !items.length && failed ? (
          <Empty style={st.empty}>
            <T size={17} weight={600} align="center" accessibilityRole="header">Couldn’t load your inbox</T>
            <T size={14} muted align="center" lineHeight={20} accessibilityRole="alert">{failed}</T>
            <Btn title="Try again" onPress={() => { setLoading(true); void load() }} />
          </Empty>
        ) : !items.length ? (
          <Empty icon={InboxStackIcon} style={st.empty}>
            <T size={17} weight={600} align="center" accessibilityRole="header">Nothing is waiting on you</T>
            <T size={14} muted align="center" lineHeight={20} style={{ maxWidth: 280 }}>When Totem needs a yes or no from you, it shows up here.</T>
          </Empty>
        ) : (
          <View style={{ gap: 10 }}>
            {/* Every card's buttons are disabled while any resolve is in flight, so a
                second tap can't race the first against the same inbox file. */}
            {waiting.map((item) => (
              <View key={item.id} onLayout={(e) => { offsets.current[item.id] = e.nativeEvent.layout.y; if (item.id === focusId) scrollToFocus() }}>
                <InboxCard item={item} busy={busyId !== null} focused={item.id === focusId} onResolve={onResolve} />
              </View>
            ))}
            {held.length > 0 ? (
              <>
                <T size={16} weight={600} style={{ marginTop: 8 }}>Held · {held.length}</T>
                {held.map((item) => (
                  <InboxCard key={item.id} item={item} busy={busyId !== null} focused={item.id === focusId} onResolve={onResolve} onRelease={onRelease} />
                ))}
              </>
            ) : null}
          </View>
        )}
      </ScrollView>
    </Screen>
  )
}

const st = StyleSheet.create({
  card: { backgroundColor: colors.bg2, borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingTop: 12, paddingBottom: 10, paddingHorizontal: 14 },
  focused: { borderColor: alpha(colors.accent, 0.55), shadowColor: colors.accent, shadowOpacity: 0.3, shadowRadius: 6, shadowOffset: { width: 0, height: 0 } },
  empty: { flex: 1, justifyContent: 'center', paddingBottom: 80 },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4, marginTop: 8 },
  top: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4, marginBottom: 5 },
  dest: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: '100%' },
  warning: { flexDirection: 'row', gap: 6, alignItems: 'center', marginTop: 6 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16 },
  metaEntry: { marginTop: 4, maxWidth: '100%', fontVariant: ['tabular-nums'] },
  disclose: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, maxWidth: '100%' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginLeft: 'auto', maxWidth: '100%' },
  btn: {
    maxWidth: '100%', minHeight: 44, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 9,
    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg3, borderWidth: 1, borderColor: colors.line,
  },
  accept: { backgroundColor: alpha(colors.accent, 0.18), borderColor: alpha(colors.accent, 0.4) },
  email: { gap: 10, padding: 14, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.line, borderRadius: 10 },
  details: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.line, gap: 12 },
  command: {
    paddingVertical: 9, paddingHorizontal: 11, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.line,
    borderRadius: 8, fontFamily: fonts.mono, overflow: 'hidden',
  },
  issueBody: { paddingVertical: 8, paddingHorizontal: 14, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.line, borderRadius: 8 },
  notice: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 14, paddingVertical: 10, paddingHorizontal: 12,
    borderRadius: 9, backgroundColor: alpha(colors.accent, 0.12), borderWidth: 1, borderColor: alpha(colors.accent, 0.3),
  },
  noticeWarn: { backgroundColor: alpha(colors.red, 0.12), borderColor: alpha(colors.red, 0.3) },
  swipe: { width: 88, alignItems: 'center', justifyContent: 'center', gap: 4, borderRadius: 12 },
  linkedin: { gap: 8, paddingVertical: 12, paddingHorizontal: 14, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.line, borderRadius: 10 },
  quote: { borderLeftWidth: 2, borderLeftColor: colors.line, paddingLeft: 10 },
  draft: {
    minHeight: 64, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: colors.line,
    backgroundColor: colors.bg2, color: colors.text, fontSize: 14, lineHeight: 20, textAlignVertical: 'top',
  },
  pill: { height: 34, paddingHorizontal: 14, borderRadius: 9, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.bg3, alignItems: 'center', justifyContent: 'center' },
})
