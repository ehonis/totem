// The conversation's scroller and the dock under it, keyboard-aware the way T3
// Code's ThreadDetailScreen is: a LegendList that ends in a spacer as tall as the
// composer, a composer that rides the keyboard (KeyboardStickyView),
// and the list lifting with the keyboard only while it is at the end (ChatGPT's
// behaviour; scrolled up to read, it stays put). While a reply streams the list
// stays pinned to the end, until a finger scrolls it away.
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { ScrollView, useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import { KeyboardAvoidingView, KeyboardStickyView } from 'react-native-keyboard-controller'
import { KeyboardAwareLegendList } from '@legendapp/list/keyboard'
import { LinearGradient } from 'expo-linear-gradient'
import type { LegendListRef } from '@legendapp/list/react-native'
import { useIsFocused } from 'expo-router'
import { setToastFloor } from '../../ui/toastFloor'
import { BAR_SCRIM } from '../../shell/Screen'

// The dock's height as last measured: a chat opens with its end above the
// composer at once rather than a guessed 120 pt corrected a frame later.
let lastDockHeight = 120
// For this long after a chat opens at its end, a row measuring taller than its
// estimate pulls the list back to the end, so a miss never strands it short.
const SETTLE_MS = 1500
// A chat is drawn once its list has landed at the end (T3 Code's feed), so rows are never seen
// moving into place: the list says it is ready while rows measured during its first scroll can
// still leave it hundreds of points short. Shown after this long whatever the list says.
const SHOW_BY_MS = 700

export interface ChatFrameHandle {
  scrollToEnd: (animated?: boolean) => void
  /** Bring one message into view (a search hit landing on it). */
  scrollToIndex: (index: number, animated?: boolean) => void
}

export interface ChatFrameProps<T> {
  data: T[]
  /** A new key remounts the list, so another chat opens at its end. */
  listKey?: string
  keyExtractor: (item: T) => string
  renderItem: (item: T, index: number) => React.ReactElement
  extraData?: unknown
  /** Rows of one type share an average height, which the list guesses unmeasured ones by. */
  itemType?: (item: T) => string
  /** Shown instead of the list when there are no messages (the greeting). */
  empty: React.ReactNode | null
  /** The composer and what sits on it. Its height is the list's bottom inset. */
  dock: React.ReactNode
  /** How far the dock keeps off the bottom edge with the keyboard down. */
  dockBottom: number
  onAtEndChange?: (atEnd: boolean) => void
  /**
   * False while a search hit lands on an older message (src/lib/landing.ts): the list
   * opened at its end, and holding the end through an image or code block growing
   * the log would pull it back down from the message (the web's chat/follow.ts).
   */
  followEnd?: boolean
  /** Above the first message: earlier messages loading, or a way to try again. */
  header?: React.ReactElement | null
  /** He is reading up near the first message held (or the messages don't fill the screen): older ones are wanted. */
  onNearStart?: () => void
}

function Frame<T>({ listKey, data, keyExtractor, renderItem, extraData, itemType, empty, dock, dockBottom, onAtEndChange, followEnd = true, header, onNearStart }: ChatFrameProps<T>, ref: React.Ref<ChatFrameHandle>) {
  const listRef = useRef<LegendListRef>(null)
  // Every chat opens at its end, following it: a new listKey remounts the list,
  // and so does the list taking over from the greeting or the loading state.
  const listShown = !empty
  const atEnd = useRef(true)
  const mountedAt = useRef(Date.now())
  const dragged = useRef(false)
  useEffect(() => { mountedAt.current = Date.now(); dragged.current = false; atEnd.current = true; onAtEndChange?.(true) }, [listKey, listShown]) // eslint-disable-line react-hooks/exhaustive-deps
  // Each opening has its own number, so a chat left before it landed and opened again is hidden again.
  const opening = useRef({ key: null as string | null, id: 0 })
  const key = listShown ? listKey ?? '' : null
  if (opening.current.key !== key) opening.current = { key, id: opening.current.id + 1 }
  const openId = key === null ? null : opening.current.id
  const [shownId, setShownId] = useState<number | null>(null)
  const readyId = useRef<number | null>(null)
  const land = () => {
    if (shownId === openId || readyId.current !== openId) return
    const s = listRef.current?.getState()
    if (s && (!followEnd || dragged.current || s.distanceFromEnd <= 2)) setShownId(openId)
  }
  useEffect(() => {
    if (openId === null) { readyId.current = null; setShownId(null); return }
    const t = setTimeout(() => setShownId(openId), SHOW_BY_MS)
    return () => clearTimeout(t)
  }, [openId])
  const screen = useWindowDimensions()
  const [dockHeight, setDockHeight] = useState(lastDockHeight)
  useImperativeHandle(ref, () => ({
    scrollToEnd: (animated = true) => { listRef.current?.scrollToEnd({ animated }).catch?.(() => {}) },
    scrollToIndex: (index: number, animated = true) => { listRef.current?.scrollToIndex({ index, viewPosition: 0.3, animated })?.catch?.(() => {}) },
  }), [])
  // The keyboard covers the dock's bottom gap (the tab bar floats there), so the dock
  // rises by that much less than the keyboard, and the list and greeting rise with it.
  const lift = Math.max(0, dockBottom - 8)
  // Toasts stack just above the dock, so they never cover the composer.
  const focused = useIsFocused()
  useEffect(() => {
    if (!focused) return
    setToastFloor({ dock: dockHeight, lift })
    return () => setToastFloor({ dock: 0, lift: 0 })
  }, [focused, dockHeight, lift])

  // He moved it: a finger, or, once the chat has settled, VoiceOver or a tap on the status bar.
  const settled = () => dragged.current || Date.now() - mountedAt.current > SETTLE_MS
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement, contentInset } = e.nativeEvent
    const distance = contentSize.height + (contentInset?.bottom || 0) - (contentOffset.y + layoutMeasurement.height)
    const next = distance < END_SLACK
    land()
    // Rows measuring in as a chat opens are not him leaving the end.
    if (next !== atEnd.current && (next || settled() || !followEnd)) {
      atEnd.current = next
      onAtEndChange?.(next)
    }
    if (settled() && !next && contentOffset.y < layoutMeasurement.height * NEAR_START) onNearStart?.()
  }
  // A page that arrived may still leave him near the start, or the screen unfilled, with nothing more to scroll.
  const first = data.length ? keyExtractor(data[0]) : ''
  useEffect(() => {
    if (!listShown || !onNearStart) return
    const t = setTimeout(() => {
      const s = listRef.current?.getState()
      if (!s?.scrollLength) return
      if (s.contentLength <= s.scrollLength + END_SLACK || (settled() && !atEnd.current && s.scroll < s.scrollLength * NEAR_START)) onNearStart()
    }, 300)
    return () => clearTimeout(t)
  }, [first, listShown, listKey, onNearStart])
  // A row measured: while the chat is still settling at its end, stay there.
  const onItemSizeChanged = () => {
    land()
    if (dragged.current || !followEnd || Date.now() - mountedAt.current > SETTLE_MS) return
    listRef.current?.scrollToEnd({ animated: false })?.catch?.(() => {})
  }
  // One tree for both states, so the composer (and the keyboard) survive the first send.
  return (
    <View style={{ flex: 1 }}>
      {empty ? (
        // The greeting sits at the bottom, just above the composer, and lifts with the keyboard.
        <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={-lift} style={{ flex: 1 }}>
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end', paddingBottom: dockHeight }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
            {empty}
          </ScrollView>
        </KeyboardAvoidingView>
      ) : (
        <KeyboardAwareLegendList
          key={listKey}
          ref={listRef}
          data={data}
          extraData={extraData}
          keyExtractor={keyExtractor}
          renderItem={({ item, index }: { item: T; index: number }) => renderItem(item, index)}
          estimatedItemSize={240}
          estimatedListSize={screen}
          drawDistance={600}
          onReady={() => { readyId.current = openId; land() }}
          onLayout={land}
          onMetricsChange={land}
          // A row is laid out before it is seen: one taller than its estimate would otherwise be
          // drawn over the message under it for a frame.
          experimental_hideItemsUntilMeasured
          getItemType={itemType}
          alignItemsAtEnd
          initialScrollAtEnd
          maintainScrollAtEnd={followEnd ? MAINTAIN_END : false}
          // Only at the very end: a little way up to read, a streaming reply doesn't pull him back.
          maintainScrollAtEndThreshold={0}
          // An earlier page puts older messages in front: the one on screen stays put.
          maintainVisibleContentPosition={KEEP_IN_PLACE}
          ListHeaderComponent={header || undefined}
          onItemSizeChanged={onItemSizeChanged}
          onScrollBeginDrag={() => { dragged.current = true }}
          keyboardLiftBehavior="whenAtEnd"
          keyboardOffset={lift}
          // The composer floats over the list, so the list ends in room for it: the
          // last message stops just above the composer. (The library's composer
          // inset only extends the scroll range by how much the composer grows,
          // never by its own height, so the end sat underneath it.)
          ListFooterComponent={<View style={{ height: dockHeight + 12 }} />}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          onScroll={onScroll}
          scrollEventThrottle={32}
          contentContainerStyle={{ paddingTop: 8 }}
          style={{ flex: 1, opacity: shownId === openId ? 1 : 0 }}
        />
      )}
      <KeyboardStickyView
        pointerEvents="box-none"
        style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}
        // Up with the keyboard, keeping 8 pt above it.
        offset={{ closed: 0, opened: lift }}
      >
        <View
          onLayout={(e) => { const h = Math.round(e.nativeEvent.layout.height); lastDockHeight = h; setDockHeight(h) }}
          style={{ paddingBottom: dockBottom }}
        >
          {/* A scrim under the composer, so it stands off the chat's glow and the text behind it. */}
          <LinearGradient pointerEvents="none" colors={BAR_SCRIM} locations={[0, 0.4, 1]} style={st.scrim} />
          {dock}
        </View>
      </KeyboardStickyView>
    </View>
  )
}

/** Points from the end that still count as at the end. */
const END_SLACK = 80
/** Screens above the view at which older messages are read (the web's readEarlierSoon). */
const NEAR_START = 1.5
const MAINTAIN_END = { animated: false, on: { dataChange: true, itemLayout: true, layout: true } }
const KEEP_IN_PLACE = { data: true }
const st = {
  scrim: { position: 'absolute', left: 0, right: 0, top: -56, bottom: 0 },
} as const

const Inner = forwardRef(Frame) as <T>(p: ChatFrameProps<T> & { ref?: React.Ref<ChatFrameHandle> }) => React.ReactElement

// The KeyboardProvider this needs is in the root layout.
export default forwardRef(function ChatFrame<T>(props: ChatFrameProps<T>, ref: React.Ref<ChatFrameHandle>) {
  return <Inner {...props} ref={ref} />
}) as <T>(p: ChatFrameProps<T> & { ref?: React.Ref<ChatFrameHandle> }) => React.ReactElement
