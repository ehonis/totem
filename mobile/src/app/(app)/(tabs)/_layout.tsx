// The bottom tab bar is iOS's own (UITabBarController through react-native-screens),
// so on iOS 26 it is the system's liquid glass: its lens, morph and drag are Apple's.
// Icons only: Chat, Productivity, Feed, Overview, so iOS centres the bar. A new chat is
// Chat tapped while the chat shows, or the drawer's New chat.
//
// Every page lays itself out: pages scroll under the bar and pad their foot by
// FAB_CLEARANCE (shell/Screen.tsx), so iOS's automatic scroll insets are off, and darken
// their foot behind the bar (BAR_SCRIM). Inside a tab, the safe-area bottom inset includes
// the bar (shell/Screen.tsx useTabBarSpace).
import React from 'react'
import { router } from 'expo-router'
import { NativeTabs } from 'expo-router/unstable-native-tabs'
import { newChat } from '../../../shell/nav'
import { useInboxCount } from '../../../lib/useInboxCount'
import { useTotemReportWaiting } from '../../../features/chat/totemReport'
import { colors } from '../../../theme'

const onTapWhileShowing = (run: () => void) => ({ navigation }: { navigation: { isFocused: () => boolean } }) => ({
  tabPress: () => { if (navigation.isFocused()) run() },
})

export default function TabsLayout() {
  const { open } = useInboxCount(true)
  const totemReport = useTotemReportWaiting()
  const inbox = open || 0
  const overviewLabel = inbox > 0
    ? `Overview, ${inbox} ${inbox === 1 ? 'proposal' : 'proposals'} in the inbox`
    : totemReport ? 'Overview, a totem report is waiting' : 'Overview'
  return (
    <NativeTabs tintColor={colors.text}>
      <NativeTabs.Trigger name="chat" accessibilityLabel="Chat" disableAutomaticContentInsets disableScrollToTop listeners={onTapWhileShowing(newChat)}>
        <NativeTabs.Trigger.Icon sf={{ default: 'bubble.left.and.bubble.right', selected: 'bubble.left.and.bubble.right.fill' }} />
        <NativeTabs.Trigger.Label hidden />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="productivity" accessibilityLabel="Productivity" disableAutomaticContentInsets>
        <NativeTabs.Trigger.Icon sf="checklist" />
        <NativeTabs.Trigger.Label hidden />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="feed" accessibilityLabel="Feed" disableAutomaticContentInsets>
        <NativeTabs.Trigger.Icon sf={{ default: 'newspaper', selected: 'newspaper.fill' }} />
        <NativeTabs.Trigger.Label hidden />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(overview)" accessibilityLabel={overviewLabel} disableAutomaticContentInsets listeners={onTapWhileShowing(() => router.navigate('/'))}>
        <NativeTabs.Trigger.Icon sf={{ default: 'square.grid.2x2', selected: 'square.grid.2x2.fill' }} />
        <NativeTabs.Trigger.Label hidden />
        {inbox > 0 ? <NativeTabs.Trigger.Badge>{String(inbox)}</NativeTabs.Trigger.Badge> : totemReport ? <NativeTabs.Trigger.Badge /> : null}
      </NativeTabs.Trigger>
    </NativeTabs>
  )
}
