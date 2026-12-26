import React, { useState, useCallback, useEffect, useRef } from 'react'
import { clearSecret, getTerminalStatus } from './api'
import { getSettings, useSettings } from './settings'
import { parseLocation, readAddress, buildPath, toRoute, resolveTarget, withDefaults, type NavTarget, type Route } from './router'
import { COMMANDS, runCommand } from './shortcuts'
import { installDesktopHooks } from './desktop'
import { installDownloadLinks } from './downloads'
import { installLinkRouting } from './links'
import DownloadActivity from './components/DownloadActivity'
import { installChatAbout } from './chat/about/start'
import { installWorkAuth } from './work/state'
import { useShortcuts, useCommand } from './useShortcuts'
import { useInboxCount, describeInboxCount } from './useInboxCount'
import AuthGate from './components/AuthGate'
import { PAGES, PRELOAD_ORDER, preloadPages } from './pages'
// Pages load on demand (pages.ts); their styles stay in the first sheet, each where
// its page's import used to be, so the cascade is what it always was (page-css.ts).
import './components/OverviewView?page-css'
// Not lazy: the chat's approval cards draw its cards (chat/InboxCardRow.tsx), so it is in the first bundle anyway.
import InboxView from './components/InboxView'
import './components/ProductivityView?page-css'
import './components/BrainView?page-css'
import './components/SearchView?page-css'
import './components/DevView?page-css'
import './fleet/FleetView?page-css'
import './analytics/AnalyticsView?page-css'
import { useCliproxyStatus } from './cliproxy/api'
import './finance/MoneyView?page-css'
import { useMoneyConfigured } from './finance/api'
import './home/HomeView?page-css'
import { useHomeStatus, withHomeTab } from './home/status'
import './feed/FeedView?page-css'
import { useFeedStatus, withFeedTab } from './feed/status'
import ChatView from './components/ChatView'
import './messages/MessagesView?page-css'
import { useAppleStatus } from './messages/useAppleStatus'
import { appleEnabled } from './messages/api'
import './screen/ScreenView?page-css'
import { useScreenStatus } from './screen/useScreenStatus'
import { screenEnabled } from './screen/api'
import TitleStripUsage from './components/TitleStrip'
import { Rail, SidePanel, MobileBar, MobileDrawer, NewChatFab, usePanelOpen, useEdgeSwipe } from './components/Shell'
import { requestVoice, useChat } from './chat/store'
import { newChatInScope } from './chat/ChatsNav'
import { requestNewChat } from './chat/draftsWeb'
import './components/TotemsView?page-css'
import TotemsIcon from './components/TotemsIcon'
import './components/SettingsView?page-css'
import './components/TerminalPanel?page-css'
import UsageQuickPanels from './components/UsageQuickPanels'
import ShortcutOverlay from './components/ShortcutOverlay'
import NotificationCenter from './components/NotificationCenter'
import { useUnreadNotifications } from './useUnreadNotifications'
import { usePageOpens } from './analytics/usePageOpens'
import ToastHost from './components/ToastHost'
import TaskCardHost from './work/TaskCard'
import ThreadSearchHost from './chat/ThreadSearch'
import { installTaskNav } from './work/card'
import HabitCheckin from './components/HabitCheckin'
import RunningChats from './chat/RunningChats'
import type { MenuItem } from './todos/Menu'
import { NAV_ICONS } from './navIcons'
import { QUICK_PANEL_SHORTCUTS } from './quickPanels'
import { BellAlertIcon, BoltIcon, ChartBarIcon, CommandLineIcon, FolderIcon } from './icons'

interface TabDef {
  id: string
  label: string
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>
}

// Primary sidebar tabs — the ones the owner reaches for most often.
const PRIMARY_TABS: TabDef[] = [
  { id: 'overview', label: 'Overview', icon: NAV_ICONS.overview },
  { id: 'search', label: 'Search', icon: NAV_ICONS.search },
  { id: 'chat', label: 'Chat', icon: NAV_ICONS.chat },
  { id: 'productivity', label: 'Productivity', icon: NAV_ICONS.productivity },
  // CI, reviews and runners across the repos in data/dev.json, plus outside alerts.
  { id: 'dev', label: 'Dev', icon: NAV_ICONS.dev },
  // The owner's machines: health, uptime, resources, power and its cost.
  { id: 'fleet', label: 'Fleet', icon: NAV_ICONS.fleet },
  { id: 'analytics', label: 'Analytics', icon: NAV_ICONS.analytics },
]

// Messages from the Mac Totem runs on. Last on the rail, and only when the bridge
// says Apple data is on (APPLE_ENABLED on a Mac); the route works either way and
// explains itself. Chat's two bubbles are taken, so this is the single round one.
const MESSAGES_TAB_DEF: TabDef = { id: 'messages', label: 'Messages', icon: NAV_ICONS.messages }

// The desktop of the machine Totem runs on (SCREEN_ENABLED). Not on the rail: a
// Screen button on Fleet opens it, and the rail lights Fleet while it is open.
// Never in the phone drawer; /screen on a phone explains itself.
const SCREEN_TAB_DEF: TabDef = { id: 'screen', label: 'Screen', icon: NAV_ICONS.screen }

const MONEY_TAB_DEF: TabDef = { id: 'money', label: 'Money', icon: NAV_ICONS.money }

// Totem Home (home/): the room, music, health and automations, on the rail and in
// the phone drawer after Fleet once Home Assistant is set up; /home explains itself either way.
const HOME_TAB_DEF: TabDef = { id: 'home', label: 'Home', icon: NAV_ICONS.home }

// The Feed (feed/): today's short stream of cards that ends. On the rail and in the
// drawer after Productivity once switched on in Settings → Feed; /feed explains itself either way.
const FEED_TAB_DEF: TabDef = { id: 'feed', label: 'Feed', icon: NAV_ICONS.feed }

// The rail's logo opens it (badge for reports waiting); in the drawer right after Chat.
const TOTEMS_TAB_DEF: TabDef = { id: 'totems', label: 'Totems', icon: TotemsIcon }

// The notes graph. Opened less often than the rest, so on the rail it lives under More.
const BRAIN_TAB_DEF: TabDef = { id: 'brain', label: 'Brain', icon: NAV_ICONS.brain }
const QUICK_PANEL_ICONS = { limits: BoltIcon, activity: ChartBarIcon, repositories: FolderIcon }

// Settings lives at the bottom of the sidebar (replacing the old Disconnect link).
// It isn't in the tab arrays because it's pinned separately — except on a phone,
// where it folds into the More flyout with everything else that doesn't fit.
const SETTINGS_TAB = 'settings'
// Pages drawn over a moving colour glow (glow.css). The chat, editors and the
// Totems scene keep a plain background.
const GLOW_TABS = new Set(['overview', 'productivity', 'inbox', 'search', 'messages', 'fleet', 'home', 'feed', SETTINGS_TAB])
const SETTINGS_TAB_DEF: TabDef = { id: SETTINGS_TAB, label: 'Settings', icon: NAV_ICONS.settings }
// Inbox sits at the rail's foot, just above Settings; in the drawer it keeps its place after Productivity.
const INBOX_TAB_DEF: TabDef = { id: 'inbox', label: 'Inbox', icon: NAV_ICONS.inbox }

// The bottom bar fits five items with a readable label under each; past that the
// row silently scrolled and the last tabs sat off the right edge where nothing
// suggested they existed. On a phone only the first four are inline and the rest
// — Inbox included — live in the More flyout.
const NARROW_QUERY = '(max-width: 720px)'
const MOBILE_INLINE_TABS = 4

function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(NARROW_QUERY).matches ?? false)
  useEffect(() => {
    const mq = window.matchMedia?.(NARROW_QUERY)
    if (!mq) return
    const onChange = (e: MediaQueryListEvent) => setNarrow(e.matches)
    mq.addEventListener('change', onChange)
    setNarrow(mq.matches)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return narrow
}

const safeDecode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

// The terminal panel is app chrome rather than a tab, so its open state is
// remembered here instead of in the route.
const TERMINAL_OPEN_KEY = 'totem.terminal.open'

export default function App() {
  const settings = useSettings()
  const narrow = useNarrow()
  // AuthGate decides: a session cookie, a saved bridge secret, or proxy mode.
  const [unlocked, setUnlocked] = useState(false)
  const unlock = useCallback(() => setUnlocked(true), [])
  // Only polls once past the secret gate — before that every request 401s.
  const { open: inboxOpen, byKind: inboxByKind } = useInboxCount(unlocked)
  // A totem's chat with a report he hasn't read: the Totems tab says how many.
  const totemReports = useChat((s) => s.threads.reduce((n, t) => n + (t.totemId && t.needsReply && !s.runs[t.id] ? 1 : 0), 0))
  // The URL is the source of truth for where you are: /productivity/calendar,
  // /settings/providers, /chat?thread=…. See router.ts.
  const [route, setRoute] = useState<Route>(() => parseLocation(window.location, getSettings().landingTab))
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [panelOpen, setPanelOpen] = usePanelOpen(route.tab === 'messages')
  const [drawerOpen, setDrawerOpen] = useState(false)
  // On a phone an open Messages thread brings its own header (back, picture, name).
  const [messagesDetail, setMessagesDetail] = useState(false)
  // Not under the Settings dialog: the drawer would open hidden beneath it.
  useEdgeSwipe(narrow && route.tab !== SETTINGS_TAB, drawerOpen, setDrawerOpen)

  // Normalise the address bar once on boot: a legacy ?tab= link, or a bare "/"
  // resolved through the landing-tab pref, becomes the path it now maps to.
  useEffect(() => {
    const path = buildPath(route, window.location.search)
    if (path !== window.location.pathname + window.location.search + window.location.hash) {
      window.history.replaceState(window.history.state, '', path)
    }
    // Boot-time only: later navigation maintains the URL itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Coming back to a tab should land where you left it (Productivity on the app
  // you were using, Settings on the pane you were in) — the query-string router
  // got that for free by never clearing ?app=/?stab=.
  const lastVisit = useRef<Record<string, Partial<Route>>>({})
  // Settings is a dialog over the page that opened it (T3 Code's): that page
  // stays drawn underneath, and closing returns to it. `settingsEntry` says how
  // the dialog was reached, so closing can step Back rather than stack history.
  const behind = useRef<Route | null>(null)
  // The page's own URL (with ?thread= and the like), for closing without a Back.
  const behindUrl = useRef('')
  if (!behind.current) behind.current = route.tab === SETTINGS_TAB ? withDefaults(toRoute(getSettings().landingTab || 'overview')) : route
  // A fresh load of bare /settings is "bare" too: the phone opens on the list.
  const settingsEntry = useRef<{ pushed: boolean; bare: boolean } | null>(
    route.tab === SETTINGS_TAB ? { pushed: false, bare: /^\/settings\/?$/.test(window.location.pathname) } : null,
  )
  // Read inside navigate() so pushState stays out of the setState updater, which
  // React is free to run twice.
  const routeRef = useRef(route)
  useEffect(() => {
    routeRef.current = route
    lastVisit.current[route.tab] = { app: route.app, sub: route.sub }
    if (route.tab !== SETTINGS_TAB) {
      behind.current = route
      behindUrl.current = window.location.pathname + window.location.search + window.location.hash
      settingsEntry.current = null
    }
  }, [route])

  /** The open page rewrote its own address: what closing Settings puts back. */
  const noteAddress = useCallback(() => { behindUrl.current = window.location.pathname + window.location.search + window.location.hash }, [])

  /** Settings was reached some way other than navigate(): note how, for closing. */
  const noteSettingsEntry = useCallback((next: Route, pushed: boolean) => {
    if (next.tab === SETTINGS_TAB && routeRef.current.tab !== SETTINGS_TAB) {
      settingsEntry.current = { pushed, bare: /^\/settings\/?$/.test(window.location.pathname) }
    }
  }, [])

  // Real navigation, so Back/Forward walk the tabs you visited. Re-selecting the
  // tab you're already on replaces rather than stacking another entry.
  const navigate = useCallback((target: NavTarget) => {
    const current = routeRef.current
    const named = typeof target === 'string' ? target : target.tab
    const destination = toRoute({ tab: named ?? current.tab }).tab
    const next = resolveTarget(
      current, target, lastVisit.current[destination] || {}, getSettings().landingTab,
    )

    const path = buildPath(next, window.location.search)
    const here = window.location.pathname + window.location.search
    // Moving between Settings panes replaces, so Back leaves the dialog in one step.
    const within = current.tab === SETTINGS_TAB && next.tab === SETTINGS_TAB
    const method = within || path.split('#')[0] === here ? 'replaceState' : 'pushState'
    window.history[method](window.history.state, '', path)
    if (next.tab === SETTINGS_TAB && current.tab !== SETTINGS_TAB) {
      settingsEntry.current = { pushed: method === 'pushState', bare: !(typeof target === 'object' && target.sub) }
    }
    routeRef.current = next
    setRoute(next)
  }, [])

  const closeSettings = useCallback(() => {
    const entry = settingsEntry.current
    settingsEntry.current = null
    if (routeRef.current.tab !== SETTINGS_TAB) return
    if (entry?.pushed) { window.history.back(); return }
    // Opened from a link or a fresh load: there is no page to step back to.
    const to = behind.current!
    window.history.replaceState(window.history.state, '', behindUrl.current || buildPath(to, ''))
    routeRef.current = to
    setRoute(to)
  }, [])

  // Back/forward buttons and any external history change.
  useEffect(() => {
    // A Back or Forward into Settings (or a page's own pushState and popstate) has no page of ours to step back to: close replaces.
    const onPop = () => {
      const next = readAddress(getSettings().landingTab)
      noteSettingsEntry(next, false)
      setRoute(next)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  // The dot on the bell, and on the rail's More while the chats panel is hidden (useUnreadNotifications.ts).
  const unreadNotifications = useUnreadNotifications(notificationsOpen)

  const tab = route.tab
  const settingsOpen = tab === SETTINGS_TAB
  // What is drawn on the page: the route, or the page under the Settings dialog.
  const page = settingsOpen ? behind.current! : route
  const pageTab = page.tab
  const selectTab = navigate
  const selectApp = useCallback((app: string) => navigate({ tab: 'productivity', app }), [navigate])
  const selectSettings = useCallback((sub: string, hash?: string | null) => navigate({ tab: SETTINGS_TAB, sub, hash: hash || undefined }), [navigate])

  const onAuthError = useCallback(() => {
    clearSecret()
    setUnlocked(false)
  }, [])

  // --- Terminal panel ---
  // Availability is a server fact (TERMINAL_ENABLED), so ask once rather than
  // showing a toggle that would fail. `null` means "still asking".
  const [terminalAvailable, setTerminalAvailable] = useState<boolean | null>(null)
  const [terminalOpen, setTerminalOpen] = useState(
    () => localStorage.getItem(TERMINAL_OPEN_KEY) === 'true',
  )

  // Gated on `unlocked`: before the secret is entered this request can only 401,
  // and firing it from the login screen just puts a red herring in the console.
  useEffect(() => {
    if (!unlocked) return
    let cancelled = false
    getTerminalStatus()
      .then((status: { enabled?: boolean }) => {
        if (!cancelled) setTerminalAvailable(Boolean(status?.enabled))
      })
      // A bridge too old to know the route, or an auth blip: treat as unavailable
      // rather than surfacing an error for a feature the user did not ask for yet.
      .catch(() => { if (!cancelled) setTerminalAvailable(false) })
    return () => { cancelled = true }
  }, [unlocked])

  // Apple Messages: asked once after sign-in, like the terminal above.
  const { status: appleStatus, refresh: refreshAppleStatus } = useAppleStatus(unlocked, onAuthError)
  const { status: screenStatus, refresh: refreshScreenStatus } = useScreenStatus(unlocked, onAuthError)
  usePageOpens(route, unlocked)
  const { configured: cliproxyConfigured } = useCliproxyStatus(unlocked, onAuthError)
  const moneyConfigured = useMoneyConfigured(unlocked, onAuthError)
  const { status: homeStatus } = useHomeStatus(unlocked, onAuthError)
  const { enabled: feedEnabled } = useFeedStatus(unlocked, onAuthError)

  const toggleTerminal = useCallback(() => {
    setTerminalOpen((prev) => {
      localStorage.setItem(TERMINAL_OPEN_KEY, String(!prev))
      return !prev
    })
  }, [])

  // Ctrl+` (Cmd+` on a Mac) from anywhere, the way every editor does it. Capture
  // phase so it still works while the terminal itself has focus — xterm would
  // otherwise swallow the keystroke before it reached us.
  useEffect(() => {
    if (!terminalAvailable) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '`' || (!e.ctrlKey && !e.metaKey) || e.altKey) return
      e.preventDefault()
      e.stopPropagation()
      toggleTerminal()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [terminalAvailable, toggleTerminal])

  // `g k` reaches the terminal the same way Ctrl+` does — but only once the
  // bridge has confirmed it exists, so the shortcut can't open an empty panel.
  useCommand(COMMANDS.terminalToggle, () => { if (terminalAvailable) toggleTerminal() })

  // Leader-key navigation (shortcuts.ts). It's handed the same `navigate` the
  // sidebar uses, so a shortcut and a click land on exactly the same route —
  // including the "return to the pane you left" memory.
  const chord = useShortcuts(navigate)
  useEffect(() => installDesktopHooks(navigate), [navigate])
  useEffect(() => installDownloadLinks(), [])
  useEffect(() => installLinkRouting(), [])
  // "Chat about this" on any card opens the chat through the same router.
  useEffect(() => installChatAbout({ navigate, onAuthError }), [navigate, onAuthError])
  useEffect(() => installTaskNav({ navigate }), [navigate])
  // The chats panel's Tasks face signs out on a 401 like everything else.
  useEffect(() => installWorkAuth(onAuthError), [onAuthError])

  const terminalVisible = Boolean(terminalAvailable) && terminalOpen

  // Every page's code, fetched while the window is idle once signed in, so a rail
  // click draws at once as it did when everything was in one bundle (pages.ts).
  useEffect(() => {
    if (!unlocked) return
    return preloadPages(PRELOAD_ORDER.map((id) => PAGES[id]))
  }, [unlocked])
  // The terminal's (xterm) only where the bridge has it switched on.
  useEffect(() => {
    if (terminalAvailable) return preloadPages([PAGES.terminal])
  }, [terminalAvailable])

  // Reflect appearance prefs on the document root so they apply app-wide.
  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('reduce-motion', settings.reduceMotion)
    root.classList.toggle('density-compact', settings.compact)
  }, [settings.reduceMotion, settings.compact])

  // Behind the Settings dialog nothing can be reached by keyboard or a screen
  // reader: the rail, the chats panel, the page and the floating buttons go
  // inert. Toasts stay live; they sit above the dialog.
  useEffect(() => {
    if (!settingsOpen) return
    const behind = [...document.querySelectorAll('.app > *')].filter((el) => !el.classList.contains('stg-root') && !el.hasAttribute('data-toast-host'))
    behind.forEach((el) => el.setAttribute('inert', ''))
    return () => behind.forEach((el) => el.removeAttribute('inert'))
  }, [settingsOpen])

  // The page glows and chat scenery hold still while the window is in the background.
  useEffect(() => {
    const root = document.documentElement
    const sync = () => root.classList.toggle('glow-paused', !document.hasFocus())
    sync()
    window.addEventListener('focus', sync)
    window.addEventListener('blur', sync)
    return () => { window.removeEventListener('focus', sync); window.removeEventListener('blur', sync) }
  }, [])

  // And while the window is being resized, until it has been still for a moment.
  useEffect(() => {
    const root = document.documentElement
    let timer = 0
    const onResize = () => {
      if (!timer) root.classList.add('window-resizing')
      window.clearTimeout(timer)
      timer = window.setTimeout(() => { timer = 0; root.classList.remove('window-resizing') }, 200)
    }
    window.addEventListener('resize', onResize)
    return () => { window.removeEventListener('resize', onResize); window.clearTimeout(timer); root.classList.remove('window-resizing') }
  }, [])

  // Every page is on the rail or under its More (desktop, components/Shell.tsx), or in the drawer (phone).
  const chatAt = PRIMARY_TABS.findIndex((t) => t.id === 'chat') + 1
  const workAt = PRIMARY_TABS.findIndex((t) => t.id === 'productivity') + 1
  const allTabs = withFeedTab(withHomeTab([
    ...PRIMARY_TABS.slice(0, chatAt), TOTEMS_TAB_DEF, ...PRIMARY_TABS.slice(chatAt, workAt), INBOX_TAB_DEF, ...PRIMARY_TABS.slice(workAt),
    ...(moneyConfigured ? [MONEY_TAB_DEF] : []), BRAIN_TAB_DEF,
  ], homeStatus, HOME_TAB_DEF), feedEnabled, FEED_TAB_DEF)
  // The desktop rail is slimmer: Totems is the logo, Inbox is at the foot, Screen is a button on Fleet.
  const railTabs = [
    ...withFeedTab(withHomeTab([...PRIMARY_TABS], homeStatus, HOME_TAB_DEF), feedEnabled, FEED_TAB_DEF),
    ...(moneyConfigured ? [MONEY_TAB_DEF] : []),
    ...(appleEnabled(appleStatus) ? [MESSAGES_TAB_DEF] : []),
  ]
  // Under the pages in the rail's More: what is a click away on any page without being one.
  const moreTools: MenuItem[] = [
    { key: 'notifications', label: 'Notifications', icon: BellAlertIcon, detail: unreadNotifications ? `${unreadNotifications} new` : undefined, onSelect: () => setNotificationsOpen(true) },
    ...QUICK_PANEL_SHORTCUTS.map((p) => ({ key: p.panel, label: p.label, icon: QUICK_PANEL_ICONS[p.panel], onSelect: () => runCommand(p.command) })),
    ...(terminalAvailable ? [{ key: 'terminal', label: terminalOpen ? 'Hide terminal' : 'Terminal', icon: CommandLineIcon, detail: 'Ctrl+`', onSelect: toggleTerminal }] : []),
  ]
  const railActive = tab === 'screen' ? 'fleet' : tab
  const badges: Record<string, { count: number; title?: string }> = {
    ...(inboxOpen ? { inbox: { count: inboxOpen, title: describeInboxCount(inboxOpen, inboxByKind) } } : {}),
    ...(totemReports ? { totems: { count: totemReports, title: totemReports === 1 ? 'A totem has a report waiting' : `${totemReports} totems have reports waiting` } } : {}),
  }
  const tabLabel = [...allTabs, HOME_TAB_DEF, FEED_TAB_DEF, MONEY_TAB_DEF, MESSAGES_TAB_DEF, SCREEN_TAB_DEF].find((t) => t.id === pageTab)?.label || 'Totem'
  const openChat = () => selectTab('chat')
  // As the panel's New chat: in the project the list is scoped to, else at Home (chat/ChatsNav.tsx).
  const newChat = () => { newChatInScope(); requestNewChat(); selectTab('chat') }
  const showPanel = useCallback(() => { if (!narrow) setPanelOpen(true) }, [narrow, setPanelOpen])

  if (!unlocked) return <AuthGate onUnlock={unlock} />

  return (
    <div className={`app shell${terminalVisible ? ' term-open' : ''}${!narrow && panelOpen ? ' panel-open' : ''}${narrow && drawerOpen ? ' drawer-open' : ''}`}>
      {!narrow && (
        <Rail
          tabs={railTabs}
          more={[BRAIN_TAB_DEF]}
          tools={moreTools}
          unread={unreadNotifications}
          foot={[INBOX_TAB_DEF]}
          bottom={SETTINGS_TAB_DEF}
          active={railActive}
          onSelect={selectTab}
          panelOpen={panelOpen}
          onTogglePanel={() => setPanelOpen(!panelOpen)}
          badges={badges}
          usage={pageTab !== 'chat'}
          manageProxy={cliproxyConfigured}
        />
      )}
      {!narrow && panelOpen && (
        <SidePanel onOpenChat={openChat} chatShowing={pageTab === 'chat'} onNotifications={() => setNotificationsOpen(true)} unread={unreadNotifications} onCollapse={() => setPanelOpen(false)} />
      )}
      <main className="main" data-glow={GLOW_TABS.has(pageTab) ? pageTab : undefined}>
        {GLOW_TABS.has(pageTab) && <div className="page-glow" aria-hidden />}
        {/* The chat draws its own top bar; every other screen gets ChatGPT's. */}
        {narrow && pageTab !== 'chat' && !(pageTab === 'messages' && messagesDetail) && (
          <MobileBar
            title={tabLabel}
            onMenu={() => setDrawerOpen(true)}
            // On Messages the top bar's pencil means "new message", as in the Messages app.
            onNewChat={pageTab === 'messages' ? () => window.dispatchEvent(new Event('totem:new-message')) : newChat}
          />
        )}
        {/* Keep Chat mounted so its conversation survives tab switches. */}
        <ChatView visible={pageTab === 'chat'} onAuthError={onAuthError} onOpenMenu={() => setDrawerOpen(true)} panelOpen={panelOpen} onShowPanel={() => setPanelOpen(true)} onManageUsage={cliproxyConfigured ? () => selectTab('cliproxy') : undefined} />
        {pageTab === 'overview' && <PAGES.overview onNavigate={navigate} onAuthError={onAuthError} />}
        {/* `/inbox#P12` is a release notification's "tap to update" link. */}
        {pageTab === 'inbox' && <InboxView onAuthError={onAuthError} focusId={page.hash} />}
        {pageTab === 'productivity' && (
          <PAGES.productivity app={page.app || ''} onApp={selectApp} onAuthError={onAuthError} />
        )}
        {pageTab === 'search' && <PAGES.search onAuthError={onAuthError} onNavigate={navigate} />}
        {pageTab === 'brain' && <PAGES.brain onAuthError={onAuthError} openPath={page.hash ? safeDecode(page.hash) : undefined} />}
        {pageTab === 'dev' && <PAGES.dev onAuthError={onAuthError} />}
        {pageTab === 'fleet' && (
          <PAGES.fleet
            onAuthError={onAuthError}
            deviceId={page.hash ? safeDecode(page.hash) : null}
            onOpen={(id) => navigate({ tab: 'fleet', hash: id })}
            onOpenScreen={!narrow && screenEnabled(screenStatus) ? () => selectTab('screen') : undefined}
          />
        )}
        {pageTab === 'home' && <PAGES.home sub={page.sub} hash={page.hash ? safeDecode(page.hash) : null} onNavigate={navigate} onAuthError={onAuthError} />}
        {pageTab === 'feed' && <PAGES.feed onAuthError={onAuthError} onNavigate={navigate} />}
        {pageTab === 'money' && <PAGES.money onAuthError={onAuthError} onNavigate={navigate} />}
        {pageTab === 'analytics' && <PAGES.analytics sub={page.sub} hash={page.hash} proxy={cliproxyConfigured} onAuthError={onAuthError} onNavigate={navigate} onAddress={noteAddress} />}
        {pageTab === 'messages' && (
          <PAGES.messages status={appleStatus} onRefreshStatus={refreshAppleStatus} onAuthError={onAuthError} narrow={narrow} onDetailChange={setMessagesDetail} />
        )}
        {pageTab === 'screen' && <PAGES.screen status={screenStatus} onRefreshStatus={refreshScreenStatus} narrow={narrow} />}
        {pageTab === 'totems' && <PAGES.totems onAuthError={onAuthError} onOpenChat={openChat} />}
      </main>
      {!narrow && <TitleStripUsage onManage={cliproxyConfigured ? () => selectTab('cliproxy') : undefined} />}
      {settingsOpen && (
        <PAGES.settings
          onAuthError={onAuthError}
          subTab={route.sub || undefined}
          onSubTab={selectSettings}
          scrollTo={route.hash || undefined}
          onClose={closeSettings}
          narrow={narrow}
          startOnList={settingsEntry.current?.bare ?? !route.sub}
        />
      )}
      {narrow && pageTab !== 'chat' && pageTab !== 'messages' && pageTab !== 'analytics' && <NewChatFab onNewChat={newChat} onVoice={() => { requestVoice(); selectTab('chat') }} />}
      {narrow && (
        <MobileDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          // No Messages on a phone: the Messages app is right there. /messages
          // still opens, and agents still read Messages through apple__*.
          tabs={allTabs}
          bottom={SETTINGS_TAB_DEF}
          active={tab}
          onSelect={selectTab}
          onOpenChat={openChat}
          badges={badges}
          onNotifications={() => setNotificationsOpen(true)}
          unread={unreadNotifications}
        />
      )}
      {terminalVisible && <PAGES.terminal open onClose={toggleTerminal} />}
      <NotificationCenter
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        // A notification's deep link is a path, the same shape the router parses
        // out of the address bar — so reuse that rather than a second mapping
        // that can disagree with it.
        onNavigate={(url) => {
          const target = new URL(url, window.location.origin)
          window.history.pushState({}, '', target.pathname + target.search + target.hash)
          const next = readAddress(getSettings().landingTab)
          noteSettingsEntry(next, true)
          setRoute(next)
          setNotificationsOpen(false)
        }}
      />
      <UsageQuickPanels onNavigate={navigate} onAuthError={onAuthError} />
      {/* Chats answering out of sight, bottom-right; a click opens one in the panel and the chat. */}
      <RunningChats onOpenChat={openChat} onShowPanel={showPanel} narrow={narrow} />
      {/* A task's settings, floating at the page's top right (chats panel, task strip, Tasks page). */}
      <TaskCardHost />
      <ThreadSearchHost onOpenChat={openChat} />
      <ShortcutOverlay chord={chord} />
      <ToastHost />
      <DownloadActivity />
      <HabitCheckin onAuthError={onAuthError} />
    </div>
  )
}
