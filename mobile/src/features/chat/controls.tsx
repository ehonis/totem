// The composer's dials (web chat/ThinkingControl.tsx, AccessControl.tsx). The
// web opens each as a small popover; a phone gets the platform's own menu
// instead: every stop is a row with its hint underneath and a check on the
// current one. Same choices, same words. The model sheet (ModelPicker.tsx)
// lists the same two below its models.
import React from 'react'
import { StyleSheet, View } from 'react-native'
import { MenuView, type MenuAction } from '@react-native-menu/menu'
import type { Access } from '../../lib/chat/types'
import { T } from '../../ui/Text'
import { tap } from '../../ui/haptics'
import { TI, vc } from './ui'
import { IconLock, IconLockOpen, IconPencilCheck, IconSparkles } from './icons'
import { VOICE_ACCESS_LABEL, VOICE_ACCESS_WHY, VOICE_CLAUDE_NOTE } from './voiceHandoff'

const HINTS: Record<string, string> = {
  low: 'Quick, for simple questions',
  medium: 'Balanced speed and depth',
  high: 'Takes longer, for harder problems',
  xhigh: 'Works it through carefully',
  max: 'Deepest reasoning; can take minutes',
}
export const hintFor = (effort: string) => HINTS[effort] || ''

function Menu({ title, actions, onPick, children, label, fixed }: { title?: string; actions: MenuAction[]; onPick: (id: string) => void; children: React.ReactNode; label: string; fixed?: boolean }) {
  return (
    <MenuView
      style={fixed ? { flexShrink: 0 } : { flexShrink: 1, minWidth: 0 }}
      title={title}
      actions={actions}
      themeVariant="dark"
      onOpenMenu={tap}
      onPressAction={({ nativeEvent }) => { tap(); onPick(nativeEvent.event) }}
    >
      <View accessible accessibilityRole="button" accessibilityLabel={label} style={fixed ? undefined : { flexShrink: 1, minWidth: 0 }}>{children}</View>
    </MenuView>
  )
}

export interface Stop { value: string; label: string; hint?: string }

/** ChatGPT's "Thinking effort": one row per level, with what it costs. The chip shows the level, as the web's phone layout does. */
export function ThinkingControl({ stops, value, onChange, label = 'Thinking effort' }: { stops: Stop[]; value: string; onChange: (v: string) => void; label?: string }) {
  const current = stops.find((s) => s.value === value) || stops[0]
  return (
    <Menu
      fixed
      title={label}
      label={`${label}: ${current?.label}`}
      actions={stops.map((s) => ({ id: s.value, title: s.label, subtitle: s.hint || undefined, state: s.value === current?.value ? ('on' as const) : undefined }))}
      onPick={onChange}
    >
      <View style={[st.chip, { flexShrink: 0 }]}>
        <T size={14} color={vc.soft} numberOfLines={1}>{current?.label}</T>
      </View>
    </Menu>
  )
}

export type { Access }
// What the agent may do in this chat without asking. Claude asks the owner in the
// chat (lib/chat/approvals.ts); every other CLI runs in print mode and cannot stop
// to ask, so there the action is refused.
export const ACCESS_MODES: { id: Access; label: string; hint: string; icon: any; sf: string }[] = [
  { id: 'supervised', label: 'Supervised', hint: 'Read and use connectors. Commands and file changes ask you first (Claude) or are refused.', icon: IconLock, sf: 'lock' },
  { id: 'edits', label: 'Auto-accept edits', hint: 'File edits go through; commands ask you first (Claude) or are refused.', icon: IconPencilCheck, sf: 'pencil' },
  { id: 'auto', label: 'Auto', hint: 'Providers that can judge routine actions approve them; anything else asks you (Claude) or is refused.', icon: IconSparkles, sf: 'sparkles' },
  { id: 'full', label: 'Full access', hint: 'Commands and edits without prompts.', icon: IconLockOpen, sf: 'lock.open' },
]

/** What the agent may do in this chat without asking. A phone shows only its glyph, as the web does. */
export function AccessControl({ value, onChange, voiceHandoff = false, notClaude = false }: {
  value?: Access
  onChange: (v: Access) => void
  /** A chat a voice hand-off started: Supervised for good; the menu says why instead of offering modes. */
  voiceHandoff?: boolean
  /** That chat's picked account is not Claude: it still runs on Claude. */
  notClaude?: boolean
}) {
  if (voiceHandoff) {
    return (
      <Menu
        fixed
        title={VOICE_ACCESS_LABEL}
        label={`Access: ${VOICE_ACCESS_LABEL}`}
        actions={[
          { id: 'why', title: 'Why it is locked', subtitle: VOICE_ACCESS_WHY, image: 'lock', state: 'on' as const },
          ...(notClaude ? [{ id: 'claude', title: 'Runs on Claude', subtitle: VOICE_CLAUDE_NOTE, image: 'info.circle' }] : []),
        ]}
        onPick={() => {}}
      >
        <View style={[st.chip, { paddingHorizontal: 5, flexShrink: 0 }]}>
          <TI icon={IconLock} size={17} color={vc.soft} />
        </View>
      </Menu>
    )
  }
  const current = ACCESS_MODES.find((m) => m.id === value) || ACCESS_MODES[3]
  return (
    <Menu
      fixed
      title="Access"
      label={`Access: ${current.label}`}
      actions={ACCESS_MODES.map((m) => ({ id: m.id, title: m.label, subtitle: m.hint, image: m.sf, state: m.id === current.id ? ('on' as const) : undefined }))}
      onPick={(id) => onChange(id as Access)}
    >
      <View style={[st.chip, { paddingHorizontal: 5, flexShrink: 0 }]}>
        <TI icon={current.icon} size={17} color={vc.soft} />
      </View>
    </Menu>
  )
}

const st = StyleSheet.create({
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 8, borderRadius: 999, flexShrink: 1, minWidth: 0 },
})
