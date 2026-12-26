import React from 'react'
import { Modal, ScrollView, View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { colors } from '../../theme'
import { Btn } from '../../ui/kit'
import { T } from '../../ui/Text'
import { useBig } from './controls'

/** More about one thing on the page, over it. `fill`: the content scrolls itself. */
export function Sheet({ title, close, fill, children }: { title: string; close: () => void; fill?: boolean; children: React.ReactNode }) {
  const big = useBig()
  return <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal onRequestClose={close}>
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ flexDirection: big ? 'column-reverse' : 'row', alignItems: big ? 'stretch' : 'flex-start', gap: big ? 0 : 12, paddingLeft: 18, paddingRight: 10, paddingTop: 14, paddingBottom: 10 }}>
        <T accessibilityRole="header" size={18} weight={600} style={{ paddingTop: 7, ...(big ? {} : { flex: 1 }) }}>{title}</T>
        <Btn title="Done" kind="ghost" onPress={close} style={{ alignSelf: big ? 'flex-end' : 'auto' }} />
      </View>
      {fill ? children : <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 4, paddingBottom: 48, gap: 26 }}>{children}</ScrollView>}
    </GestureHandlerRootView>
  </Modal>
}
