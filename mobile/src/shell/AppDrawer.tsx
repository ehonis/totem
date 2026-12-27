// The sidebar: Search and More by the wordmark, every chat (features/chat/ChatsNav.tsx), and a
// floating foot with the shelves, New chat and Settings. The main pages are the tab bar's
// (app/(app)/(tabs)/_layout.tsx); More lists the ones it has no room for (more.ts).
import React, { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MenuView } from '@react-native-menu/menu'
import { router, usePathname } from 'expo-router'
import { useDrawerStatus } from 'expo-router/drawer'
import type { DrawerContentComponentProps } from 'expo-router/drawer'
import { LinearGradient } from 'expo-linear-gradient'
import { alpha, colors, fonts, radius, textAlpha } from '../theme'
import { T } from '../ui/Text'
import { IconBtn } from '../ui/kit'
import { PRIMARY_TINT, GLASS, GlassButton, GlassGroup } from '../ui/glass'
import { Hi } from '../lib/icons'
import { NAV_ICONS } from '../lib/navIcons'
import { IconEdit, IconRefresh, IconLayoutSidebarLeftCollapse } from '../lib/chat/icons'
import { useUnreadNotifications } from '../features/notifications/useUnread'
import { useCliproxyConfigured } from '../features/cliproxy/useCliproxyConfigured'
import { useMoneyConfigured } from '../features/finance/useMoneyConfigured'
import { homeStore, useHomeConfigured } from '../features/home/store'
import ChatsNav, { DockedShelfButtons } from '../features/chat/ChatsNav'
import ChatsNavDrafts from '../features/chat/ChatsNavDrafts'
import { DockedUndo } from '../features/work/undoDock'
import { keepDrawerClose } from './drawerGesture'
import { newChat, openChat } from './nav'
import { TAB_ROUTES, type TabId } from './routes'
import { moreOn, morePages } from './more'
import { tap } from '../ui/haptics'
import { checkForUpdates } from './otaUpdates'
import { BUILD_VERSION } from '../lib/buildVersion'

// The running update's version and merge date beside the wordmark, as the web rail shows them
// (Version in web/src/components/Shell.tsx), so a glance says whether the latest OTA has landed.
// A dev client runs the unstamped copy and shows "dev".
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function shortDate(iso: string): string {
  const [, m, d] = iso.split('-').map(Number)
  return m && d ? `${MONTHS[m - 1]} ${d}` : iso
}

function Version() {
  const { version, date } = BUILD_VERSION
  const [checking, setChecking] = useState(false)
  async function check() {
    setChecking(true)
    try { await checkForUpdates() } finally { setChecking(false) }
  }
  return (
    <>
      <T size={12} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} style={{ color: colors.muted, fontVariant: ['tabular-nums'], flexShrink: 1 }}>
        {version ? `${version} · ${shortDate(date)}` : 'dev'}
      </T>
      {checking
        ? <ActivityIndicator style={{ width: 32 }} accessibilityLabel="Checking for updates" />
        : <IconBtn icon={IconRefresh} size={16} box={32} label="Check for updates" onPress={check} />}
    </>
  )
}

/**
 * Every page the tab bar has no room for, in the system's own menu, the one in view
 * ticked. The button is lit while one of them is the page behind the drawer.
 */
function MoreMenu({ path, onGo }: { path: string; onGo: (to: string) => void }) {
  const open = useDrawerStatus() === 'open'
  const home = useHomeConfigured()
  const cliproxy = useCliproxyConfigured(open)
  const money = useMoneyConfigured(open)
  useEffect(() => { if (open) void homeStore.loadStatus() }, [open])
  const here = moreOn(path)
  const actions = useMemo(() => morePages({ home, cliproxy, money }).map((p) => ({
    id: p.id, title: p.label, image: p.symbol, state: p.id === here?.id ? 'on' as const : 'off' as const,
  })), [home, cliproxy, money, here?.id])
  return (
    <MenuView actions={actions} themeVariant="dark" onOpenMenu={tap} onPressAction={({ nativeEvent }) => onGo(TAB_ROUTES[nativeEvent.event as TabId])}>
      <View
        style={[st.more, here ? { backgroundColor: colors.drawerOn } : null]}
        accessible
        accessibilityRole="button"
        accessibilityLabel={here ? `More, ${here.label} open` : 'More'}
        accessibilityHint="Lists the pages that aren’t in the tab bar"
        accessibilityState={{ selected: Boolean(here) }}
      >
        <Hi icon={NAV_ICONS.more} size={20} color={here ? colors.accent : textAlpha(72)} />
      </View>
    </MenuView>
  )
}

export default function AppDrawer({ navigation }: DrawerContentComponentProps) {
  const insets = useSafeAreaInsets()
  const path = usePathname()
  const onSettings = path.startsWith('/settings')
  const onSearch = path.startsWith('/search')
  // Mounted for the life of the app: keeps the icon badge in step with the unread count.
  const unread = useUnreadNotifications()
  const close = () => navigation.closeDrawer()
  // A chat opened from the shelf sheet over the drawer closes the drawer too.
  useEffect(() => keepDrawerClose(() => navigation.closeDrawer()), [navigation])
  const go = (to: string) => { tap(); router.navigate(to as any); close() }
  // The list scrolls under the floating foot, so its end clears the foot's height.
  const [footH, setFootH] = useState(72)
  const openFromDrawer = (id: string | null) => { openChat(id); close() }

  return (
    <View style={[st.drawer, { paddingTop: insets.top }]}>
      <View style={st.head}>
        <View style={st.brand}>
          <Text style={st.wordmark} allowFontScaling={false}>totem</Text>
          <Version />
        </View>
        <IconBtn
          icon={NAV_ICONS.search}
          size={20}
          box={40}
          label="Search"
          color={onSearch ? colors.accent : textAlpha(72)}
          style={onSearch ? { backgroundColor: colors.drawerOn } : undefined}
          onPress={() => go(TAB_ROUTES.search)}
        />
        <MoreMenu path={path} onGo={go} />
        {/* No page edge is left to tap, so the head closes it; a swipe left does too. */}
        <IconBtn icon={IconLayoutSidebarLeftCollapse} size={21} box={40} label="Close menu" color={textAlpha(72)} onPress={close} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: footH + 12 }} scrollIndicatorInsets={{ bottom: footH }} keyboardShouldPersistTaps="handled">
        <ChatsNav
          onOpenChat={openFromDrawer}
          chatShowing={path.startsWith('/chat')}
          drafts={(projectId, homeOnly) => <ChatsNavDrafts projectId={projectId} homeOnly={homeOnly} onOpen={close} />}
        />
      </ScrollView>
      <View
        style={[st.foot, !GLASS && st.footSolid, { paddingBottom: Math.max(insets.bottom, 10) }]}
        onLayout={(e) => setFootH(Math.round(e.nativeEvent.layout.height))}
        pointerEvents="box-none"
      >
        {/* The list fades out under the glass, as iOS 26's scroll edge does. */}
        {GLASS ? <LinearGradient pointerEvents="none" colors={[alpha(colors.bg2, 0), alpha(colors.bg2, 0.85)]} locations={[0, 0.55]} style={st.fade} /> : null}
        {/* A discarded draft's Undo, kept in sight whatever the scroll. */}
        <DockedUndo />
        <View style={st.footRow} pointerEvents="box-none">
          <View style={{ flex: 1 }} pointerEvents="box-none"><DockedShelfButtons /></View>
          <GlassGroup spacing={14} style={st.pair}>
            <GlassButton
              shape={st.round}
              fallback={{ backgroundColor: colors.text }}
              tint={PRIMARY_TINT}
              haptic
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel="New chat"
              onPress={() => { newChat(); close() }}
            >
              <Hi icon={IconEdit} size={20} strokeWidth={2} color="#0f1115" />
            </GlassButton>
            <GlassButton
              shape={st.round}
              fallback={onSettings ? { backgroundColor: colors.drawerOn } : undefined}
              tint={onSettings ? 'rgba(255,255,255,0.14)' : undefined}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel={unread > 0 ? `Settings, ${unread} unread ${unread === 1 ? 'notification' : 'notifications'}` : 'Settings'}
              onPress={() => go(TAB_ROUTES.settings)}
            >
              <Hi icon={NAV_ICONS.settings} size={22} color={onSettings ? colors.text : textAlpha(82)} />
              {unread > 0 ? <View style={st.badge} /> : null}
            </GlassButton>
          </GlassGroup>
        </View>
      </View>
    </View>
  )
}

const st = StyleSheet.create({
  drawer: { flex: 1, backgroundColor: colors.bg2, paddingHorizontal: 8 },
  head: { height: 58, flexDirection: 'row', alignItems: 'center', gap: 2 },
  // As the buttons beside it: three of 40 leave the version stamp room on a small phone.
  more: { width: 40, height: 40, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  brand: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5, paddingLeft: 10, minWidth: 0 },
  wordmark: { fontFamily: fonts.drawerWordmark, fontSize: 28, lineHeight: 40, letterSpacing: -1.54, color: colors.text, marginRight: 5 },
  // Floating over the scroll's end: the shelves on the left, New chat and Settings on the right.
  foot: { position: 'absolute', left: 8, right: 8, bottom: 0 },
  // Without glass the foot is a solid band, as before.
  footSolid: { backgroundColor: colors.bg2, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  fade: { position: 'absolute', left: -8, right: -8, top: -18, bottom: 0 },
  footRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 8, paddingLeft: 4, paddingRight: 2 },
  // Close enough to melt into one shape under glass.
  pair: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  round: { width: 46, height: 46, borderRadius: 23 },
  badge: { position: 'absolute', top: 9, right: 10, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
})
