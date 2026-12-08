import '../lib/boot'
import React, { useEffect, useState } from 'react'
import { View } from 'react-native'
import { Stack, ThemeProvider, DarkTheme } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { useFonts, Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter'
import { Unbounded_600SemiBold } from '@expo-google-fonts/unbounded'
import { loadConnection, useConnection, clearSecretStored } from '../lib/connection'
import { initChat } from '../lib/chat/store'
import { startDraftSync } from '../features/chat/appDrafts'
import ToastHost from '../ui/ToastHost'
import { pushedOptions } from '../features/settings/ui'
import { ScreenError } from '../shell/ScreenError'
import { colors } from '../theme'
import { GLASS } from '../ui/glass'

SplashScreen.preventAutoHideAsync()

// A screen that throws shows ScreenError instead of closing the app (release
// builds otherwise die on any render error). Applies to every nested screen.
export const unstable_settings = { screenErrorBoundary: ScreenError }
export { ScreenError as ErrorBoundary }

const theme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: colors.bg, card: colors.bg2, text: colors.text, border: colors.line, primary: colors.accent },
}

// How every route over the drawer is presented. This has to be declared here, on
// the navigator: set from inside the screen (<Stack.Screen options> in its body),
// the presentation arrives after the push has begun, so a sheet slides in from the
// right as a card and then re-lays itself out. Screens may still set a title.
//
// Detents are fractions of the screen; content in a numeric-detent sheet can use
// flex: 1. 'fitToContents' is avoided: it can't size a flex: 1 root.
type Detents = number[]
const sheet = (detents: Detents, background: string = colors.bg2) => ({
  presentation: 'formSheet' as const,
  sheetAllowedDetents: detents,
  sheetGrabberVisible: true,
  sheetCornerRadius: 22,
  contentStyle: { backgroundColor: background },
})

// iOS 26 draws a sheet in liquid glass when the screen under its content is clear
// (it turns opaque at the full detent by itself). Without glass it stays a solid sheet.
const glassSheet = (detents: Detents) => (GLASS
  ? { presentation: 'formSheet' as const, sheetAllowedDetents: detents, sheetGrabberVisible: true, contentStyle: { backgroundColor: 'transparent' } }
  : sheet(detents))

/** One row per route under src/app, outside the drawer and Connect. */
const ROUTES: { name: string; options: object }[] = [
  // Chat (features/chat, features/voice)
  { name: 'chat/model', options: sheet([0.5, 1]) },
  { name: 'chat/usage', options: sheet([0.6, 1]) },
  { name: 'chat/agents', options: sheet([0.6, 1]) },
  // One sub-agent's log, pushed over the chat from its row or the Agents sheet.
  { name: 'chat/agent', options: pushedOptions('', 'Chat') },
  { name: 'chat/file', options: sheet([0.75, 1], colors.bg) },
  { name: 'chat/view', options: sheet([1], colors.bg) },
  { name: 'chat/select', options: sheet([0.75, 1], colors.bg) },
  { name: 'chat/snooze', options: sheet([0.5]) },
  // A list's Snoozed or Settled chats, opened from the drawer's foot.
  { name: 'chat/shelf', options: glassSheet([0.75, 1]) },
  // The task a chat works toward: picked, changed or unlinked (features/work/LinkTaskSheet.tsx).
  { name: 'chat/task', options: sheet([0.75, 1]) },
  // Voice takes the whole screen and stays until ended: no swipe-down to leave it live.
  { name: 'chat/voice', options: { presentation: 'fullScreenModal', animation: 'fade', gestureEnabled: false, contentStyle: { backgroundColor: '#08090d' } } },
  // Home (features/home): a light's controls, and the automations editor.
  { name: 'home/light', options: sheet([0.6, 1]) },
  { name: 'home/automation', options: sheet([1]) },
  // Choosing an entity or scene for a step (features/home/PickSheet.tsx).
  { name: 'home/pick', options: sheet([0.75, 1]) },
  // Alarms (features/home/alarms): the list as a page, one alarm's editor as a sheet.
  { name: 'home/alarms', options: pushedOptions('Alarms', 'Home') },
  { name: 'home/alarm', options: sheet([1]) },
  // Admin (features/home/admin): HA's own settings, and adding an integration.
  { name: 'home/admin', options: sheet([1]) },
  { name: 'home/integration', options: sheet([1]) },
  // Tasks
  { name: 'todo/new', options: sheet([0.92]) },
  { name: 'todo/[id]', options: sheet([0.92]) },
  { name: 'todo/lifecycle', options: sheet([0.6, 0.92]) },
  // Habits: the day sheet is short without a number to log and taller with one,
  // so it opens at three quarters and expands to full.
  { name: 'habit/new', options: sheet([1]) },
  { name: 'habit/edit', options: sheet([1]) },
  { name: 'habit/day', options: sheet([0.75, 1]) },
  { name: 'habit/period', options: sheet([0.75, 1]) },
  // The morning check-in: a page of rows, full height like WHOOP's journal.
  { name: 'habit/checkin', options: sheet([1]) },
  { name: 'overview/habit-day', options: sheet([0.75, 1]) },
  { name: 'overview/away', options: sheet([0.85, 1]) },
  // Goals
  { name: 'goal/new', options: sheet([1]) },
  // Opens with the keyboard up on the title (or the note), so it starts full height.
  { name: 'goal/edit', options: sheet([1]) },
  { name: 'goal/numbers', options: sheet([1]) },
  // Calendar, journal, search
  { name: 'calendar/event', options: sheet([0.85, 1]) },
  { name: 'journal/[id]', options: sheet([1]) },
  { name: 'journal/settings', options: sheet([0.9, 1]) },
  { name: 'search-result', options: sheet([0.75, 1]) },
  // Pushed screens with the system back button.
  { name: 'settings/[pane]', options: pushedOptions('Settings', 'Settings') },
  // A pane's own detail screens (routed here, drawn in features/settings/*).
  { name: 'settings/provider', options: pushedOptions('', 'Providers') },
  { name: 'settings/skill', options: pushedOptions('', 'Skills') },
  { name: 'settings/usage-tracking', options: pushedOptions('Edit tracking', 'Usage') },
  { name: 'settings/connection', options: pushedOptions('', 'Connections') },
  { name: 'settings/add-connection', options: sheet([1]) },
  { name: 'settings/log', options: sheet([0.6, 1]) },
  { name: 'totem/[id]', options: pushedOptions('', 'Totems') },
  { name: 'totem/new', options: pushedOptions('', 'Totems') },
  { name: 'totem/group', options: sheet([0.85, 1]) },
  { name: 'fleet/[id]', options: pushedOptions('', 'Fleet') },
  // A list draws its own header (back, title, its "…" menu).
  { name: 'list/[id]', options: {} },
]

export default function RootLayout() {
  const [fontsLoaded] = useFonts({ Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold, Unbounded_600SemiBold })
  const [ready, setReady] = useState(false)
  const conn = useConnection()
  const connected = Boolean(conn.baseUrl && conn.secret)

  useEffect(() => { loadConnection().finally(() => setReady(true)) }, [])
  useEffect(() => { if (fontsLoaded && ready) SplashScreen.hideAsync() }, [fontsLoaded, ready])
  // The chat store is the app's one long-lived sync loop; start it once signed in.
  // A 401 anywhere in it means the secret is wrong now: back to Connect.
  // The saved drafts keep their uploads on the bridge and drop the drafts of chats that are gone.
  useEffect(() => {
    if (!connected) return
    initChat(() => { void clearSecretStored() })
    startDraftSync()
  }, [connected])

  if (!fontsLoaded || !ready) return <View style={{ flex: 1, backgroundColor: colors.bg }} />

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bg }}>
      <SafeAreaProvider>
        {/* Keyboard-aware views anywhere (the chat composer rides the keyboard). */}
        <KeyboardProvider>
          <ThemeProvider value={theme}>
            <StatusBar style="light" />
            <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
              <Stack.Protected guard={connected}>
                <Stack.Screen name="(app)" />
                {ROUTES.map((r) => <Stack.Screen key={r.name} name={r.name} options={r.options} />)}
              </Stack.Protected>
              <Stack.Protected guard={!connected}>
                <Stack.Screen name="connect" options={{ animation: 'fade' }} />
              </Stack.Protected>
            </Stack>
            <ToastHost />
          </ThemeProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}
