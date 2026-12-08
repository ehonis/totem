// Home's admin as a sheet, the web's /home/admin (web/src/home/admin/AdminView.tsx)
// in its phone order: updates and backups, Zigbee pairing, integrations, areas
// with their devices and entities, and the voice pipelines. Every change is an
// approval route; the phone sends its approval code with each (lib/approvalRoutes.ts).
// docs/home.md § Admin.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { router } from 'expo-router'
import { colors, alpha } from '../../../theme'
import { Hi } from '../../../lib/icons'
import {
  backupNow, createArea, deleteArea, getAdminRegistry, getIntegrations, getSystem, getVoice, getVoices, getZigbee,
  permitZigbee, renameArea, updateDevice, updateEntity, updatePipeline,
} from '../../../lib/home/admin/api'
import { areaUse, backingUp, backupOutcome, secondsLeft, sizeWords } from '../../../lib/home/admin/flowModel'
import type { AdminDevice, AdminEntity, AdminPipeline, AdminRegistry, DiscoveredFlow, PipelineChange, TtsVoice, VoiceSettings } from '../../../lib/home/admin/types'
import { ApiError } from '../../../lib/api'
import { agoWords } from '../../../lib/home/state'
import { pushError, pushSuccess, pushToast } from '../../../lib/toast'
import { T } from '../../../ui/Text'
import { Btn, Chip, IconBtn, Press, Spinner, Toggle } from '../../../ui/kit'
import { confirm } from '../../../ui/menu'
import { SheetFrame, FieldInput } from '../../productivity/SheetFrame'
import { openPick } from '../PickSheet'
import { useHomeLive } from '../store'
import { CardHead, ChevronRightIcon, HmCard, PlusIcon, TrashIcon, st as hm } from '../parts'
import { PencilSquareIcon } from 'react-native-heroicons/outline'
import { openAddIntegration } from './IntegrationSheet'

/** Devices shown before "Show all", as on the web. */
const FIRST_DEVICES = 8
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])
  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const v = await load()
      if (alive.current) { setData(v); setError(null) }
    } catch (e) {
      if (alive.current) setError(message(e))
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [load])
  useEffect(() => { void reload() }, [reload])
  return { data, error, loading, reload, setData }
}

function Failed({ what, error, retry }: { what: string; error: string; retry: () => void }) {
  return (
    <View style={{ gap: 8 }} accessibilityRole="alert">
      <T size={13} color={colors.red}>Couldn't read {what}: {error}</T>
      <Btn title="Try again" compact onPress={retry} style={{ alignSelf: 'flex-start', minHeight: 44 }} />
    </View>
  )
}

export default function AdminScreen() {
  const home = useHomeLive()
  const disabled = !home.connected
  const integrations = useLoad(getIntegrations)
  const registry = useLoad(getAdminRegistry)
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg2 }}>
      <SheetFrame kicker="Home" title="Admin" onClose={() => router.back()}>
        <T size={13} muted lineHeight={18}>Home Assistant's own settings. Only you change these, from here or the dashboard.</T>
        <SystemCard />
        <PairingCard registry={registry.data} onRegistry={registry.setData} disabled={disabled} />
        <HmCard label="Integrations">
          <CardHead
            title="Integrations" count={integrations.data?.configured.length || null}
            right={<Btn title="Add" icon={PlusIcon} compact disabled={disabled} onPress={() => openAddIntegration(() => { void integrations.reload(); void registry.reload() })} style={{ minHeight: 44, paddingHorizontal: 14 }} />}
          />
          {!integrations.data && integrations.loading ? <Spinner label="Reading integrations…" /> : null}
          {!integrations.data && integrations.error ? <Failed what="integrations" error={integrations.error} retry={() => void integrations.reload()} /> : null}
          {(integrations.data?.discovered ?? []).map((d: DiscoveredFlow) => (
            <View key={d.flowId} style={[hm.row, { minHeight: 52 }]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T size={15} weight={600} color={colors.accent} numberOfLines={1}>{d.title ? `${d.name}: ${d.title}` : d.name}</T>
                <T size={12.5} muted>Found by Home Assistant</T>
              </View>
              <Btn title="Set up" kind="primary" compact disabled={disabled} onPress={() => openAddIntegration(() => { void integrations.reload(); void registry.reload() }, d.flowId)} style={{ minHeight: 44, paddingHorizontal: 14 }} />
            </View>
          ))}
          {integrations.data && !integrations.data.configured.length ? <T size={14} muted>Nothing added yet.</T> : null}
          {integrations.data?.configured.map((i, n) => (
            <View key={i.id} style={[hm.row, { minHeight: 52 }, n > 0 && hm.rule]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T size={15} weight={600} numberOfLines={1} muted={i.disabled}>{i.title || i.name}</T>
                <T size={12.5} muted numberOfLines={1}>{i.title && i.title !== i.name ? i.name : i.domain}</T>
              </View>
              {i.needsReauth ? <Badge text="Needs signing in again" warn /> : i.disabled ? <Badge text="Off" /> : i.state && i.state !== 'loaded' ? <Badge text={i.state.replace(/_/g, ' ')} warn /> : null}
            </View>
          ))}
        </HmCard>
        <AreasCard state={registry} disabled={disabled} />
        <VoiceCard disabled={disabled} />
      </SheetFrame>
    </View>
  )
}

function Badge({ text, warn }: { text: string; warn?: boolean }) {
  return (
    <View style={[st.badge, warn && { borderColor: alpha(colors.amber, 0.4) }]}>
      <T size={12} weight={600} color={warn ? colors.amber : colors.muted}>{text}</T>
    </View>
  )
}

// ---- updates and backups ------------------------------------------------------------

function SystemCard() {
  const system = useLoad(getSystem)
  const [backing, setBacking] = useState(false)
  const s = system.data
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  const backup = async () => {
    setBacking(true)
    const before = s?.backup ?? null
    try {
      await backupNow()
      pushToast('Backing up Home Assistant…', 'info')
      // Until HA is idle again (never the count, which retention keeps level); not once the sheet is closed.
      let outcome: 'done' | 'failed' | 'running' = 'running'
      let sawBusy = false
      for (let i = 0; i < 200 && outcome === 'running' && mounted.current; i += 1) {
        await new Promise((r) => setTimeout(r, 3000))
        if (!mounted.current) return
        const next = await getSystem().catch(() => null)
        if (!next) continue
        system.setData(next)
        sawBusy = sawBusy || backingUp(next)
        outcome = backupOutcome(before, next, sawBusy)
      }
      if (!mounted.current) return
      if (outcome === 'done') pushSuccess('Home Assistant is backed up')
      else if (outcome === 'failed') pushError("The backup didn't finish: see Home Assistant's backups page")
      else pushToast('Still backing up; check again in a while', 'info')
    } catch (e) { pushError(`Couldn't back up: ${message(e)}`) } finally { if (mounted.current) setBacking(false) }
  }
  return (
    <HmCard label="Updates and backups">
      <CardHead title="Updates and backups" />
      {!s && system.loading ? <Spinner label="Checking versions…" /> : null}
      {!s && system.error ? <Failed what="versions" error={system.error} retry={() => void system.reload()} /> : null}
      {s ? (
        <>
          {[...s.components.map((c) => ({ key: `${c.kind}-${c.name}`, name: c.name, version: c.version, update: c.updateAvailable ? c.latest ?? '' : null })),
            ...s.updates.map((u) => ({ key: u.entityId, name: u.title, version: u.installed, update: u.latest ?? '' }))].map((row, n) => (
            <View key={row.key} style={[hm.row, { minHeight: 52 }, n > 0 && hm.rule]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <T size={15} weight={600} numberOfLines={1}>{row.name}</T>
                <T size={12.5} muted>{row.version ? `Version ${row.version}` : 'Version unknown'}</T>
              </View>
              {row.update !== null ? <Badge text={`Update${row.update ? ` to ${row.update}` : ''}`} warn /> : <Badge text="Up to date" />}
            </View>
          ))}
          <View style={[hm.row, hm.rule, { paddingTop: 12 }]}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size={15} weight={600}>Last backup</T>
              <T size={12.5} muted>
                {s.backup.error ? `Couldn't read backups: ${s.backup.error}`
                  : backingUp(s) ? 'Home Assistant is making a backup now'
                  : s.backup.last ? [agoWords(s.backup.last.at).replace(/^Ran /, ''), sizeWords(s.backup.last.size)].filter(Boolean).join(' · ')
                  : 'No backup yet'}
              </T>
            </View>
            <Btn title={backing || backingUp(s) ? 'Backing up…' : 'Back up now'} compact loading={backing} disabled={backingUp(s)} onPress={() => void backup()} style={{ minHeight: 44, paddingHorizontal: 14 }} />
          </View>
        </>
      ) : null}
    </HmCard>
  )
}

// ---- Zigbee pairing ------------------------------------------------------------------

function PairingCard({ registry, onRegistry, disabled }: { registry: AdminRegistry | null; onRegistry: (r: AdminRegistry) => void; disabled: boolean }) {
  const zigbee = useLoad(getZigbee)
  const z = zigbee.data
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now())
  const open = Boolean(z?.until)
  // Counted from the seconds the bridge says are left, not its clock against the phone's.
  const [deadline, setDeadline] = useState<number | null>(null)
  useEffect(() => {
    setDeadline(z?.until ? Date.now() + (z.secondsLeft ?? secondsLeft(z.until, Date.now())) * 1000 : null)
  }, [z])
  const left = deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : 0
  // The countdown redraws every second, so the poll depends only on the stable setter.
  const { setData: setZigbee, reload: reloadZigbee } = zigbee
  useEffect(() => {
    if (!open) return
    const tick = setInterval(() => setNow(Date.now()), 1000)
    const poll = setInterval(() => { getZigbee().then(setZigbee, () => {}) }, 2000)
    return () => { clearInterval(tick); clearInterval(poll) }
  }, [open, setZigbee])
  useEffect(() => { if (open && left === 0) void reloadZigbee() }, [open, left, reloadZigbee])
  const permit = async (seconds: number) => {
    setBusy(true)
    try {
      const r = await permitZigbee(seconds)
      setNow(Date.now())
      zigbee.setData({ ...(z ?? { available: true, joined: [] }), until: r.until, secondsLeft: r.secondsLeft, joined: seconds ? [] : z?.joined ?? [] })
    } catch (e) { pushError(`Couldn't ${seconds ? 'open pairing' : 'stop pairing'}: ${message(e)}`) } finally { setBusy(false) }
  }
  return (
    <HmCard label="Zigbee pairing">
      <CardHead title="Pair Zigbee devices" />
      {!z && zigbee.loading ? <Spinner label="Checking Zigbee…" /> : null}
      {!z && zigbee.error ? <Failed what="Zigbee" error={zigbee.error} retry={() => void zigbee.reload()} /> : null}
      {z && !z.available ? (
        <T size={14} muted lineHeight={20}>{z.zha === 'not_loaded'
          ? `Zigbee (ZHA) is in Home Assistant but isn't running (${z.zhaDetail || 'not loaded'}). Check the dongle is plugged in, then reload ZHA in Home Assistant.`
          : 'Zigbee (ZHA) isn\'t set up in Home Assistant. Add “Zigbee Home Automation” under Integrations with the dongle plugged in.'}</T>
      ) : null}
      {z?.available ? (open ? (
        <View style={st.permitOn} accessibilityRole="text" accessibilityLiveRegion="polite" accessibilityLabel={`Looking for new devices, ${left} seconds left`}>
          <T size={26} weight={700} color={colors.accent} style={{ fontVariant: ['tabular-nums'], minWidth: 64 }}>{`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}</T>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T size={15} weight={600}>Looking for new devices</T>
            <T size={12.5} muted>Reset the device or put it in pairing mode now.</T>
          </View>
          <Btn title="Stop" compact onPress={() => void permit(0)} disabled={busy || disabled} style={{ minHeight: 44, paddingHorizontal: 14 }} />
        </View>
      ) : (
        <View style={{ gap: 10 }}>
          <T size={13} muted>Home Assistant listens for new Zigbee devices for a while.</T>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Btn title="1 minute" kind="primary" onPress={() => void permit(60)} disabled={busy || disabled} style={{ flex: 1, minHeight: 44 }} />
            <Btn title="4 minutes" onPress={() => void permit(240)} disabled={busy || disabled} style={{ flex: 1, minHeight: 44 }} />
          </View>
        </View>
      )) : null}
      {z && z.joined.length ? (
        <View style={{ gap: 4 }}>
          <T size={12} weight={600} muted style={{ letterSpacing: 0.5 }}>JUST JOINED</T>
          {z.joined.map((d) => <JoinedDevice key={d.id} device={d} areas={registry?.areas ?? []} disabled={disabled} onSaved={(r) => { onRegistry(r); void zigbee.reload() }} />)}
        </View>
      ) : null}
    </HmCard>
  )
}

function areaPick(title: string, areas: AdminRegistry['areas'], noneLabel: string, onPick: (id: string | null) => void) {
  openPick({
    title,
    noun: 'areas',
    items: [{ id: '', name: noneLabel }, ...areas.map((a) => ({ id: a.id, name: a.name }))],
    empty: 'No areas yet. Add one under Areas and devices.',
    onPick: (id) => onPick(id || null),
  })
}

function JoinedDevice({ device, areas, disabled, onSaved }: { device: AdminDevice; areas: AdminRegistry['areas']; disabled: boolean; onSaved: (r: AdminRegistry) => void }) {
  const [name, setName] = useState(device.ownName ?? '')
  const [area, setArea] = useState<string | null>(device.areaId)
  const [busy, setBusy] = useState(false)
  const dirty = name.trim() !== (device.ownName ?? '') || area !== device.areaId
  const save = async () => {
    setBusy(true)
    try { onSaved(await updateDevice(device.id, { name: name.trim(), areaId: area })); pushSuccess(`Saved ${name.trim() || device.name}`) } catch (e) { pushError(`Couldn't save: ${message(e)}`) } finally { setBusy(false) }
  }
  return (
    <View style={[st.joined]}>
      <T size={12.5} muted>{[device.manufacturer, device.model].filter(Boolean).join(' ') || device.name}</T>
      <FieldInput value={name} onChangeText={setName} placeholder={device.name} editable={!disabled} accessibilityLabel={`Name for ${device.name}`} />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Press haptic disabled={disabled} onPress={() => areaPick(`Area for ${device.name}`, areas, 'No area', setArea)} style={[st.picker, { flex: 1 }]} accessibilityRole="button" accessibilityLabel={`Area: ${areas.find((a) => a.id === area)?.name ?? 'none'}`}>
          <T size={15} style={{ flex: 1 }} numberOfLines={1}>{areas.find((a) => a.id === area)?.name ?? 'No area'}</T>
          <Hi icon={ChevronRightIcon} size={16} color={colors.muted} />
        </Press>
        <Btn title="Save" kind="primary" onPress={() => void save()} disabled={!dirty || busy || disabled} loading={busy} style={{ minHeight: 44, paddingHorizontal: 18 }} />
      </View>
    </View>
  )
}

// ---- areas and devices --------------------------------------------------------------

function AreasCard({ state, disabled }: { state: ReturnType<typeof useLoad<AdminRegistry>>; disabled: boolean }) {
  const reg = state.data
  const [newArea, setNewArea] = useState('')
  const [busy, setBusy] = useState(false)
  const [filter, setFilter] = useState<string | null | undefined>(undefined)
  const [allDevices, setAllDevices] = useState(false)
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn(); await state.reload() } catch (e) { pushError(`Couldn't ${what}: ${message(e)}`) } finally { setBusy(false) }
  }
  const devices = (reg?.devices ?? []).filter((d) => filter === undefined || d.areaId === filter).sort((a, b) => a.name.localeCompare(b.name))
  return (
    <HmCard label="Areas and devices">
      <CardHead title="Areas and devices" count={reg ? `${reg.areas.length} · ${reg.devices.length}` : null} />
      {!reg && state.loading ? <Spinner label="Reading areas…" /> : null}
      {!reg && state.error ? <Failed what="areas" error={state.error} retry={() => void state.reload()} /> : null}
      {reg ? (
        <>
          {reg.areas.map((a, n) => (
            <AreaRow key={a.id} area={a} use={areaUse(a, reg)} first={n === 0} busy={busy || disabled} run={run} />
          ))}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <FieldInput value={newArea} onChangeText={setNewArea} placeholder="New area" editable={!disabled} style={{ flex: 1 }} accessibilityLabel="New area name" returnKeyType="done"
              onSubmitEditing={() => { const n = newArea.trim(); if (n) void run(`add ${n}`, async () => { await createArea(n); setNewArea('') }) }} />
            <Btn title="Add" icon={PlusIcon} disabled={busy || disabled || !newArea.trim()} onPress={() => { const n = newArea.trim(); void run(`add ${n}`, async () => { await createArea(n); setNewArea('') }) }} style={{ minHeight: 44, paddingHorizontal: 14 }} />
          </View>
          <T size={12} weight={600} muted style={{ letterSpacing: 0.5, marginTop: 6 }}>DEVICES</T>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Chip label="All" active={filter === undefined} onPress={() => setFilter(undefined)} style={st.chip} />
            {reg.areas.map((a) => <Chip key={a.id} label={a.name} active={filter === a.id} onPress={() => setFilter(a.id)} style={st.chip} />)}
            <Chip label="No area" active={filter === null} onPress={() => setFilter(null)} style={st.chip} />
          </View>
          {!devices.length ? <T size={14} muted>No devices here.</T> : null}
          {(allDevices ? devices : devices.slice(0, FIRST_DEVICES)).map((d, n) => <DeviceRow key={d.id} device={d} reg={reg} first={n === 0} disabled={disabled} onSaved={state.setData} />)}
          {devices.length > FIRST_DEVICES ? (
            <Btn title={allDevices ? 'Show fewer' : `Show all ${devices.length}`} kind="ghost" compact onPress={() => setAllDevices(!allDevices)} style={{ alignSelf: 'flex-start', minHeight: 44 }} />
          ) : null}
        </>
      ) : null}
    </HmCard>
  )
}

function AreaRow({ area, use: { used, words }, first, busy, run }: { area: { id: string; name: string }; use: { used: number; words: string }; first: boolean; busy: boolean; run: (what: string, fn: () => Promise<unknown>) => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(area.name)
  if (editing) {
    return (
      <View style={[{ flexDirection: 'row', gap: 10, paddingVertical: 6 }, !first && hm.rule]}>
        <FieldInput value={name} onChangeText={setName} autoFocus style={{ flex: 1 }} accessibilityLabel={`New name for ${area.name}`} />
        <Btn title="Save" kind="primary" disabled={busy || !name.trim()} onPress={() => void run(`rename ${area.name}`, () => renameArea(area.id, name)).then(() => setEditing(false))} style={{ minHeight: 44 }} />
      </View>
    )
  }
  const remove = async () => {
    if (await confirm(`Delete ${area.name}?`, { message: 'It is empty; nothing moves.' })) void run(`delete ${area.name}`, () => deleteArea(area.id))
  }
  return (
    <View style={[hm.row, { minHeight: 52 }, !first && hm.rule]}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <T size={15} weight={600} numberOfLines={1}>{area.name}</T>
        <T size={12.5} muted>{words}</T>
      </View>
      <IconBtn icon={PencilSquareIcon} size={18} box={44} label={`Rename ${area.name}`} onPress={() => setEditing(true)} disabled={busy} />
      <IconBtn icon={TrashIcon} size={18} box={44} label={used ? `${area.name} has things in it; move them first` : `Delete ${area.name}`} onPress={() => void remove()} disabled={busy || used > 0} />
    </View>
  )
}

function DeviceRow({ device, reg, first, disabled, onSaved }: { device: AdminDevice; reg: AdminRegistry; first: boolean; disabled: boolean; onSaved: (r: AdminRegistry) => void }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(device.ownName ?? '')
  const entities = reg.entities.filter((e) => e.deviceId === device.id)
  const save = async (what: string, fn: () => Promise<AdminRegistry>) => {
    try { onSaved(await fn()) } catch (e) { pushError(`Couldn't ${what}: ${message(e)}`) }
  }
  const area = reg.areas.find((a) => a.id === device.areaId)
  return (
    <View style={[{ paddingVertical: 4 }, !first && hm.rule]}>
      <Press haptic onPress={() => setOpen(!open)} style={[hm.row, { minHeight: 52 }]} accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={`${device.name}, ${area?.name ?? 'no area'}`}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T size={15} weight={600} numberOfLines={1}>{device.name}</T>
          <T size={12.5} muted numberOfLines={1}>{[area?.name ?? 'No area', [device.manufacturer, device.model].filter(Boolean).join(' ') || device.integration].filter(Boolean).join(' · ')}</T>
        </View>
        <Hi icon={ChevronRightIcon} size={16} color={colors.muted} style={{ transform: [{ rotate: open ? '90deg' : '0deg' }] }} />
      </Press>
      {open ? (
        <View style={{ gap: 10, paddingBottom: 10 }}>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <FieldInput value={name} onChangeText={setName} placeholder={device.name} editable={!disabled} style={{ flex: 1 }} accessibilityLabel={`Name for ${device.name}`} />
            <Btn title="Save" kind="primary" disabled={disabled || name.trim() === (device.ownName ?? '')} onPress={() => void save('rename it', () => updateDevice(device.id, { name: name.trim() }))} style={{ minHeight: 44 }} />
          </View>
          <Press haptic disabled={disabled} onPress={() => areaPick(`Area for ${device.name}`, reg.areas, 'No area', (id) => void save('move it', () => updateDevice(device.id, { areaId: id })))} style={st.picker} accessibilityRole="button">
            <T size={15} style={{ flex: 1 }}>{area?.name ?? 'No area'}</T>
            <Hi icon={ChevronRightIcon} size={16} color={colors.muted} />
          </Press>
          {entities.map((e) => <EntityRow key={e.id} entity={e} reg={reg} disabled={disabled} onSaved={onSaved} />)}
        </View>
      ) : null}
    </View>
  )
}

function EntityRow({ entity, reg, disabled, onSaved }: { entity: AdminEntity; reg: AdminRegistry; disabled: boolean; onSaved: (r: AdminRegistry) => void }) {
  const [name, setName] = useState(entity.ownName ?? '')
  const save = async (change: { name?: string; areaId?: string | null }) => {
    try { onSaved(await updateEntity(entity.id, change)) } catch (e) { pushError(`Couldn't save ${entity.name}: ${message(e)}`) }
  }
  const area = reg.areas.find((a) => a.id === entity.areaId)
  const followWords = entity.deviceId ? 'Same as device' : 'No area'
  return (
    <View style={st.entity}>
      <T size={12} muted numberOfLines={1}>{entity.id}</T>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <FieldInput value={name} onChangeText={setName} placeholder={entity.name} editable={!disabled} style={{ flex: 1 }} accessibilityLabel={`Name for ${entity.id}`}
          returnKeyType="done" onSubmitEditing={() => void save({ name: name.trim() })} />
        <Press haptic disabled={disabled} onPress={() => areaPick(`Area for ${entity.name}`, reg.areas, followWords, (id) => void save({ areaId: id }))} style={[st.picker, { maxWidth: 140 }]} accessibilityRole="button" accessibilityLabel={`Area for ${entity.name}: ${area?.name ?? followWords}`}>
          <T size={13.5} style={{ flex: 1 }} numberOfLines={1}>{area?.name ?? followWords}</T>
        </Press>
      </View>
    </View>
  )
}

// ---- voice -----------------------------------------------------------------------------

function VoiceCard({ disabled }: { disabled: boolean }) {
  const voice = useLoad(getVoice)
  const v = voice.data
  const change = async (p: AdminPipeline, c: PipelineChange) => {
    const before = v
    if (v) voice.setData({ ...v, pipelines: v.pipelines.map((x) => (x.id === p.id ? { ...x, ...c } : x)) })
    try { voice.setData(await updatePipeline(p.id, c)) } catch (e) {
      // One of the fallback's two pipelines: the bridge asks first, in its own words.
      if (e instanceof ApiError && e.code === 'confirm_fallback') {
        if (await confirm('Change a fallback pipeline?', { message: e.message, confirmLabel: 'Change', destructive: false })) {
          try { voice.setData(await updatePipeline(p.id, { ...c, confirm: true })); return } catch (again) { e = again }
        } else { if (before) voice.setData(before); return }
      }
      if (before) voice.setData(before)
      pushError(`Couldn't change ${p.name}: ${message(e)}`)
    }
  }
  return (
    <HmCard label="Voice">
      <CardHead title="Voice" count={v ? v.pipelines.length : null} />
      {!v && voice.loading ? <Spinner label="Reading the voice pipelines…" /> : null}
      {!v && voice.error ? <Failed what="the voice pipelines" error={voice.error} retry={() => void voice.reload()} /> : null}
      {v && !v.pipelines.length ? <T size={14} muted>No voice pipelines in Home Assistant yet.</T> : null}
      {v?.pipelines.map((p, n) => <Pipeline key={p.id} pipeline={p} settings={v} first={n === 0} preferred={v.preferred === p.id} disabled={disabled} change={(c) => void change(p, c)} />)}
      {v?.pipelines.length ? <T size={12.5} muted lineHeight={18}>Pipelines keep their names: the speech-to-text fallback finds “Totem” and “Local only” by name.</T> : null}
    </HmCard>
  )
}

function Pipeline({ pipeline: p, settings, first, preferred, disabled, change }: { pipeline: AdminPipeline; settings: VoiceSettings; first: boolean; preferred: boolean; disabled: boolean; change: (c: PipelineChange) => void }) {
  const [voices, setVoices] = useState<TtsVoice[] | null>(null)
  const language = p.ttsLanguage || p.language || 'en'
  useEffect(() => {
    if (!p.ttsEngine) { setVoices([]); return }
    let live = true
    getVoices(p.ttsEngine, language).then((r) => { if (live) setVoices(r.voices) }, () => { if (live) setVoices([]) })
    return () => { live = false }
  }, [p.ttsEngine, language])
  const choose = (title: string, items: { id: string; name: string }[], current: string | null, apply: (id: string) => void) =>
    openPick({ title, noun: 'choices', items, empty: 'Nothing to choose.', onPick: (id) => { if (id !== (current ?? '')) apply(id) } })
  const nameOf = (list: { id: string; name: string }[], id: string | null, none: string) => list.find((x) => x.id === id)?.name ?? id ?? none
  const rows: { label: string; value: string; onPress: (() => void) | null; note?: string }[] = [
    p.role === 'local'
      ? { label: 'Conversation', value: nameOf(settings.conversation, p.conversationEngine, 'Home Assistant'), onPress: null, note: "Local only always uses Home Assistant's own agent, so it works with Totem down." }
      : { label: 'Conversation', value: nameOf(settings.conversation, p.conversationEngine, 'None'), onPress: () => choose('Conversation agent', settings.conversation, p.conversationEngine, (id) => change({ conversationEngine: id })) },
    { label: 'Speech to text', value: nameOf(settings.stt, p.sttEngine, 'None'), onPress: () => choose('Speech to text', [...(p.role && p.sttEngine ? [] : [{ id: '', name: 'None' }]), ...settings.stt], p.sttEngine, (id) => change({ sttEngine: id || null })) },
    ...(settings.tts.length > 1 ? [{ label: 'Text to speech', value: nameOf(settings.tts, p.ttsEngine, 'None'), onPress: () => choose('Text to speech', [{ id: '', name: 'None' }, ...settings.tts], p.ttsEngine, (id) => change({ ttsEngine: id || null, ttsVoice: null })) }] : []),
    { label: 'Voice', value: !p.ttsEngine ? 'No text to speech' : nameOf(voices ?? [], p.ttsVoice, voices === null ? 'Loading…' : 'Engine default'), onPress: () => { if (p.ttsEngine && voices) choose('Voice', [{ id: '', name: 'Engine default' }, ...voices], p.ttsVoice, (id) => change({ ttsVoice: id || null })) } },
  ]
  return (
    <View style={[{ gap: 6, paddingTop: first ? 0 : 12 }, !first && hm.rule]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <T size={15} weight={700}>{p.name}</T>
        {preferred ? <Badge text="Preferred" /> : null}
        {p.role ? <Badge text={p.role === 'main' ? 'Fallback: main' : 'Fallback: local'} /> : null}
      </View>
      {rows.map((r) => (r.onPress ? (
        <Press key={r.label} haptic disabled={disabled} onPress={r.onPress} style={st.setting} accessibilityRole="button" accessibilityLabel={`${r.label}: ${r.value}`}>
          <T size={14} muted style={{ width: 118 }}>{r.label}</T>
          <T size={15} style={{ flex: 1 }} numberOfLines={1}>{r.value}</T>
          <Hi icon={ChevronRightIcon} size={16} color={colors.muted} />
        </Press>
      ) : (
        <View key={r.label} style={[st.setting, { alignItems: 'flex-start', paddingVertical: 10 }]} accessibilityLabel={`${r.label}: ${r.value}. ${r.note ?? ''}`}>
          <T size={14} muted style={{ width: 118 }}>{r.label}</T>
          <View style={{ flex: 1, gap: 2 }}>
            <T size={15}>{r.value}</T>
            {r.note ? <T size={12.5} muted lineHeight={17}>{r.note}</T> : null}
          </View>
        </View>
      )))}
      <Press haptic disabled={disabled} onPress={() => change({ preferLocalIntents: !p.preferLocalIntents })} style={st.setting} accessibilityRole="switch" accessibilityState={{ checked: p.preferLocalIntents }} accessibilityLabel={`Prefer handling commands locally on ${p.name}`}>
        <T size={14} muted style={{ flex: 1 }}>Prefer local commands</T>
        <Toggle value={p.preferLocalIntents} onChange={(on) => change({ preferLocalIntents: on })} disabled={disabled} />
      </Press>
    </View>
  )
}

const st = StyleSheet.create({
  badge: { paddingVertical: 2, paddingHorizontal: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.bg3 },
  permitOn: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: alpha(colors.accent, 0.35), backgroundColor: alpha(colors.accent, 0.1) },
  joined: { gap: 8, paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.line },
  picker: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.bg3 },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14 },
  entity: { gap: 4, paddingLeft: 10, borderLeftWidth: 2, borderLeftColor: colors.line },
  setting: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
})
