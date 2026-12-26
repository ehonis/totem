// The in-app reader (web/src/feed/Reader.tsx): the page's text as the bridge
// extracted it, in a page sheet, the card's summary while it loads. Reaching the
// end is the "read to the end" signal; the site is a deliberate tap away.
import React, { useEffect, useRef, useState } from 'react'
import { Linking, Modal, ScrollView, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import IconX from '@tabler/icons-react-native/dist/esm/icons/IconX.mjs'
import IconExternalLink from '@tabler/icons-react-native/dist/esm/icons/IconExternalLink.mjs'
import { ApiError, AuthError } from '../../lib/api'
import { getReader } from '../../lib/feed/api'
import type { FeedCard, ReaderDoc } from '../../lib/feed/types'
import { alpha, colors } from '../../theme'
import { T } from '../../ui/Text'
import { IconBtn, Press } from '../../ui/kit'

export default function Reader({ card, onClose, onReadEnd }: { card: FeedCard; onClose: () => void; onReadEnd: (card: FeedCard) => void }) {
  const [doc, setDoc] = useState<ReaderDoc | null>(null)
  const [error, setError] = useState('')
  const ended = useRef(false)

  useEffect(() => {
    let live = true
    getReader(card.id)
      .then((d) => { if (live) setDoc(d) })
      .catch((e) => { if (live && !(e instanceof AuthError)) setError(e instanceof ApiError ? e.message : String(e?.message || e)) })
    return () => { live = false }
  }, [card.id])

  const end = () => { if (!ended.current && doc) { ended.current = true; onReadEnd(card) } }
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent
    if (contentOffset.y + layoutMeasurement.height >= contentSize.height - 80) end()
  }

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={st.sheet}>
        <View style={st.bar}>
          <T size={13} muted numberOfLines={1} style={{ flex: 1 }}>{doc?.site || card.data.site || ''}{doc ? ` · ${doc.minutes} min` : ''}</T>
          {card.url && /^https?:\/\//i.test(card.url) ? (
            <Press onPress={() => void Linking.openURL(card.url!)} style={st.open} accessibilityRole="link">
              <IconExternalLink size={14} color={colors.muted} strokeWidth={1.75} />
              <T size={13} muted>Open site</T>
            </Press>
          ) : null}
          <IconBtn icon={IconX} size={20} box={40} label="Close reader" onPress={onClose} />
        </View>
        <ScrollView
          contentContainerStyle={st.body}
          onScroll={onScroll}
          scrollEventThrottle={64}
          onContentSizeChange={(_w, h) => { if (doc && h < 700) end() }}
        >
          <T style={st.h1} accessibilityRole="header">{doc?.title || card.title}</T>
          {!doc && card.summary ? <T style={[st.p, st.lede]}>{card.summary}</T> : null}
          {!doc && !error ? <T size={14} muted>Loading the page…</T> : null}
          {error ? <T size={14} color={colors.red}>{error}</T> : null}
          {doc?.blocks.map((b, i) => (b.kind === 'h'
            ? <T key={i} style={st.h2}>{b.text}</T>
            : <T key={i} style={st.p} selectable>{b.kind === 'li' ? `• ${b.text}` : b.text}</T>))}
          {doc && doc.blocks.length === 0 ? <T size={14} muted>This page has no text the reader could find. Open the site to read it.</T> : null}
        </ScrollView>
      </View>
    </Modal>
  )
}

const st = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: colors.bg2 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 18, paddingRight: 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  open: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 40, paddingHorizontal: 8 },
  body: { padding: 20, paddingBottom: 60 },
  h1: { fontSize: 24, lineHeight: 30, fontWeight: '700', color: colors.text, marginBottom: 16 },
  h2: { fontSize: 18, lineHeight: 24, fontWeight: '600', color: colors.text, marginTop: 20, marginBottom: 8 },
  p: { fontSize: 17, lineHeight: 27, color: alpha(colors.text, 0.9), marginBottom: 14 },
  lede: { fontStyle: 'italic' },
})
