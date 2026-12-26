// One note, as a sheet over the Brain page (or whatever linked to it): its title,
// where it is kept, and its text.
import React, { useCallback, useEffect, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AuthError, getNote } from '../../lib/api'
import { XMarkIcon } from '../../lib/icons'
import Markdown from '../../ui/Markdown'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, IconBtn, Spinner } from '../../ui/kit'
import { noteBody, noteGone } from './notes'

export default function NoteSheet() {
  const { path, title } = useLocalSearchParams<{ path: string; title?: string }>()
  const insets = useSafeAreaInsets()
  const [text, setText] = useState<string | null>(null)
  const [failed, setFailed] = useState('')
  const [gone, setGone] = useState(false)
  const [tries, setTries] = useState(0)
  const retry = useCallback(() => { setFailed(''); setTries((n) => n + 1) }, [])

  useEffect(() => {
    if (!path) return
    let alive = true
    getNote(path)
      .then((n) => { if (alive) setText(String(n?.markdown ?? '')) })
      .catch((e) => {
        if (!alive || e instanceof AuthError) return
        if (noteGone(e)) setGone(true)
        else setFailed(e.message || 'Totem didn’t answer.')
      })
    return () => { alive = false }
  }, [path, tries])

  const name = title || path?.split('/').pop()?.replace(/\.md$/i, '') || 'Note'
  const body = text == null ? '' : noteBody(text, name)
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg2 }}>
      <View style={st.head}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T size={19} weight={700} lineHeight={25} numberOfLines={4} selectable accessibilityRole="header">{name}</T>
          <T size={13} muted numberOfLines={1} style={{ marginTop: 4 }} selectable>{path}</T>
        </View>
        <IconBtn icon={XMarkIcon} size={20} box={44} label="Close" onPress={() => router.back()} style={{ marginTop: -8, marginRight: -10 }} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: insets.bottom + 28 }}>
        {text != null ? (body.trim() ? <Markdown text={body} size={15} /> : <T muted>This note is empty.</T>)
          : gone ? <T muted accessibilityRole="alert">This note is no longer there.</T>
          : failed ? (
            <View style={{ gap: 12, alignItems: 'flex-start', marginTop: 8 }}>
              <T color={colors.red} accessibilityRole="alert">Couldn’t open this note: {failed}</T>
              <Btn compact title="Try again" onPress={retry} />
            </View>
          ) : <Spinner />}
      </ScrollView>
    </View>
  )
}

const st = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingHorizontal: 20, paddingTop: 24, paddingBottom: 12 },
})
