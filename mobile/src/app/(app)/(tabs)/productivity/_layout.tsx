// Productivity's tools, inside its tab: one page per tool at the web's paths
// (/productivity/todos…) and the hub at /productivity. A tab navigator with no bar of its
// own keeps each page mounted once opened (scroll, drafts); the switcher at the top of each page (features/productivity/ToolSwitcher.tsx)
// moves between them.
import React from 'react'
import { Tabs } from 'expo-router'
import { colors } from '../../../../theme'

export const unstable_settings = { initialRouteName: 'habits' }

export default function ProductivityLayout() {
  return (
    <Tabs
      initialRouteName="habits"
      backBehavior="history"
      tabBar={() => null}
      screenOptions={{ headerShown: false, animation: 'none', sceneStyle: { backgroundColor: colors.bg } }}
    />
  )
}
