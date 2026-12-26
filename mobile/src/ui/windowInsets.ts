// Safe-area insets for a Modal opened from a page. Inside a tab the nearest
// SafeAreaProvider is the tab's, and its bottom inset includes iOS's tab bar; a Modal
// covers the bar, so its bottom is the window's (the home indicator). The app is
// portrait only, so the window's insets from launch hold.
import { initialWindowMetrics, useSafeAreaInsets, type EdgeInsets } from 'react-native-safe-area-context'

export function useWindowInsets(): EdgeInsets {
  const near = useSafeAreaInsets()
  const window = initialWindowMetrics?.insets
  return window ? { ...near, bottom: window.bottom } : near
}
