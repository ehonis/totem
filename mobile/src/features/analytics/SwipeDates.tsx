// Pull the page sideways to step its dates. As the calendar's SwipePeriods, a horizontal scroll
// view one page wide that always bounces, so it follows the finger and leaves up and down to the
// page. Unlike it, the page stays mounted and nothing slides in: the figures change in place, the
// scroll position holds, and Reduce Motion has nothing to take away.
import React, { useState } from 'react'
import { ScrollView, View } from 'react-native'

export function SwipeDates({ onSwipe, children }: { onSwipe: (offset: number) => void; children: React.ReactNode }) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  return <View style={{ flex: 1 }} onLayout={(e) => { const { width, height } = e.nativeEvent.layout; setSize({ width, height }) }}>
    {size && <ScrollView horizontal bounces alwaysBounceHorizontal alwaysBounceVertical={false} directionalLockEnabled keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false} scrollEventThrottle={16} onScrollEndDrag={(e) => onSwipe(e.nativeEvent.contentOffset.x)} style={{ flex: 1 }}>
      <View style={size}>{children}</View>
    </ScrollView>}
  </View>
}
