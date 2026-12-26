// Says a line to VoiceOver after whatever it is reading, so a card turned over or an
// answer landing is heard even as the focus moves.
import { AccessibilityInfo } from 'react-native'

export function announce(text: string) {
  if (!text) return
  if (AccessibilityInfo.announceForAccessibilityWithOptions) AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true })
  else AccessibilityInfo.announceForAccessibility(text)
}
