// The deck as a page he swipes: one card fills the screen and the next snaps in. Only
// the card on screen and the ones either side of it are drawn; the rest hold their place.
// What a scroll means is decided in deckPlay.ts (createPager), where node tests it.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ScrollView, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import { typeTick } from '../../ui/haptics'
import { useCalm } from '../habits/motion'
import { HoldDeck } from './cards/deckParts'
import { createPager, isNear } from './deckPlay'
import { SLOT_SIDE } from './styles'

export default function DeckPager({ index, count, foot, slotKey, onMove, renderSlot }: {
  index: number
  /** Every card and the end card. */
  count: number
  /** What a slot leaves free at its foot, for the tab bar. */
  foot: number
  slotKey: (i: number) => string
  onMove: (i: number) => void
  renderSlot: (i: number, active: boolean) => React.ReactNode
}) {
  const calm = useCalm()
  const scroller = useRef<ScrollView>(null)
  const [pager] = useState(() => createPager(index))
  const [height, setHeight] = useState(0)
  const [held, setHeld] = useState(false)
  const at = useRef(0)

  // Once per height: a new offset here would move the page under his finger.
  const start = useMemo(() => ({ x: 0, y: pager.index * height }), [pager, height])
  const jump = useCallback((animated: boolean) => scroller.current?.scrollTo({ y: pager.index * height, animated }), [pager, height])
  useEffect(() => {
    const glide = pager.go(index, calm)
    if (glide != null) jump(glide)
  }, [index, calm, jump, pager])
  // The deck opens where he left it, and stays on his card when the page's height changes.
  useEffect(() => { if (height) jump(false) }, [height, jump])

  const onLayout = (e: LayoutChangeEvent) => {
    const h = Math.round(e.nativeEvent.layout.height)
    if (h > 0 && h !== height) setHeight(h)
  }
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    at.current = e.nativeEvent.contentOffset.y
    // While the page is turning to a new height, a scroll says nothing about his place.
    if (Math.abs(e.nativeEvent.layoutMeasurement.height - height) > 1) return
    const to = pager.scrolled(at.current, height, count)
    if (to != null) { typeTick(); onMove(to) }
  }
  // More cards were dealt: the way to them may only be long enough now.
  const onContentSizeChange = () => { if (height && Math.abs(at.current - pager.index * height) > height) jump(false) }

  return (
    <View style={{ flex: 1 }} onLayout={onLayout}>
      {height ? (
        <HoldDeck value={setHeld}>
          <ScrollView
            ref={scroller}
            style={{ flex: 1 }}
            pagingEnabled
            scrollEnabled={!held}
            contentOffset={start}
            contentInsetAdjustmentBehavior="never"
            automaticallyAdjustContentInsets={false}
            showsVerticalScrollIndicator={false}
            scrollsToTop={false}
            directionalLockEnabled
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={16}
            onScroll={onScroll}
            onScrollBeginDrag={() => pager.held()}
            onContentSizeChange={onContentSizeChange}
          >
            {Array.from({ length: count }, (_, i) => {
              const away = i !== index
              return (
                <View key={slotKey(i)} style={{ height, paddingHorizontal: SLOT_SIDE, paddingBottom: foot }}
                  accessibilityElementsHidden={away} importantForAccessibility={away ? 'no-hide-descendants' : 'auto'} aria-hidden={away || undefined}>
                  {isNear(i, index) ? renderSlot(i, !away) : null}
                </View>
              )
            })}
          </ScrollView>
        </HoldDeck>
      ) : null}
    </View>
  )
}
