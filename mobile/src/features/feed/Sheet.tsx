// The Feed's two page sheets, Kept and Ask: a title, a way out, and a body that scrolls.
import React from 'react'
import { Modal, StyleSheet, View } from 'react-native'
import IconX from '@tabler/icons-react-native/dist/esm/icons/IconX.mjs'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { IconBtn } from '../../ui/kit'

export default function Sheet({ title, note, onClose, children }: { title: string; note?: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={st.sheet} accessibilityViewIsModal>
        <View style={st.bar}>
          <View style={st.title}>
            <T size={22} weight={700} accessibilityRole="header" style={{ letterSpacing: -0.4 }}>{title}</T>
            {note ? <T size={15} muted accessibilityLiveRegion="polite" style={{ fontVariant: ['tabular-nums'] }}>{note}</T> : null}
          </View>
          <IconBtn icon={IconX} size={22} box={44} label="Close" onPress={onClose} />
        </View>
        {children}
      </View>
    </Modal>
  )
}

const st = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: colors.bg },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 20, paddingRight: 10, paddingTop: 12, paddingBottom: 8 },
  title: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 10 },
})
