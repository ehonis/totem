// One search result's full text (the web's "Full text" expander), as a sheet:
// where it lives, the document rendered as Markdown, and Open / Add to chat.
import React, { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AuthError, getNote, getSearchDoc, type SearchHit } from '../../lib/api'
import { ArrowTopRightOnSquareIcon, XMarkIcon } from '../../lib/icons'
import { pushError } from '../../lib/toast'
import { dayWords } from '../../lib/search/day'
import Markdown from '../../ui/Markdown'
import { colors, fonts } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, IconBtn, Spinner } from '../../ui/kit'
import { AddToChatMenu, KindLabel, Marked, openHit, recallHit } from './shared'

export default function SearchResultSheet() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const insets = useSafeAreaInsets()
  const [doc, setDoc] = useState<(SearchHit & { body: string; location: string }) | null>(null)
  const [failed, setFailed] = useState('')
  const known = id ? recallHit(id) : undefined
  const hit: SearchHit | null = known || (doc ? { ...doc } : null)

  useEffect(() => {
    if (!id) return
    let alive = true
    const path = recallHit(id)?.target?.path
    getSearchDoc(id)
      // The index can be half a minute behind an edit, and has nothing for an empty note: then the note itself.
      .catch(async (e) => {
        if (e?.status !== 404 || typeof path !== 'string') throw e
        return { ...recallHit(id)!, body: (await getNote(path)).markdown, location: path }
      })
      .then((d) => { if (alive) setDoc(d) })
      .catch((e) => {
        if (!alive || e instanceof AuthError) return
        setFailed(e.message)
        pushError(e.message)
      })
    return () => { alive = false }
  }, [id])

  // The title and Close sit above the scroller: a drag there (and on the grabber over
  // it) always moves the sheet, so it closes from anywhere in a long document.
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg2 }}>
      <View style={st.head}>
        <View style={{ flex: 1, minWidth: 0 }}>
          {hit ? <KindLabel kind={hit.kind} /> : null}
          <T size={19} weight={700} lineHeight={25} numberOfLines={4} style={{ marginTop: 6 }} selectable>
            {hit ? <Marked text={hit.titleMarked || hit.title} /> : ''}
          </T>
          {hit?.date ? <T size={13} muted style={{ marginTop: 4 }}>{dayWords(hit.date)}</T> : null}
        </View>
        <IconBtn icon={XMarkIcon} size={20} box={44} label="Close" onPress={() => router.back()} style={{ marginTop: -8, marginRight: -10 }} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: insets.bottom + 28 }}>
        {hit ? (
          <View style={st.actions}>
            <Btn compact title="Open" icon={ArrowTopRightOnSquareIcon} onPress={() => { router.back(); openHit(hit) }} />
            <AddToChatMenu hit={hit} onDone={() => router.back()} />
          </View>
        ) : null}

        {doc ? (
          <View style={st.full}>
            <T size={12} muted style={{ fontFamily: fonts.mono, marginBottom: 8 }} selectable>{doc.location}</T>
            {doc.body.trim() ? <Markdown text={doc.body} size={14} /> : <T muted>This note is empty.</T>}
          </View>
        ) : failed ? (
          <T muted style={{ marginTop: 16 }}>{failed}</T>
        ) : (
          <Spinner />
        )}
      </ScrollView>
    </View>
  )
}

const st = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingHorizontal: 20, paddingTop: 24, paddingBottom: 12 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 6, flexWrap: 'wrap' },
  // .search-hit-full
  full: { marginTop: 16, paddingVertical: 12, paddingHorizontal: 14, backgroundColor: colors.bg, borderWidth: 1, borderColor: colors.line, borderRadius: 10 },
})
