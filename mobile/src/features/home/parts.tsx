// What the Home screens share: the Productivity kit's card (web/src/productivity/
// kit.css .pk-card, under web/src/home/home.css) with its head, the notice, the
// connection pill, and the icons (Heroicons, the web's controls.tsx; nothing drawn).
import React, { useState } from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { alpha, colors } from '../../theme'
import { Hi, type IconType } from '../../lib/icons'
import { T } from '../../ui/Text'
import { Press } from '../../ui/kit'
import type { ConnWord } from './logic'
import { ChevronRightIcon } from 'react-native-heroicons/outline'
export {
  LightBulbIcon, PlayIcon, PauseIcon, SpeakerWaveIcon, SpeakerXMarkIcon, SparklesIcon, BellIcon, ChevronRightIcon,
  PlusIcon, TrashIcon, ArrowPathIcon, ArrowUpIcon, ArrowDownIcon, SignalSlashIcon, MusicalNoteIcon, PowerIcon,
  HomeIcon, XMarkIcon, CheckIcon,
} from 'react-native-heroicons/outline'

/** .pk-card.hm-card: a bordered surface, its rows 12 apart. */
export function HmCard({ children, style, label }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; label?: string }) {
  return <View style={[st.card, style]} accessibilityLabel={label}>{children}</View>
}

/** .hm-card-head: the card's title, a quiet count and an action on the right. */
export function CardHead({ title, count, right }: { title: string; count?: string | number | null; right?: React.ReactNode }) {
  return (
    <View style={st.head}>
      <T size={15} weight={600} accessibilityRole="header">{title}</T>
      <T size={13} muted numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>{count ? String(count) : ''}</T>
      {right}
    </View>
  )
}

/** .hm-fold: a row that opens what it folds away (offline speakers, spent alarms). */
export function Fold({ title, open, onPress }: { title: string; open: boolean; onPress: () => void }) {
  return (
    <Press haptic onPress={onPress} style={st.fold} accessibilityRole="button" accessibilityState={{ expanded: open }}>
      <T size={14} weight={600} muted style={{ flex: 1, fontVariant: ['tabular-nums'] }}>{title}</T>
      <View style={open ? { transform: [{ rotate: '90deg' }] } : undefined}><Hi icon={ChevronRightIcon} size={16} color={colors.muted} /></View>
    </Press>
  )
}

/** .hm-notice: not set up, can't reach, offline. */
export function Notice({ title, body, detail, action, icon, tone }: {
  title: string
  body: string
  detail?: string | null
  action?: React.ReactNode
  icon?: IconType
  tone?: 'warn'
}) {
  // The error as the bridge words it is for whoever fixes it: one tap away, not the headline.
  const [open, setOpen] = useState(false)
  return (
    <View style={[st.card, st.notice, tone === 'warn' && st.warn]} accessibilityRole={tone ? 'alert' : undefined}>
      <View style={st.noticeLine}>
        {icon ? <View style={[st.noticeIcon, tone === 'warn' && { backgroundColor: alpha(colors.amber, 0.14) }]}><Hi icon={icon} size={22} color={tone === 'warn' ? colors.amber : colors.muted} /></View> : null}
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <T size={15} weight={600}>{title}</T>
          <T size={13} muted lineHeight={18}>{body}</T>
          {detail && open ? <T size={12} muted selectable style={{ opacity: 0.85 }}>{detail}</T> : null}
        </View>
      </View>
      {action || detail ? (
        <View style={st.noticeActions}>
          {action}
          {detail ? (
            <Press haptic onPress={() => setOpen(!open)} style={st.details} accessibilityRole="button" accessibilityState={{ expanded: open }}>
              <T size={13} muted>{open ? 'Hide details' : 'Details'}</T>
            </Press>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

const PILL: Record<ConnWord, string> = { Reconnecting: colors.amber, Offline: colors.red }

/** .hm-conn: Reconnecting or Offline, and nothing while it works. */
export function ConnPill({ word }: { word: ConnWord | null }) {
  if (!word) return null
  return (
    <View style={st.pill} accessibilityRole="text" accessibilityLabel={word}>
      <View style={[st.dot, { backgroundColor: PILL[word] }]} />
      <T size={12} weight={600} muted>{word}</T>
    </View>
  )
}

export const st = StyleSheet.create({
  card: { backgroundColor: colors.bg2, borderWidth: 1, borderColor: colors.line, borderRadius: 16, padding: 16, gap: 12 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 },
  fold: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  notice: { gap: 12 },
  warn: { borderColor: alpha(colors.amber, 0.4) },
  noticeLine: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  noticeActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  details: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' },
  noticeIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg3 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999, backgroundColor: colors.bg3 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  // A row with a 44 pt target, a hairline between rows (.hm-light + .hm-light).
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56 },
  rule: { borderTopWidth: 1, borderTopColor: colors.line },
})
