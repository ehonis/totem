// Home: the room at a glance, the web's Home tab (web/src/home/HomeView.tsx) in its
// phone order: the room's head, next alarm, now playing, lights, scenes, devices,
// automations. Opened from the Overview's app row, shown there only while Home
// Assistant is set up; this page explains how to set it up when it is not.
// docs/home-design.md §7, docs/home.md → The Home tab.
import React, { useEffect, useMemo, useState } from 'react'
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import { router } from 'expo-router'
import { WrenchScrewdriverIcon } from 'react-native-heroicons/outline'
import { Screen, FAB_CLEARANCE } from '../../shell/Screen'
import { colors } from '../../theme'
import { Hi } from '../../lib/icons'
import { defaultRoom, roomsOf, roomView } from '../../lib/home/state'
import type { HomeSnapshot } from '../../lib/home/types'
import { T } from '../../ui/Text'
import { Btn, Chip, IconBtn, Spinner } from '../../ui/kit'
import { homeStore, useHomeFocused } from './store'
import { connectionWord, roomSummary } from './logic'
import { AutomationList } from './AutomationList'
import { Health, NextAlarm, NowPlaying } from './Panels'
import { Lights, Scenes } from './Room'
import { ArrowPathIcon, ConnPill, HmCard, HomeIcon, Notice, SignalSlashIcon } from './parts'

// The web's key, so a room picked on either is the same idea (each device keeps its own).
const ROOM_KEY = 'totem.home.room'
const readRoom = (): string | null | undefined => {
  try {
    const v = localStorage.getItem(ROOM_KEY)
    return v === null ? undefined : v === '' ? null : v
  } catch { return undefined }
}
const keepRoom = (id: string | null) => { try { localStorage.setItem(ROOM_KEY, id ?? '') } catch { /* storage unavailable */ } }

export default function HomeScreen() {
  const home = useHomeFocused()
  const { status, statusError, connected, streamDown } = home
  const snapshot = home.home.snapshot
  const [pulling, setPulling] = useState(false)
  const refresh = async () => {
    setPulling(true)
    await homeStore.retry()
    setPulling(false)
  }

  let body: React.ReactNode
  if (!status) {
    body = statusError
      ? <Notice title="Couldn't reach Totem" body="It didn't answer about Home. Pull down or try again." detail={statusError} action={<Btn title="Try again" onPress={() => void homeStore.retry()} style={{ minHeight: 44 }} />} />
      : <Spinner label="Loading…" />
  } else if (!status.configured) {
    body = (
      <Notice
        icon={HomeIcon}
        title="Home Assistant isn't set up"
        body="Set it up on the dashboard, in Totem on the web: Settings → Connections › Home Assistant. Then pull down here, and the room's lights, speaker and automations appear."
      />
    )
  } else {
    body = (
      <>
        {!connected && (
          <Notice
            tone="warn" icon={SignalSlashIcon}
            title="Home Assistant isn't answering"
            body={snapshot ? 'This is the last state it sent. The controls come back when it does; Totem keeps trying.' : 'Totem keeps trying.'}
            detail={status.error || home.home.health?.ha.detail}
            action={<Btn title="Retry" icon={ArrowPathIcon} compact onPress={() => void homeStore.retry()} style={{ minHeight: 44, paddingHorizontal: 14 }} />}
          />
        )}
        {connected && streamDown && (
          <T size={13} muted accessibilityRole="text" accessibilityLiveRegion="polite" style={{ paddingHorizontal: 4 }}>Live updates paused; reconnecting…</T>
        )}
        {snapshot
          ? <Room snapshot={snapshot} disabled={!connected} reconnecting={streamDown} version={status.haVersion} />
          : connected ? <Spinner label="Reading the house…" /> : <Health health={home.home.health} version={null} />}
      </>
    )
  }

  return (
    <Screen title="Home">
      <ScrollView
        contentContainerStyle={st.page}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => void refresh()} tintColor={colors.muted} />}
      >
        {body}
      </ScrollView>
    </Screen>
  )
}

function Room({ snapshot, disabled, reconnecting, version }: { snapshot: HomeSnapshot; disabled: boolean; reconnecting: boolean; version: string | null }) {
  const rooms = useMemo(() => roomsOf(snapshot), [snapshot])
  const [room, setRoom] = useState<string | null>(() => defaultRoom(snapshot, readRoom()))
  // A room that went away (renamed or deleted in HA) falls back to the default.
  useEffect(() => {
    if (!rooms.some((r) => r.id === room)) setRoom(defaultRoom(snapshot, undefined))
  }, [rooms, room, snapshot])
  const pick = (id: string | null) => { setRoom(id); keepRoom(id) }
  const view = useMemo(() => roomView(snapshot, room), [snapshot, room])
  const name = rooms.find((r) => r.id === room)?.name ?? 'Home'
  const empty = !view.lights.length && !view.scenes.length

  return (
    <>
      <HmCard>
        <View style={st.headLine}>
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <T size={24} weight={700} accessibilityRole="header" numberOfLines={1}>{name}</T>
            <T size={13} muted>{roomSummary(view)}</T>
          </View>
          <ConnPill word={connectionWord(!disabled, reconnecting)} />
          <IconBtn icon={WrenchScrewdriverIcon} size={18} box={44} label="Admin: pairing, integrations, areas, voice, backups" onPress={() => router.push('/home/admin')} style={{ marginTop: -10, marginRight: -10 }} />
        </View>
        {rooms.length > 1 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={st.rooms} contentContainerStyle={st.roomsInner} accessibilityLabel="Rooms">
            {rooms.map((r) => (
              <Chip key={r.id ?? ''} label={r.name} active={r.id === room} onPress={() => pick(r.id)} style={st.roomChip} />
            ))}
          </ScrollView>
        )}
      </HmCard>
      <NextAlarm alarm={snapshot.nextAlarm} />
      <NowPlaying speakers={view.speakers} offline={view.offline} disabled={disabled} />
      {empty ? (
        <HmCard style={st.empty}>
          <Hi icon={HomeIcon} size={28} color={colors.muted} />
          <T size={14} muted align="center" lineHeight={20}>
            <T size={14} weight={600}>Nothing in {name} yet.</T>{'\n'}Lights, plugs and scenes appear here once they're in this area in Home Assistant.
          </T>
        </HmCard>
      ) : (
        <>
          {view.lights.length > 0 && <Lights view={view} disabled={disabled} roomName={name} />}
          <Scenes view={view} disabled={disabled} />
        </>
      )}
      <Health health={snapshot.health} version={version} />
      <AutomationList automations={snapshot.automations} disabled={disabled} />
    </>
  )
}

const st = StyleSheet.create({
  page: { padding: 16, paddingBottom: FAB_CLEARANCE, gap: 12 },
  headLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  rooms: { marginHorizontal: -16, flexGrow: 0 },
  roomsInner: { paddingHorizontal: 16, gap: 8 },
  roomChip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 16 },
  empty: { alignItems: 'center', paddingVertical: 28 },
})
