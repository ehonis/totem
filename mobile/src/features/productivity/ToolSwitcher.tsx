// Productivity's own switch, at the top of each of its pages: Habits, Tasks, Calendar
// and All tools (the hub, lit on the tools without a place of their own). The tab bar
// is iOS's and keeps the app's four tabs, so the tools are switched here.
import React from 'react'
import { StyleSheet, View } from 'react-native'
import { router } from 'expo-router'
import Ellipsis from 'lucide-react-native/icons/ellipsis'
import { colors, textAlpha } from '../../theme'
import { T } from '../../ui/Text'
import { Press } from '../../ui/kit'
import { tap } from '../../ui/haptics'
import { Hi } from '../../lib/icons'
import { ToolIcon } from '../../shell/ToolIcon'
import { TOOL_LABELS, productivityPath, type ProductivityApp } from '../../shell/routes'

const PLACES = ['habits', 'todos', 'calendar'] as const satisfies readonly ProductivityApp[]
const hasPlace = (app: string): app is (typeof PLACES)[number] => (PLACES as readonly string[]).includes(app)

export function ToolSwitcher({ current }: { current: ProductivityApp | 'hub' }) {
  const allLit = !hasPlace(current)
  const go = (path: string, on: boolean) => { if (on) return; tap(); router.navigate(path as any) }
  return (
    <View style={st.row} accessibilityRole="tablist">
      {PLACES.map((app) => {
        const on = current === app
        return (
          <Press key={app} style={[st.seg, on && st.on]} onPress={() => go(productivityPath(app), on)} pressedOpacity={0.7}
            accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={TOOL_LABELS[app]}>
            <ToolIcon app={app} size={17} color={on ? colors.text : textAlpha(60)} />
            <T size={13} weight={on ? 600 : 500} color={on ? colors.text : textAlpha(60)} numberOfLines={1}>{TOOL_LABELS[app]}</T>
          </Press>
        )
      })}
      <Press style={[st.seg, st.all, allLit && st.on]} onPress={() => go('/productivity', current === 'hub')} pressedOpacity={0.7}
        accessibilityRole="tab" accessibilityState={{ selected: current === 'hub' }} accessibilityLabel="All tools">
        <Hi icon={Ellipsis} size={18} strokeWidth={2.2} color={allLit ? colors.text : textAlpha(60)} />
      </Press>
    </View>
  )
}

const st = StyleSheet.create({
  row: { flexDirection: 'row', gap: 4, marginHorizontal: 16, marginTop: 2, marginBottom: 8, padding: 3, borderRadius: 14, backgroundColor: colors.bg2, borderWidth: StyleSheet.hairlineWidth, borderColor: textAlpha(10) },
  seg: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 34, borderRadius: 11 },
  all: { flex: 0, width: 44 },
  on: { backgroundColor: colors.drawerOn },
})
