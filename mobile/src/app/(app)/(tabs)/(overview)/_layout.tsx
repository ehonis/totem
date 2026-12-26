// The Overview tab: the Overview, the pages its app row and the drawer's More open (Totems,
// Fleet, Home, Money, Analytics, CLIProxy, Inbox, Brain), and the drawer's Search and Settings. A tab navigator with no
// bar of its own keeps each page mounted once opened.
import React from 'react'
import { Tabs } from 'expo-router'
import { colors } from '../../../../theme'

export const unstable_settings = { initialRouteName: 'index' }

export default function OverviewLayout() {
  return (
    <Tabs
      initialRouteName="index"
      backBehavior="history"
      tabBar={() => null}
      screenOptions={{ headerShown: false, animation: 'none', sceneStyle: { backgroundColor: colors.bg } }}
    />
  )
}
