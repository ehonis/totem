import React, { useSyncExternalStore } from 'react'
import UsageChips from '../chat/UsageChips'

// The Mac app's title strip (shell.css, `html[data-desktop="macos"]`) holds the
// traffic lights at its left and the AI usage pills at its right, on every page.
// While it is there, the chat header and the rail's foot leave the pills out, so
// they show once and stop moving between the two. Full screen (`wc-fullscreen`,
// no lights, no strip) and the phone layout (720px and under) put them back
// where they were; Windows, browsers and phones never have the strip.

const WIDE = '(min-width: 721px)'

function inStrip(): boolean {
  if (typeof document === 'undefined') return false
  const root = document.documentElement
  if (root.dataset.desktop !== 'macos' || root.classList.contains('wc-fullscreen')) return false
  return window.matchMedia?.(WIDE).matches ?? true
}

function subscribe(onChange: () => void) {
  // installWindowChrome sets data-desktop and toggles wc-fullscreen on <html>.
  const mo = new MutationObserver(onChange)
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-desktop'] })
  const mq = window.matchMedia?.(WIDE)
  mq?.addEventListener?.('change', onChange)
  return () => { mo.disconnect(); mq?.removeEventListener?.('change', onChange) }
}

/** The usage pills live in the Mac app's title strip right now. */
export function useUsageInTitleStrip(): boolean {
  return useSyncExternalStore(subscribe, inStrip, () => false)
}

/**
 * The pills at the strip's right end. Only the pills take clicks: the box around
 * them lets presses through to the shell, so the rest of the strip still drags
 * the window (dragsWindow in desktop.ts).
 */
export default function TitleStripUsage({ onManage }: { onManage?: () => void }) {
  const show = useUsageInTitleStrip()
  if (!show) return null
  return (
    <div className="sh-strip-usage">
      <UsageChips strip onManage={onManage} />
    </div>
  )
}
