// The few navigations every screen needs: go to a dashboard tab or Productivity
// tool, open a chat, start a new one, open the drawer. Where each lands is
// decided in routes.ts.
import { useEffect, useRef } from 'react'
import { AppState } from 'react-native'
import { router, usePathname } from 'expo-router'
import { DrawerActions } from 'expo-router/react-navigation'
import { setActive, requestVoice } from '../lib/chat/store'
import { requestNewChat } from '../features/chat/appDrafts'
import { newChatInScope } from '../features/chat/chatsScope'
import { api } from '../lib/api'
import { pageId, pageTracker } from '../lib/analytics/pages'
import { resumedFromUpdate } from './otaUpdates'
import { resolveNav, type NavTarget } from './routes'

// What nav.ts exported before routes.ts existed, so code written against it keeps working.
// New code imports route data from routes.ts.
export { TAB_ROUTES, PRODUCTIVITY_APPS, type TabId, type ProductivityApp } from './routes'

/**
 * The web's navigate(): a tab id, a Productivity tool id ("todos"), or a
 * partial route. Lets ported code that calls onNavigate('calendar') work as-is.
 */
export function navigateTo(target: NavTarget) {
  const to = resolveNav(target)
  router.navigate(to.params ? ({ pathname: to.pathname, params: to.params } as any) : (to.pathname as any))
}

/** Open a chat (or a new one with null). The chat screen reads the store's activeId. */
export function openChat(threadId: string | null = null) {
  setActive(threadId)
  router.navigate('/chat')
}

export function newChat() {
  // In the project the drawer's list is scoped to, else at Home (features/chat/chatsScope.ts).
  newChatInScope()
  openChat(null)
  requestNewChat()
}

/** One-tap voice: a fresh chat that opens straight into voice mode. */
export function startVoice() {
  requestVoice()
  router.navigate('/chat')
}

/** Open the drawer from any screen inside it (the action bubbles up to the drawer). */
export function openDrawer(navigation: { dispatch: (a: any) => void }) {
  navigation.dispatch(DrawerActions.openDrawer())
}

/**
 * Tells the bridge which page he opened, by its id alone (lib/analytics/pages.ts). Mounted
 * once in the signed-in app; draws nothing, so moving about redraws nothing. A page passed
 * through on the way to another (the landing tab at launch) does not count, nor does one
 * opened while iOS runs the app unseen, nor the page an update put him back on. A bridge
 * out of reach, or too old to know the route, only means it is not kept.
 */
export function PageOpens() {
  const path = usePathname()
  const track = useRef<ReturnType<typeof pageTracker> | null>(null)
  useEffect(() => {
    const page = pageId(path)
    if (!page) return
    const note = () => {
      if (AppState.currentState !== 'active') return
      if (!track.current) {
        const resumed = resumedFromUpdate()
        track.current = pageTracker(sendPageOpen, resumed && (resumed.chatId ? 'chat' : pageId(resumed.path)))
      }
      track.current(page)
    }
    const settled = setTimeout(note, 1000)
    const awake = AppState.addEventListener('change', note)
    return () => { clearTimeout(settled); awake.remove() }
  }, [path])
  return null
}

const sendPageOpen = (page: string) => {
  api('/api/analytics/page-opens', { method: 'POST', body: JSON.stringify({ page, client: 'app' }) }).catch(() => {})
}
