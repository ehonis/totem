// The signed-in app: the push drawer around every tab (ChatGPT's layout — the
// page slides right to reveal the sidebar, which fills the screen, and follows a
// finger from the edge).
import React, { useEffect } from 'react'
import { useWindowDimensions } from 'react-native'
import { router } from 'expo-router'
import { Drawer, useDrawerProgress, type DrawerContentComponentProps } from 'expo-router/drawer'
import { KeyboardController } from 'react-native-keyboard-controller'
import { useAnimatedReaction } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import AppDrawer from '../../shell/AppDrawer'
import { keepDrawerPan } from '../../shell/drawerGesture'
import { startsOpening } from '../../shell/drawerKeyboard'
import { useQuickActions } from '../../shell/quickActions'
import { usePush } from '../../shell/push'
import { useAccessReauth } from '../../shell/accessReauth'
import { useMorningCheckin } from '../../shell/morningCheckin'
import { OtaUpdates, takeResumedFromUpdate } from '../../shell/otaUpdates'
import { navigateTo, openChat } from '../../shell/nav'
import { PRODUCTIVITY_APPS, TOOL_LABELS } from '../../shell/routes'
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
    if (landing && landing !== 'overview') navigateTo(landing)
  }, [])
  return (
    <>
    <OtaUpdates />
    <Drawer
      drawerContent={(props) => <DrawerContent {...props} />}
      screenOptions={{
        headerShown: false,
        drawerType: 'slide',
        // The whole screen: the page slides off to the right (the web drawer is min(84vw, 330px)).
        drawerStyle: { width, backgroundColor: colors.bg2 },
        overlayColor: 'rgba(0,0,0,0.35)',
        swipeEnabled: true,
        swipeEdgeWidth: 40,
        configureGestureHandler: keepDrawerPan,
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      <Drawer.Screen name="index" options={{ title: 'Overview' }} />
      <Drawer.Screen name="search" options={{ title: 'Search' }} />
      <Drawer.Screen name="totems" options={{ title: 'Totems' }} />
      <Drawer.Screen name="chat" options={{ title: 'Chat' }} />
      {/* Productivity: the hub, then one page per tool at the web's paths (/productivity/todos…). */}
      <Drawer.Screen name="productivity/index" options={{ title: 'Productivity' }} />
      {PRODUCTIVITY_APPS.map((app) => (
        <Drawer.Screen key={app} name={`productivity/${app}`} options={{ title: TOOL_LABELS[app] }} />
      ))}
      <Drawer.Screen name="inbox" options={{ title: 'Inbox' }} />
      <Drawer.Screen name="fleet" options={{ title: 'Fleet' }} />
      <Drawer.Screen name="home" options={{ title: 'Home' }} />
      <Drawer.Screen name="cliproxy" options={{ title: 'CLIProxy' }} />
      <Drawer.Screen name="settings" options={{ title: 'Settings' }} />
    </Drawer>
    </>
  )
}
