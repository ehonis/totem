// The facts he kept, as small cards: find one by a word, read its story, or start a chat
// from it (web/src/feed/KeptShelf.tsx).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FlatList, StyleSheet, View } from 'react-native'
import { Image } from 'expo-image'
import IconHeartFilled from '@tabler/icons-react-native/dist/esm/icons/IconHeartFilled.mjs'
import IconMessageCircle from '@tabler/icons-react-native/dist/esm/icons/IconMessageCircle.mjs'
import IconSearch from '@tabler/icons-react-native/dist/esm/icons/IconSearch.mjs'
import { ApiError, AuthError, authHeaders } from '../../lib/api'
import { feedCardContext } from '../../lib/chat/about/context'
import { bridgeUrl } from '../../lib/connection'
import { getKept } from '../../lib/feed/api'
import { dayText, lookOf } from '../../lib/feed/deck'
import type { FeedCard, KeptFacts, OnThisDayData } from '../../lib/feed/types'
import { alpha, colors } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, IconBtn, Input, Press } from '../../ui/kit'
import { chatAbout } from '../../ui/chatAbout'
import { useWindowInsets } from '../../ui/windowInsets'
import { announce } from './announce'
import { SourceLine } from './cards/deckParts'
import Sheet from './Sheet'

export default function KeptShelf({ onClose, onUnkeep }: { onClose: () => void; onUnkeep: (card: FeedCard) => Promise<void> }) {
  const insets = useWindowInsets()
  const [q, setQ] = useState('')
  const [kept, setKept] = useState<KeptFacts | null>(null)
  const [error, setError] = useState('')
  const [again, setAgain] = useState(0)
  const [stuck, setStuck] = useState<string | null>(null)
  const asked = useRef(0)
  const word = q.trim()

  useEffect(() => {
    const mine = ++asked.current
    const t = setTimeout(() => {
      getKept(word).then(
        (k) => { if (mine === asked.current) { setKept(k); setError('') } },
        (e) => { if (mine === asked.current && !(e instanceof AuthError)) setError(e instanceof ApiError ? e.message : 'Totem is not answering. Everything you kept is safe.') },
      )
    }, word ? 180 : 0)
    return () => clearTimeout(t)
  }, [word, again])
  useEffect(() => () => { asked.current = -1 }, [])

  const drop = useCallback((card: FeedCard) => {
    setStuck(null)
    onUnkeep(card).then(
      () => setKept((k) => (k ? { total: Math.max(0, k.total - 1), cards: k.cards.filter((c) => c.id !== card.id) } : k)),
      (e) => { if (!(e instanceof AuthError)) { setStuck(card.id); announce('That did not save. It is still kept.') } },
    )
  }, [onUnkeep])
  // The sheet goes first: the chat opens on the page under it.
  const chat = useCallback((card: FeedCard) => { onClose(); chatAbout(() => feedCardContext(card)) }, [onClose])

  return (
    <Sheet title="Kept" note={kept && !error ? (word ? `${kept.total} found` : `${kept.total} ${kept.total === 1 ? 'fact' : 'facts'}`) : undefined} onClose={onClose}>
      <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
        <Input icon={IconSearch} value={q} onChangeText={setQ} placeholder="Find a fact you kept" accessibilityLabel="Find a fact you kept" autoCorrect={false} clearButtonMode="while-editing" returnKeyType="search" />
      </View>
      <FlatList
        data={error ? [] : kept?.cards ?? []}
        keyExtractor={(c) => c.id}
        renderItem={({ item }) => <KeptCard card={item} stuck={stuck === item.id} onDrop={drop} onChat={chat} />}
        contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 16, paddingBottom: insets.bottom + 20, gap: 10 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        ListEmptyComponent={error ? (
          <Say title="Couldn't load what you kept" text={error}><Btn title="Try again" onPress={() => { setError(''); setKept(null); setAgain(again + 1) }} /></Say>
        ) : !kept ? (
          <View style={{ gap: 10 }} accessibilityLabel="Loading what you kept" accessible>{[0, 1, 2].map((i) => <View key={i} style={[st.card, { height: 128 }]} />)}</View>
        ) : (
          <Say title={word ? `Nothing kept matches “${word}”` : 'Nothing kept yet'} text={word ? 'Search looks at each fact and its story.' : 'Press Keep under a fact and it waits here, story and source included.'} />
        )}
      />
    </Sheet>
  )
}

const Say = ({ title, text, children }: { title: string; text: string; children?: React.ReactNode }) => (
  <View style={st.say}>
    <T size={18} weight={600} align="center">{title}</T>
    <T size={16} muted align="center" lineHeight={23}>{text}</T>
    {children}
  </View>
)

const KeptCard = React.memo(function KeptCard({ card, stuck, onDrop, onChat }: { card: FeedCard; stuck: boolean; onDrop: (card: FeedCard) => void; onChat: (card: FeedCard) => void }) {
  const d = card.data as OnThisDayData
  const [open, setOpen] = useState(false)
  const [noPicture, setNoPicture] = useState(!d.picture)
  const { color } = lookOf(card.type)
  // Kept between renders: a new object has the picture fetched again.
  const source = useMemo(() => ({ uri: bridgeUrl(`/api/feed/cards/${encodeURIComponent(card.id)}/picture`), headers: authHeaders() }), [card.id])
  const year = card.type === 'onthisday' ? d.year ?? null : null
  return (
    <View style={st.card}>
      <View style={{ flexDirection: 'row', gap: 14 }}>
        <View style={{ flex: 1, gap: 4 }}>
          {year != null ? <T size={22} brand color={color} lineHeight={28} style={{ letterSpacing: -0.8 }}>{year}</T> : null}
          <T size={17} weight={600} lineHeight={23}>{dayText(card.title || d.text, year)}</T>
        </View>
        {noPicture ? null : (
          <Image source={source} style={st.picture} contentFit="cover" recyclingKey={card.id} onError={() => setNoPicture(true)} />
        )}
      </View>
      {open ? (
        <View style={{ gap: 6 }}>
          <T size={16} lineHeight={24} color={alpha(colors.text, 0.86)}>{d.story}</T>
          <SourceLine source={d.source} creditUrl={d.picture?.creditUrl} color={color} />
        </View>
      ) : null}
      {stuck ? <T size={15} color={colors.red}>That did not save. It is still kept.</T> : null}
      <View style={st.acts}>
        {d.story ? <Press style={st.act} onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }}><T size={15} weight={600}>{open ? 'Less' : 'The story'}</T></Press> : null}
        <Press style={st.act} onPress={() => onChat(card)} accessibilityRole="button" accessibilityLabel="Chat about this fact"><IconMessageCircle size={17} color={colors.text} strokeWidth={1.75} /><T size={15} weight={600}>Chat</T></Press>
        <View style={{ flex: 1 }} />
        <IconBtn icon={IconHeartFilled} size={20} box={44} color={colors.red} label="Stop keeping this fact" onPress={() => onDrop(card)} />
      </View>
    </View>
  )
})

const st = StyleSheet.create({
  card: { backgroundColor: colors.bg2, borderRadius: 18, padding: 16, paddingBottom: 6, gap: 10 },
  picture: { width: 76, height: 76, borderRadius: 12, backgroundColor: colors.bg3 },
  acts: { flexDirection: 'row', alignItems: 'center', gap: 18 },
  act: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  say: { alignItems: 'center', gap: 8, paddingHorizontal: 24, paddingTop: 48 },
})
