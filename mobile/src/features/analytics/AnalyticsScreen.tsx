// Analytics: the dashboard's reports (web/src/analytics/), with one set of dates for all of them.
// The page and its dates are in the route, so a link opens them (shell/routes.ts).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppState, RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native'
import { router, useIsFocused, useLocalSearchParams } from 'expo-router'
import { rangeOf, type View as Dates } from '../../lib/analytics/range'
import { navigateTo } from '../../shell/nav'
import { FAB_CLEARANCE, Screen } from '../../shell/Screen'
import { colors } from '../../theme'
import { ArrowPathIcon } from '../../lib/icons'
import { Btn, Spinner } from '../../ui/kit'
import { useCliproxyConfigured } from '../cliproxy/useCliproxyConfigured'
import { groupsOf, offered, pageFor, type PageId } from './catalog'
import { Choice, DateBar, Groups } from './controls'
import { paramsView, swiped, viewParams } from './dates'
import { AnalyticsContext, read, useSections, useToday, type AnalyticsPage } from './page'
import { T3Usage } from './pages/T3Usage'
import { Agents, AiUsage, ProxyHistory, Tools } from './pages/Ai'
import { Habits, Machines, Sleep, Spending } from './pages/Life'
import { Overview } from './pages/Overview'
import { Activity, Development, Work } from './pages/Work'
import { Note, st as parts } from './parts'
import { createReports } from './reports'
import { SwipeDates } from './SwipeDates'

const BODY: Record<PageId, () => React.ReactNode> = {
  overview: Overview, work: Work, activity: Activity, dev: Development, agents: Agents, ai: AiUsage, 't3-code': T3Usage, tools: Tools,
  cliproxy: ProxyHistory, sleep: Sleep, habits: Habits, spending: Spending, machines: Machines,
}

export default function AnalyticsScreen() {
  const params = useLocalSearchParams<Record<string, string>>()
  const focused = useIsFocused()
  const { today, learn } = useToday(focused)
  const [version, setVersion] = useState(0)
  const { sections, asking, ask } = useSections(focused, version)
  const proxy = useCliproxyConfigured(focused)
  const [reports] = useState(() => createReports({ get: read, learn, doubt: ask }))
  const [kept] = useState(() => new Map<string, unknown>())
  const view = paramsView(params)
  const range = rangeOf(view, today)
  const setView = useCallback((next: Dates) => router.setParams(viewParams(next) as Record<string, string>), [])
  const open = useCallback((section: PageId) => router.setParams({ section }), [])

  // Coming back asks again for what has gone out of date, over the figures already here.
  const seen = useRef(focused)
  useEffect(() => { if (focused && !seen.current) setVersion((n) => n + 1); seen.current = focused }, [focused])
  // So does coming back to the app: what is over a minute old for a day still running is out of date.
  useEffect(() => {
    if (!focused) return
    const back = AppState.addEventListener('change', (state) => { if (state === 'active') setVersion((n) => n + 1) })
    return () => back.remove()
  }, [focused])
  const [pulled, setPulled] = useState(false)
  const refresh = () => { reports.clear(); setVersion((n) => n + 1); setPulled(true) }
  // The figures say themselves that they are being asked for again; the wheel only answers the pull.
  useEffect(() => { if (!pulled) return; const timer = setTimeout(() => setPulled(false), 700); return () => clearTimeout(timer) }, [pulled])

  const pages = useMemo(() => sections ? offered(sections, proxy, params.section) : [], [sections, proxy, params.section])
  const { page, without } = pageFor(params.section, pages)
  const value: AnalyticsPage = { today, view, range, setView, reports, version, kept, proxy, has: (s) => !!sections?.has(s), open, onNavigate: navigateTo }
  // With text this large the dates would take half the screen, so they scroll away with the page.
  const pinned = useWindowDimensions().fontScale <= 1.6

  if (!page) return <Screen title="Analytics">
    {!sections ? <Spinner label="Loading analytics…" />
      : <View style={{ paddingHorizontal: 18 }}><Note title="This Totem has no reports yet" text="It is older than these reports. They appear here once it is updated.">
        <Btn compact title="Try again" icon={ArrowPathIcon} loading={asking} onPress={ask} style={parts.button} />
      </Note></View>}
  </Screen>
  const beside = pages.filter((p) => p.group === page.group)
  const Body = BODY[page.id]
  return <Screen title="Analytics">
    <AnalyticsContext.Provider value={value}>
      <View style={st.header}>
        <Groups groups={groupsOf(pages).map((p) => ({ value: p.id, label: p.group }))} value={beside[0].id} onChange={(id) => { if (id !== beside[0].id) open(id as PageId) }} />
        {pinned && <DateBar />}
      </View>
      <SwipeDates onSwipe={(offset) => { const next = swiped(view, offset, today); if (next) setView(next) }}>
        <ScrollView key={page.id} style={{ flex: 1 }} contentContainerStyle={st.body} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets keyboardDismissMode="on-drag"
          refreshControl={<RefreshControl tintColor={colors.muted} refreshing={pulled} onRefresh={refresh} />}>
          {!pinned && <DateBar />}
          {beside.length > 1 && <Choice name={page.group} value={page.id} onChange={open} options={beside.map((p) => [p.id, p.label])} />}
          {!!without && <Note text={`This Totem is too old to have ${without}. It opens here once Totem is updated.`} />}
          <Body />
        </ScrollView>
      </SwipeDates>
    </AnalyticsContext.Provider>
  </Screen>
}

const st = StyleSheet.create({
  header: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  body: { paddingHorizontal: 18, paddingTop: 14, gap: 26, paddingBottom: FAB_CLEARANCE },
})
