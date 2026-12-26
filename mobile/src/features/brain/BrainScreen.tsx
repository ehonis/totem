// Brain: the notes Totem keeps, by folder, with a filter. Read only, from the same
// GET /api/brain as the web, which puts a graph beside the same list; a graph is no use
// to a thumb, so here it is the list alone, and a note opens as a sheet (NoteSheet.tsx).
import React, { useCallback, useMemo, useRef, useState } from 'react'
import { RefreshControl, SectionList, StyleSheet, TextInput, View } from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import { AuthError, getBrain } from '../../lib/api'
import { Hi, MagnifyingGlassIcon, XMarkIcon, ChevronRightIcon } from '../../lib/icons'
import { NAV_ICONS } from '../../lib/navIcons'
import { Screen, FAB_CLEARANCE } from '../../shell/Screen'
import { colors, fonts, alpha } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, Empty, Press, Spinner } from '../../ui/kit'
import { tap } from '../../ui/haptics'
import { brainFolders, noteParams, type BrainNote } from './notes'

/** Coming back to the page asks again once the list is this old. */
const STALE_MS = 60_000

export function openNote(path: string, title?: string) {
  router.push({ pathname: '/brain-note', params: noteParams(path, title) })
}

export default function BrainScreen() {
  const [nodes, setNodes] = useState<any[] | null>(null)
  const [error, setError] = useState('')
  const [pulling, setPulling] = useState(false)
  const [filter, setFilter] = useState('')
  const [focused, setFocused] = useState(false)
  const input = useRef<TextInput>(null)
  const loadedAt = useRef(0)
  const loading = useRef(false)

  const load = useCallback(async () => {
    if (loading.current) return
    loading.current = true
    try {
      const graph = await getBrain()
      setNodes(Array.isArray(graph?.nodes) ? graph.nodes : [])
      setError('')
      loadedAt.current = Date.now()
    } catch (e: any) {
      if (!(e instanceof AuthError)) setError(e.message || 'Totem didn’t answer.')
    } finally { loading.current = false }
  }, [])
  useFocusEffect(useCallback(() => { if (Date.now() - loadedAt.current > STALE_MS) void load() }, [load]))

  const folders = useMemo(() => brainFolders(nodes, filter), [nodes, filter])
  const any = useMemo(() => brainFolders(nodes).length > 0, [nodes])

  return (
    <Screen title="Brain" glow="search">
      <SectionList
        sections={folders}
        keyExtractor={(n) => n.path}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={st.inner}
        refreshControl={<RefreshControl refreshing={pulling} tintColor={colors.muted} onRefresh={async () => { setPulling(true); await load(); setPulling(false) }} />}
        ListHeaderComponent={(
          <>
            {any ? (
              <View style={[st.box, focused && { borderColor: alpha(colors.accent, 0.6) }]}>
                <Hi icon={MagnifyingGlassIcon} size={18} color={colors.muted} />
                <TextInput
                  ref={input}
                  value={filter}
                  onChangeText={setFilter}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  placeholder="Filter notes"
                  placeholderTextColor={colors.muted}
                  selectionColor={colors.accent}
                  keyboardAppearance="dark"
                  accessibilityLabel="Filter notes"
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  returnKeyType="done"
                  clearButtonMode="never"
                  style={st.input}
                />
                {filter ? (
                  <Press onPress={() => { setFilter(''); input.current?.focus() }} accessibilityRole="button" accessibilityLabel="Clear" hitSlop={8} style={{ padding: 6 }}>
                    <Hi icon={XMarkIcon} size={16} color={colors.muted} />
                  </Press>
                ) : null}
              </View>
            ) : null}
            {any && error ? <T size={13} color={colors.amber} style={st.stale} accessibilityLiveRegion="polite">Couldn’t refresh: {error}</T> : null}
          </>
        )}
        ListEmptyComponent={
          any ? <T size={14} muted style={st.none}>No notes match “{filter.trim()}”.</T>
          : nodes && !error ? (
            <Empty icon={NAV_ICONS.brain} style={st.empty}>
              <T size={17} weight={600} align="center" accessibilityRole="header">No notes yet</T>
              <T size={14} muted align="center" lineHeight={20} style={st.sub}>Ask Totem in a chat to remember something, and its note shows up here.</T>
            </Empty>
          ) : error ? (
            <Empty style={st.empty}>
              <T size={17} weight={600} align="center" accessibilityRole="header">Couldn’t load your notes</T>
              <T size={14} muted align="center" lineHeight={20} style={st.sub} accessibilityRole="alert">{error}</T>
              <Btn title="Try again" onPress={() => { setError(''); void load() }} />
            </Empty>
          ) : <Spinner label="Loading your notes…" style={st.empty} />
        }
        renderSectionHeader={({ section }) => (
          <T size={13} weight={600} muted style={st.folder} accessibilityRole="header">{section.title}</T>
        )}
        renderItem={({ item, index }) => <NoteRow note={item} first={index === 0} />}
      />
    </Screen>
  )
}

function NoteRow({ note, first }: { note: BrainNote; first: boolean }) {
  return (
    <Press
      style={[st.row, !first && st.rule]}
      onPress={() => { tap(); openNote(note.path, note.label) }}
      accessibilityRole="button"
      accessibilityLabel={note.hint ? `${note.label}, ${note.hint}` : note.label}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <T size={16} numberOfLines={2} lineHeight={21}>{note.label}</T>
        {note.hint ? <T size={13} muted numberOfLines={1} style={{ marginTop: 2 }}>{note.hint}</T> : null}
      </View>
      <Hi icon={ChevronRightIcon} size={16} color={colors.muted} />
    </Press>
  )
}

const st = StyleSheet.create({
  inner: { flexGrow: 1, paddingHorizontal: 16, paddingTop: 12, paddingBottom: FAB_CLEARANCE },
  empty: { flex: 1, justifyContent: 'center', paddingVertical: 80 },
  box: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12,
    backgroundColor: colors.bg2, borderWidth: 1, borderColor: colors.line, borderRadius: 12,
  },
  input: { flex: 1, minWidth: 0, color: colors.text, fontSize: 16, fontFamily: fonts[400], paddingVertical: 13, paddingHorizontal: 10 },
  stale: { marginTop: 10 },
  none: { marginTop: 20 },
  sub: { maxWidth: 280 },
  folder: { marginTop: 24, marginBottom: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingVertical: 11 },
  rule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
})
