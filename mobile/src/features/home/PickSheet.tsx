// Choosing an entity or a scene for an automation step: a sheet with a filter field
// over the list (a house has more lights than an action sheet holds), and a clear
// line when there is nothing to choose. The editor hands it the choices and what to
// do with the pick through openPick(), since a route can't carry a function.
import React, { useMemo, useState } from 'react'
import { FlatList, StyleSheet, View } from 'react-native'
import { router } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { colors } from '../../theme'
import { Hi } from '../../lib/icons'
import { T } from '../../ui/Text'
import { IconBtn, Press } from '../../ui/kit'
import { tap } from '../../ui/haptics'
import { FieldInput } from '../productivity/SheetFrame'
import { filterPick, type PickItem } from './logic'
import { ChevronRightIcon, XMarkIcon } from './parts'

type Pending = {
  title: string
  /** What the items are, for the search field ("entities", "scenes"). */
  noun?: string
  items: PickItem[]
  /** Said when there is nothing to choose at all ("Every light is already in this step."). */
  empty: string
  onPick: (id: string) => void
}

let pending: Pending | null = null

export function openPick(p: Pending) {
  pending = p
  router.push('/home/pick')
}

export default function PickSheet() {
  const [p] = useState(() => pending)
  const insets = useSafeAreaInsets()
  const [query, setQuery] = useState('')
  const shown = useMemo(() => (p ? filterPick(p.items, query) : []), [p, query])
  const pick = (id: string) => { tap(); p?.onPick(id); router.back() }

  return (
    <View style={st.sheet}>
      <View style={st.head}>
        <T size={18} weight={700} numberOfLines={1} style={{ flex: 1 }} accessibilityRole="header">{p?.title ?? 'Choose'}</T>
        <IconBtn icon={XMarkIcon} size={20} box={44} label="Close" onPress={() => router.back()} style={{ marginRight: -10 }} />
      </View>
      {p && p.items.length > 0 && (
        <FieldInput
          value={query}
          onChangeText={setQuery}
          placeholder={`Search ${p.items.length} ${p.noun ?? 'entities'}`}
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
          returnKeyType="done"
          accessibilityLabel={`Search ${p.title.toLowerCase()}`}
          style={{ marginHorizontal: 20 }}
          autoFocus={p.items.length > 8}
        />
      )}
      <FlatList
        data={shown}
        keyExtractor={(it) => it.id}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: insets.bottom + 20 }}
        ListEmptyComponent={
          <T muted lineHeight={20} style={{ paddingVertical: 24 }}>
            {!p ? 'Nothing to choose.' : !p.items.length ? p.empty : `Nothing matches “${query.trim()}”.`}
          </T>
        }
        renderItem={({ item, index }) => (
          <Press
            onPress={() => pick(item.id)}
            style={[st.row, index > 0 && st.rule]}
            accessibilityRole="button"
            accessibilityLabel={item.name}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size={15} weight={500} numberOfLines={1}>{item.name}</T>
              <T size={12} muted numberOfLines={1}>{item.id}</T>
            </View>
            <Hi icon={ChevronRightIcon} size={16} color={colors.muted} />
          </Press>
        )}
      />
    </View>
  )
}

const st = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: colors.bg2, gap: 8 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 18, paddingHorizontal: 20, paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingVertical: 6 },
  rule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
})
