// One light's controls as a sheet: on/off, brightness, warmth and a few colours
// (the web's expanded light row, web/src/home/Room.tsx). It reads the live store,
// so it follows the light while it is open, and every change shows at once and
// goes back to what HA last confirmed if HA refuses it.
import React from 'react'
import { StyleSheet, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { colors } from '../../theme'
import { callHomeService } from '../../lib/home/api'
import { brightnessPct, isOn, kelvinRange, optimisticEntity, supportsBrightness, supportsColor, supportsColorTemp } from '../../lib/home/state'
import type { HomeEntity } from '../../lib/home/types'
import { T } from '../../ui/Text'
import { Press, Toggle } from '../../ui/kit'
import { tap } from '../../ui/haptics'
import { SheetFrame } from '../productivity/SheetFrame'
import { useHomeLive } from './store'
import { homeStore } from './store'
import { hslHex, lightWords, showing, SWATCHES, warmth } from './logic'
import Level from './Level'
import { Bulb, switchEntity } from './Room'
import { CheckIcon } from './parts'
import { Hi } from '../../lib/icons'

const set = (entity: HomeEntity, patch: Parameters<typeof optimisticEntity>[2], data: Record<string, unknown>, failed: string) =>
  homeStore.change(
    (s) => optimisticEntity(s, entity.id, patch),
    () => callHomeService({ domain: entity.id.split('.')[0], service: 'turn_on', target: { entity_id: entity.id }, data }),
    failed,
  )

export default function LightSheet() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const home = useHomeLive()
  const snap = home.home.snapshot
  const entity = snap?.entities.find((e) => e.id === id)
  const area = entity?.areaId ? snap?.areas.find((a) => a.id === entity.areaId)?.name : null
  const close = () => router.back()

  if (!entity) {
    return (
      <SheetFrame kicker="Light" title="Not found" onClose={close}>
        <T muted>{snap ? 'This light is no longer in Home Assistant.' : 'Reading the house…'}</T>
      </SheetFrame>
    )
  }
  const off = !home.connected || !entity.available
  const on = isOn(entity)
  const [kLo, kHi] = kelvinRange(entity)
  const kelvin = typeof entity.attrs.color_temp_kelvin === 'number' ? entity.attrs.color_temp_kelvin : Math.round((kLo + kHi) / 2)

  return (
    <SheetFrame kicker={area ?? 'Light'} title={entity.name} onClose={close}>
      <View style={st.top}>
        <Bulb entity={entity} size={56} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <T size={17} weight={600}>{lightWords(entity)}</T>
          {!home.connected ? <T size={13} muted>Home Assistant isn't answering</T> : null}
        </View>
        <Toggle value={on} onChange={(v) => void switchEntity(entity, v)} disabled={off} label={entity.name} />
      </View>
      {supportsBrightness(entity) && (
        <Level
          label="Brightness" min={1} max={100} value={brightnessPct(entity) ?? 0} disabled={off}
          format={(v) => (v ? `${v}%` : 'Off')}
          onCommit={(v) => void set(entity, { state: 'on', attrs: { brightness: Math.round(v * 2.55) } }, { brightness_pct: v }, `Couldn't dim ${entity.name}`)}
        />
      )}
      {supportsColorTemp(entity) && (
        <Level
          label="Warmth" min={kLo} max={kHi} step={50} value={kelvin} disabled={off} tone="#ffb547"
          format={warmth} valueText={(v) => `${warmth(v)}, ${v} kelvin`}
          onCommit={(v) => void set(entity, { state: 'on', attrs: { color_temp_kelvin: v, color_mode: 'color_temp' } }, { color_temp_kelvin: v }, `Couldn't change ${entity.name}'s warmth`)}
        />
      )}
      {supportsColor(entity) && (
        <View style={{ gap: 8, opacity: off ? 0.45 : 1 }}>
          <T size={13} muted>Colour</T>
          <View style={st.swatches} accessibilityRole="radiogroup" accessibilityLabel="Colour">
            {SWATCHES.map((c) => {
              const lit = showing(entity, c.hs)
              return (
                <Press
                  key={c.name}
                  disabled={off}
                  onPress={() => { tap(); void set(entity, { state: 'on', attrs: { hs_color: c.hs, color_mode: 'hs' } }, { hs_color: c.hs }, `Couldn't colour ${entity.name}`) }}
                  style={[st.swatch, { backgroundColor: hslHex(c.hs[0], c.hs[1], 60) }, lit && st.swatchOn]}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: lit }}
                  accessibilityLabel={c.name}
                >
                  {lit ? <Hi icon={CheckIcon} size={18} color="#111" strokeWidth={2.5} /> : null}
                </Press>
              )
            })}
          </View>
        </View>
      )}
    </SheetFrame>
  )
}

const st = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  swatch: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: 'transparent' },
  swatchOn: { borderColor: colors.white },
})
