// Search: plain keyword search over memory, chats, tasks, lists,
// projects and totems (web SearchView.tsx + search.css, phone layout). A result's
// full text opens as a sheet rather than expanding in the list.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshControl, ScrollView, StyleSheet, TextInput, View } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { AuthError, getNote, getSearchDoc, searchEverything, type SearchHit, type SearchResponse } from '../../lib/api'
import { Hi, MagnifyingGlassIcon, XMarkIcon, ChevronRightIcon, ArrowTopRightOnSquareIcon, ClockIcon, type IconType } from '../../lib/icons'
import { dayWords } from '../../lib/search/day'
import { addOpened, addSearch, dropSearch, lookUp, pickRecent, readRecents, saveRecents, settleOpened, type RecentItem, type Recents } from '../../lib/search/recents'
import { Screen, FAB_CLEARANCE } from '../../shell/Screen'
import { colors, fonts, alpha } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, Empty, Press } from '../../ui/kit'
import { tap } from '../../ui/haptics'
import { KINDS, KIND_IDS, kindOf, KindLabel, Marked, AddToChatMenu, openHit, openResultSheet, st as shared } from './shared'

const noneOpened = (kinds: string[]) => `Nothing you opened lately is in ${KINDS.filter((k) => kinds.includes(k.id)).map((k) => k.label).join(' or ')}.`

export default function SearchScreen() {
  const [query, setQuery] = useState('')
  const [kinds, setKinds] = useState<string[]>([])
  const [res, setRes] = useState<SearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [focused, setFocused] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [nonce, setNonce] = useState(0)
  const [failed, setFailed] = useState('')
  const [recents, setRecents] = useState<Recents>(() => readRecents(localStorage))
  const input = useRef<TextInput>(null)
  const seq = useRef(0)

  // Search as you type, a beat after the last key. A stale reply never
  // overwrites a newer one.
  useEffect(() => {
    const q = query.trim()
    const mine = ++seq.current
    setFailed('')
    if (!q) { setRes(null); setLoading(false); setRefreshing(false); return }
    setLoading(true)
    const t = setTimeout(() => {
      searchEverything(q, kinds.length ? kinds : KIND_IDS)
        .then((r) => { if (mine === seq.current) setRes(r) })
        .catch((e) => { if (mine === seq.current && !(e instanceof AuthError)) { setRes(null); setFailed(e.message || 'Totem didn’t answer.') } })
        .finally(() => { if (mine === seq.current) { setLoading(false); setRefreshing(false) } })
    }, 140)
    return () => clearTimeout(t)
  }, [query, kinds, nonce])

  const toggleKind = (id: string) => setKinds((k) => (k.includes(id) ? k.filter((x) => x !== id) : [...k, id]))

  const remember = useCallback((change: (r: Recents) => Recents) => setRecents(saveRecents(localStorage, change(readRecents(localStorage)))), [])
  // A result he opened: it and the words that found it are worth offering again.
  const opened = (hit: SearchHit) => remember((r) => addOpened(addSearch(r, query), hit))

  // What each recent item is now, asked once a visit: a deleted one leaves the list
  // before he can tap it, and a note's section that moved is opened where it is.
  const looked = useRef(new Map<string, Promise<RecentItem | null>>())
  const lookAgain = useCallback((item: RecentItem) => {
    const asked = looked.current.get(item.id) ?? lookUp(item, { doc: getSearchDoc, note: getNote })
    looked.current.set(item.id, asked)
    return asked
  }, [])
  // Counts what he did since: a recent item still being looked up opens only if nothing.
  const did = useRef(0)
  const showRecents = !query.trim()
  useFocusEffect(useCallback(() => {
    if (!showRecents) return
    looked.current.clear()
    for (const item of readRecents(localStorage).opened) {
      void lookAgain(item).then((now) => { if (JSON.stringify(now) !== JSON.stringify(item)) remember((r) => settleOpened(r, item.id, now)) })
    }
    // This tab stays mounted: another screen in front of it, or a search begun, ends the wait.
    return () => { did.current += 1 }
  }, [showRecents, lookAgain, remember]))
  const reopen = async (item: RecentItem) => {
    const mine = ++did.current
    const now = await pickRecent(item, lookAgain(item), () => mine === did.current)
    if (!now) return
    remember((r) => addOpened(settleOpened(r, item.id, now), now))
    openHit({ ...now, date: null })
  }

  const q = query.trim()
  const results = res?.results || []
  const total = KIND_IDS.reduce((n, id) => n + (res?.counts?.[id] || 0), 0)

  return (
    <Screen title="Search" glow="search">
      <ScrollView
        contentContainerStyle={{ flexGrow: 1, padding: 16, paddingBottom: FAB_CLEARANCE }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={q ? <RefreshControl refreshing={refreshing} tintColor={colors.muted} onRefresh={() => { setRefreshing(true); setNonce((n) => n + 1) }} /> : undefined}
      >
        <View style={[st.box, focused && { borderColor: alpha(colors.accent, 0.6) }]}>
          <Hi icon={MagnifyingGlassIcon} size={18} color={colors.muted} />
          <TextInput
            ref={input}
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => { if (q) remember((r) => addSearch(r, q)) }}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder="Search memory, chats, tasks, lists…"
            placeholderTextColor={colors.muted}
            selectionColor={colors.accent}
            keyboardAppearance="dark"
            accessibilityLabel="Search everything"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="search"
            clearButtonMode="never"
            style={st.input}
          />
          {query ? (
            <Press onPress={() => { setQuery(''); input.current?.focus() }} accessibilityLabel="Clear" hitSlop={8} style={{ padding: 6 }}>
              <Hi icon={XMarkIcon} size={16} color={colors.muted} />
            </Press>
          ) : null}
        </View>

        <View style={st.kinds} accessibilityLabel="Filter by kind">
          {KINDS.map((k) => {
            const n = res?.counts?.[k.id] || 0
            const on = kinds.includes(k.id)
            const fg = on ? colors.text : colors.muted
            return (
              <Press
                key={k.id}
                onPress={() => { tap(); toggleKind(k.id) }}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                style={[st.kind, on && st.kindOn, q && !n && !on ? { opacity: 0.5 } : null]}
              >
                <Hi icon={k.icon} size={14} color={fg} />
                <T size={13} color={fg}>{k.label}</T>
                {q && n > 0 ? <T size={12} style={{ fontVariant: ['tabular-nums'] }}>{n}</T> : null}
              </Press>
            )
          })}
        </View>

        {!q ? <RecentLists recents={recents} kinds={kinds} onSearch={setQuery} onOpen={reopen} onChange={(change) => { did.current += 1; remember(change) }} /> : null}
        {q && loading && !res ? <T size={13} muted style={st.hint} accessibilityLiveRegion="polite">Searching…</T> : null}
        {q && failed ? (
          <View style={st.failed}>
            <T size={14} muted lineHeight={20} accessibilityRole="alert">Couldn’t search: {failed}</T>
            <Btn title="Try again" onPress={() => setNonce((n) => n + 1)} />
          </View>
        ) : null}
        {q && res && !results.length && !loading ? <T size={13} muted style={st.hint}>Nothing matches “{q}”.</T> : null}
        {res?.loose && results.length > 0 ? <T size={13} muted style={st.hint}>Nothing has every word, so these match some of them.</T> : null}

        <View style={loading ? { opacity: 0.6 } : null}>
          {results.map((hit, i) => <ResultRow key={hit.id} hit={hit} first={i === 0} onOpened={() => opened(hit)} />)}
        </View>
        {res && total > results.length ? (
          <T size={13} muted lineHeight={19} style={st.hint}>Showing the top {results.length} of {total}. Add a word or pick a kind to narrow it down.</T>
        ) : null}
      </ScrollView>
    </Screen>
  )
}

/** Before a search: the last searches and the last things opened, or what the page is for. */
function RecentLists({ recents, kinds, onSearch, onOpen, onChange }: {
  recents: Recents
  kinds: string[]
  onSearch: (words: string) => void
  onOpen: (item: RecentItem) => void
  onChange: (change: (r: Recents) => Recents) => void
}) {
  const { searches } = recents
  const all = recents.opened.filter((x) => kindOf(x.kind))
  const opened = all.filter((x) => !kinds.length || kinds.includes(x.kind))
  if (!searches.length && !all.length) {
    return (
      <Empty icon={MagnifyingGlassIcon} style={st.empty}>
        <T size={17} weight={600} align="center" accessibilityRole="header">Find anything you’ve kept</T>
        <T size={14} muted align="center" lineHeight={20} style={{ maxWidth: 280 }}>Your last searches and what you opened from them will be here.</T>
      </Empty>
    )
  }
  return (
    <>
      {searches.length ? (
        <RecentSection title="Recent searches" label="Clear recent searches" onClear={() => onChange((r) => ({ ...r, searches: [] }))}>
          {searches.map((words, i) => (
            <RecentRow key={words} icon={ClockIcon} title={words} first={!i} onPress={() => onSearch(words)} onRemove={() => onChange((r) => dropSearch(r, words))} />
          ))}
        </RecentSection>
      ) : null}
      {opened.length ? (
        <RecentSection title="Recently opened" label="Clear recently opened" onClear={() => onChange((r) => ({ ...r, opened: [] }))}>
          {opened.map((item, i) => {
            const kind = kindOf(item.kind)!
            return <RecentRow key={item.id} icon={kind.icon} title={item.title} kind={kind.label} first={!i} onPress={() => onOpen(item)} onRemove={() => onChange((r) => settleOpened(r, item.id, null))} />
          })}
        </RecentSection>
      ) : null}
      {all.length && !opened.length ? <T size={13} muted style={st.hint}>{noneOpened(kinds)}</T> : null}
    </>
  )
}

function RecentSection({ title, label, onClear, children }: { title: string; label: string; onClear: () => void; children: React.ReactNode }) {
  return (
    <View style={st.recents}>
      <View style={st.recentHead}>
        <T size={15} weight={600} accessibilityRole="header">{title}</T>
        <Press haptic onPress={onClear} accessibilityRole="button" accessibilityLabel={label} style={st.forget}><T size={14} muted>Clear</T></Press>
      </View>
      {children}
    </View>
  )
}

function RecentRow({ icon, title, kind, first, onPress, onRemove }: { icon: IconType; title: string; kind?: string; first: boolean; onPress: () => void; onRemove: () => void }) {
  return (
    <View style={[st.recent, !first && st.recentRule]}>
      <Press onPress={() => { tap(); onPress() }} accessibilityRole="button" accessibilityLabel={kind ? `${title}, ${kind}` : title} style={st.recentOpen}>
        <Hi icon={icon} size={17} color={colors.muted} />
        <T size={16} numberOfLines={1} style={{ flex: 1 }}>{title}</T>
        {kind ? <T size={13} muted>{kind}</T> : null}
      </Press>
      <Press onPress={() => { tap(); onRemove() }} accessibilityRole="button" accessibilityLabel={`Remove “${title}”`} style={st.recentX}>
        <Hi icon={XMarkIcon} size={15} color={colors.muted} />
      </Press>
    </View>
  )
}

function ResultRow({ hit, first, onOpened }: { hit: SearchHit; first: boolean; onOpened: () => void }) {
  const read = () => { onOpened(); openResultSheet(hit) }
  return (
    <View style={[st.hit, !first && st.hitRule]}>
      {/* Phone layout: kind and date on one line, the title below it at full width. */}
      <View style={st.head}>
        <KindLabel kind={hit.kind} />
        <View style={{ flex: 1 }} />
        {hit.date ? <T size={13} muted>{dayWords(hit.date)}</T> : null}
      </View>
      <Press onPress={read} accessibilityRole="button">
        <T size={15} weight={600} style={{ marginTop: 4 }}><Marked text={hit.titleMarked || hit.title} /></T>
      </Press>
      {hit.snippet ? (
        <T size={14} lineHeight={21} color="#c3c8d4" style={{ marginTop: 6 }}><Marked text={hit.snippet} /></T>
      ) : null}
      <View style={st.actions}>
        <Press haptic onPress={read} accessibilityRole="button" style={[st.ghost, shared.sm]}>
          <Hi icon={ChevronRightIcon} size={14} color={colors.muted} />
          <T size={13} muted>Full text</T>
        </Press>
        <Press haptic onPress={() => { onOpened(); openHit(hit) }} accessibilityRole="button" style={[st.ghost, shared.sm]}>
          <Hi icon={ArrowTopRightOnSquareIcon} size={14} color={colors.muted} />
          <T size={13} muted>Open</T>
        </Press>
        <AddToChatMenu hit={hit} />
      </View>
    </View>
  )
}

const st = StyleSheet.create({
  box: {
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, marginBottom: 12,
    backgroundColor: colors.bg2, borderWidth: 1, borderColor: colors.line, borderRadius: 12,
  },
  input: { flex: 1, minWidth: 0, color: colors.text, fontSize: 16, fontFamily: fonts[400], paddingVertical: 13, paddingHorizontal: 10 },
  kinds: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 16 },
  kind: {
    flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, paddingHorizontal: 11,
    borderRadius: 999, borderWidth: 1, borderColor: colors.line,
  },
  kindOn: { borderColor: colors.accent, backgroundColor: alpha(colors.accent, 0.14) },
  hint: { marginTop: 4, marginHorizontal: 2, marginBottom: 14 },
  empty: { flex: 1, justifyContent: 'center', paddingBottom: 80 },
  failed: { alignItems: 'flex-start', gap: 12, marginTop: 4, marginHorizontal: 2 },
  recents: { marginBottom: 20 },
  recentHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 2 },
  forget: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, marginRight: -4 },
  recent: { flexDirection: 'row', alignItems: 'center' },
  recentRule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  recentOpen: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingLeft: 2 },
  recentX: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -4 },
  hit: { paddingVertical: 14, paddingHorizontal: 2 },
  hitRule: { borderTopWidth: 1, borderTopColor: colors.line },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 },
  ghost: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: 'transparent' },
})
