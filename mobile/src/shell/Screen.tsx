// Every screen but the chat: ChatGPT's top bar (☰, the screen's name, the AI usage
// pill), then the content, which runs to the screen's bottom edge: iOS's tab bar floats
// over it ((app)/(tabs)/_layout.tsx), and the page darkens behind it. Voice mode starts
// from the home-screen quick action and the chat's composer. Mirrors Shell.tsx's MobileBar,
// except the bar's right slot: the web has new chat there, the app the usage pill (new
// chat is the Chat tab tapped again, or the drawer's), so that glance is on every page.
import React, { useEffect, useState, useSyncExternalStore } from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useIsFocused, useNavigation } from 'expo-router'
import { LinearGradient } from 'expo-linear-gradient'
import { alpha, colors, textAlpha } from '../theme'
import { T } from '../ui/Text'
import { IconBtn } from '../ui/kit'
import { IconMenu } from '../lib/chat/icons'
import UsageChips from '../features/chat/UsageChips'
import { openDrawer } from './nav'
import { PageGlow, type GlowPage } from '../ui/PageGlow'
import { setToastFloor } from '../ui/toastFloor'
import { getCacheStatus, subscribeCacheStatus } from '../lib/api'
import { ago } from '../lib/chat/settle'

export function MobileBar({ title }: { title: string }) {
  const navigation = useNavigation()
  return (
    <View style={st.bar}>
      <View style={[st.side, { alignItems: 'flex-start' }]}>
        <IconBtn icon={IconMenu} size={22} label="Menu" onPress={() => openDrawer(navigation)} />
      </View>
      <View style={{ flex: 1, alignItems: 'center' }}>
        <T size={17} weight={600} align="center" numberOfLines={1}>{title}</T>
        <OfflineHint />
      </View>
      <View style={[st.side, { alignItems: 'flex-end' }]}><UsageChips /></View>
    </View>
  )
}

/**
 * Under the title while the bridge is out of reach: the screen is showing the
 * GET cache (lib/httpCache.ts), and this says how old it is. The web has no
 * such line; a browser tab has no data to show offline.
 */
function OfflineHint() {
  const { offline, updatedAt } = useSyncExternalStore(subscribeCacheStatus, getCacheStatus)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!offline) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [offline])
  if (!offline) return null
  const age = updatedAt ? ago(updatedAt, now) : null
  return (
    <T size={11} muted numberOfLines={1} accessibilityLiveRegion="polite">
      {age ? `Offline · updated ${age === 'now' ? 'just now' : `${age} ago`}` : 'Offline'}
    </T>
  )
}

/**
 * A page's frame. The content scrolls itself (a ScrollView or FlatList) under the tab
 * bar, and pads its foot by FAB_CLEARANCE so the last row clears it.
 */
export function Screen({ title, children, glow, style }: {
  title: string
  /** Draw the page over its colour glow (PageGlow). */
  glow?: GlowPage
  children: React.ReactNode
  style?: StyleProp<ViewStyle>
}) {
  const insets = useSafeAreaInsets()
  const barSpace = useTabBarSpace()
  // Toasts at the bottom sit above the bar while this page is in view.
  const focused = useIsFocused()
  useEffect(() => {
    if (!focused) return
    setToastFloor({ bar: barSpace })
    return () => setToastFloor({ bar: 0 })
  }, [focused, barSpace])
  return (
    <View style={[st.screen, { paddingTop: insets.top }, style]}>
      <MobileBar title={title} />
      <View style={{ flex: 1 }}>
        {glow ? <PageGlow page={glow} /> : null}
        {children}
        <LinearGradient pointerEvents="none" colors={BAR_SCRIM} locations={[0, 0.4, 1]} style={[st.scrim, { height: barSpace + 16 }]} />
      </View>
    </View>
  )
}

/**
 * How far iOS's tab bar reaches up from the bottom edge. Inside a tab the safe-area
 * bottom inset includes the bar; on a page outside the tabs it is the home indicator.
 */
export function useTabBarSpace(): number {
  return useSafeAreaInsets().bottom
}

/** The fade at a tab page's foot, from clear to nearly the page's colour: the strip
 * under iOS's tab bar and the glass itself sit on dark, not on the page's text. The
 * chat's dock draws the same under its composer (ChatFrame). */
export const BAR_SCRIM = [alpha(colors.bg, 0), alpha(colors.bg, 0.74), alpha(colors.bg, 0.94)] as const

/** Bottom padding a scrolling screen needs so its last item clears the tab bar: iOS's bar
 * reaches about 83 pt up on a phone with a home indicator, plus room to spare. */
export const FAB_CLEARANCE = 110

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  // Both sides at least one width, so the title stays centred whether or not the pill
  // shows; at a large text size the pill widens its side instead of covering the title.
  scrim: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  side: { minWidth: 76, justifyContent: 'center' },
  bar: { height: 52, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, backgroundColor: colors.bg, zIndex: 5 },
})

export { textAlpha }
