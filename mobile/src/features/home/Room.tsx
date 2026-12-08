// The room's lights, plugs and scenes (web/src/home/Room.tsx). A light that dims,
// warms or colours opens its sheet (LightSheet.tsx); anything else switches on a
// tap. Every switch gives a haptic, as the app's toggles do.
import React, { memo, useEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { router } from 'expo-router'
import { alpha, colors } from '../../theme'
import { Hi } from '../../lib/icons'
import { callHomeService } from '../../lib/home/api'
import { combine, isOn, optimisticEntity, type RoomView } from '../../lib/home/state'
import type { HomeEntity } from '../../lib/home/types'
import { pushError } from '../../lib/toast'
import { T } from '../../ui/Text'
import { Btn, Press, Toggle } from '../../ui/kit'
import { success } from '../../ui/haptics'
import { homeStore } from './store'
import { glowOf, hasMoreControls, lightWords } from './logic'
import { CardHead, HmCard, LightBulbIcon, PowerIcon, SparklesIcon, st as kit } from './parts'
import { ChevronRightIcon } from './parts'

const domainOf = (id: string) => id.split('.')[0]

export function openLight(id: string) {
  router.push({ pathname: '/home/light', params: { id } })
}

/** Switch an entity, showing it at once and putting it back if HA refuses. */
export function switchEntity(entity: HomeEntity, next: boolean) {
  return homeStore.change(
    (s) => optimisticEntity(s, entity.id, { state: next ? 'on' : 'off' }),
    () => callHomeService({ domain: domainOf(entity.id), service: next ? 'turn_on' : 'turn_off', target: { entity_id: entity.id } }),
    `Couldn't turn ${entity.name} ${next ? 'on' : 'off'}`,
  )
}

/** The bulb's tile, lit in the light's own colour while it is on. */
export function Bulb({ entity, size = 40 }: { entity: HomeEntity; size?: number }) {
  const glow = glowOf(entity)
  const light = domainOf(entity.id) === 'light'
  return (
    <View style={[r.bulb, { width: size, height: size, borderRadius: size * 0.3 }, glow ? { backgroundColor: alpha(glow, 0.18), shadowColor: glow, shadowOpacity: 0.6, shadowRadius: 10 } : null]}>
      <Hi icon={light ? LightBulbIcon : PowerIcon} size={size / 2} color={glow ?? colors.muted} />
    </View>
  )
}

// Memoised on its entity: a live event for one light redraws only that row.
const LightRow = memo(function LightRow({ entity, disabled, first }: { entity: HomeEntity; disabled: boolean; first: boolean }) {
  const on = isOn(entity)
  const off = disabled || !entity.available
  const more = hasMoreControls(entity)
  return (
    <View style={[kit.row, !first && kit.rule]}>
      <Press
        style={r.main}
        disabled={off && !more}
        haptic={!more}
        // A row with nothing more to show switches on a tap anywhere on it.
        onPress={() => (more ? openLight(entity.id) : void switchEntity(entity, !on))}
        accessibilityRole="button"
        accessibilityLabel={`${entity.name}, ${lightWords(entity)}`}
        accessibilityHint={more ? 'Opens brightness and colour' : `Turns it ${on ? 'off' : 'on'}`}
      >
        <Bulb entity={entity} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <T size={15} weight={600} numberOfLines={1}>{entity.name}</T>
          <T size={13} muted numberOfLines={1}>{lightWords(entity)}</T>
        </View>
        {more ? <Hi icon={ChevronRightIcon} size={16} color={colors.muted} /> : null}
      </Press>
      <Toggle value={on} onChange={(v) => void switchEntity(entity, v)} disabled={off} label={entity.name} />
    </View>
  )
})

export function Lights({ view, disabled, roomName }: { view: RoomView; disabled: boolean; roomName: string }) {
  const onLights = view.lights.filter((e) => isOn(e) && e.available)
  const allOff = () => {
    const ids = onLights.map((e) => e.id)
    void homeStore.change(
      (s) => combine(s, ...ids.map((id) => (st: typeof s) => optimisticEntity(st, id, { state: 'off' }))),
      // One call per domain: a call may only target its own domain's entities.
      () => Promise.all([...new Set(ids.map(domainOf))].map((domain) =>
        callHomeService({ domain, service: 'turn_off', target: { entity_id: ids.filter((id) => domainOf(id) === domain) } }))),
      `Couldn't turn everything off in ${roomName}`,
    )
  }
  return (
    <HmCard label="Lights" style={{ gap: 4 }}>
      <CardHead
        title="Lights"
        count={onLights.length ? `${onLights.length} on` : 'All off'}
        right={onLights.length > 0 ? <Btn title="All off" compact onPress={allOff} disabled={disabled} style={r.btn44} /> : null}
      />
      <View>
        {view.lights.map((e, i) => <LightRow key={e.id} entity={e} disabled={disabled} first={i === 0} />)}
      </View>
    </HmCard>
  )
}

export function Scenes({ view, disabled }: { view: RoomView; disabled: boolean }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
  const run = async (id: string, name: string) => {
    setBusy(id)
    try {
      await callHomeService({ domain: 'scene', service: 'turn_on', target: { entity_id: id } })
      success()
      setDone(id)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setDone((d) => (d === id ? null : d)), 1600)
    } catch (e) {
      pushError(`Couldn't set ${name}: ${e instanceof Error ? e.message : e}`)
    } finally {
      setBusy(null)
    }
  }
  if (!view.scenes.length) return null
  return (
    <HmCard label="Scenes">
      <CardHead title="Scenes" />
      <View style={r.scenes}>
        {view.scenes.map((s) => (
          <Press
            key={s.id}
            style={[r.scene, done === s.id && r.sceneDone]}
            disabled={disabled || busy === s.id}
            onPress={() => void run(s.id, s.name)}
            accessibilityRole="button"
            accessibilityLabel={done === s.id ? `${s.name}, set` : s.name}
          >
            <Hi icon={SparklesIcon} size={18} color={done === s.id ? colors.green : colors.muted} />
            <T size={14} weight={500} numberOfLines={2} style={{ flexShrink: 1 }}>{s.name}</T>
            {done === s.id ? <T size={12} color={colors.green} style={{ marginLeft: 'auto' }}>Set</T> : null}
          </Press>
        ))}
      </View>
    </HmCard>
  )
}

const r = StyleSheet.create({
  main: { flex: 1, minWidth: 0, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
  bulb: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg3, shadowOffset: { width: 0, height: 0 } },
  btn44: { minHeight: 44, paddingHorizontal: 14 },
  scenes: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  scene: {
    flexGrow: 1, flexBasis: '45%', minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, backgroundColor: colors.bg3, borderWidth: 1, borderColor: colors.line,
  },
  sceneDone: { borderColor: alpha(colors.green, 0.5) },
})
