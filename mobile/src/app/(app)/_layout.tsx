// The signed-in app: the push drawer around every tab (ChatGPT's layout — the
// page slides right to reveal the sidebar, which fills the screen, and follows a
// finger from the edge). Inside it, iOS's own tab bar holds Chat, Productivity, Feed
// and Overview ((tabs)/_layout.tsx); Search and Settings, opened from the drawer, are
// pages of the Overview tab, so the bar stays and leads back.
import React, { useEffect } from 'react'
import { useWindowDimensions } from 'react-native'
import { router } from 'expo-router'
import { Drawer, useDrawerProgress, type DrawerContentComponentProps } from 'expo-router/drawer'
import { KeyboardController } from 'react-native-keyboard-controller'
import { useAnimatedReaction } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import AppDrawer from '../../shell/AppDrawer'
import { DRAWER_EDGE, keepDrawerPan } from '../../shell/drawerGesture'
import { startsOpening } from '../../shell/drawerKeyboard'
import { useQuickActions } from '../../shell/quickActions'
import { usePush } from '../../shell/push'
import { useAccessReauth } from '../../shell/accessReauth'
import { useMorningCheckin } from '../../shell/morningCheckin'
import { OtaUpdates, takeResumedFromUpdate } from '../../shell/otaUpdates'
import { navigateTo, openChat, PageOpens } from '../../shell/nav'
import { getSettings } from '../../lib/settings'
import { colors } from '../../theme'

const closeKeyboard = () => { void KeyboardController.dismiss() }

// The keyboard goes down as the drawer starts to open (shell/drawerKeyboard.ts).
function DrawerContent(props: DrawerContentComponentProps) {
  const progress = useDrawerProgress()
  useAnimatedReaction(() => progress.value, (now, before) => {
    if (startsOpening(now, before)) scheduleOnRN(closeKeyboard)
  })
  return <AppDrawer {...props} />
}

export default function AppLayout() {
  const { width } = useWindowDimensions()
  useQuickActions()
  usePush()
  useAccessReauth()
  useMorningCheckin()
  // Settings → General → Open on. The app always opens on "/", so a different
  // landing tab is one navigation on first mount. (A quick action, handled a tick
  // later, still wins.)
  useEffect(() => {
    // Just reloaded into an update (shell/otaUpdates.tsx): back to the page and chat he was on.
    const resume = takeResumedFromUpdate()
    if (resume) {
      if (resume.chatId) openChat(resume.chatId)
      else if (resume.path !== '/') router.navigate(resume.path as any)
      return
    }
    const landing = getSettings().landingTab
    // Productivity opens on Habits, as its tab does.
    if (landing && landing !== 'overview') navigateTo(landing === 'productivity' ? 'habits' : landing)
  }, [])
  return (
    <>
    <OtaUpdates />
    <PageOpens />
    <Drawer
      drawerContent={(props) => <DrawerContent {...props} />}
      screenOptions={{
        headerShown: false,
        drawerType: 'slide',
        // The whole screen: the page slides off to the right (the web drawer is min(84vw, 330px)).
        drawerStyle: { width, backgroundColor: colors.bg2 },
        overlayColor: 'rgba(0,0,0,0.35)',
        swipeEnabled: true,
        swipeEdgeWidth: DRAWER_EDGE,
        configureGestureHandler: keepDrawerPan,
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      <Drawer.Screen name="(tabs)" options={{ title: 'Totem' }} />
    </Drawer>
    </>
  )
}
