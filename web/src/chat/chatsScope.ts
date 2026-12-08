// What the chats panel lists (ChatsNav.tsx's scope button): every chat, the ones at
// Home, or one project with its folders. Per device, in localStorage. Its own module
// so New chat and settling the open chat (settleOpen.ts) read it without the panel.
import { useSyncExternalStore } from 'react'
import { getState, openProject } from './store'
import { validScope, inScope, type SidebarScope } from './sidebar'
import type { ChatThread, Project } from './types'

const SCOPE_KEY = 'totem.chats.scope'
const readScope = () => { try { return localStorage.getItem(SCOPE_KEY) || 'all' } catch { return 'all' } }
let scope: string = readScope()
const scopeSubs = new Set<() => void>()

export function setSidebarScope(next: SidebarScope) {
  scope = next
  try { localStorage.setItem(SCOPE_KEY, next) } catch { /* private window */ }
  scopeSubs.forEach((fn) => fn())
}

/** The scope, or every chat once its project is gone. */
export function useScope(projects: Project[]): SidebarScope {
  const raw = useSyncExternalStore((fn) => { scopeSubs.add(fn); return () => { scopeSubs.delete(fn) } }, () => scope)
  return validScope(raw, projects)
}

/** The scope now, for code outside React. */
export const getSidebarScope = (): SidebarScope => validScope(scope, getState().projects)

/** Where "New chat" starts one: the project the list is scoped to, else Home. */
export function newChatInScope() {
  const s = getSidebarScope()
  openProject(s !== 'all' && s !== 'home' ? s : null)
}

/** A chat opened from outside the list (Search): widen the list to every chat if the scope hides it. */
export function revealInSidebar(t: Pick<ChatThread, 'projectId'>) {
  if (!inScope(t, getSidebarScope(), getState().projects)) setSidebarScope('all')
}
