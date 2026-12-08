// Adding an integration, as a sheet (web/src/home/admin/FlowPanel.tsx): search
// what Home Assistant can add, start its config flow, and draw every step from the
// shared renderer model (a form, a menu, a sign-in page, a wait, the entry it made,
// or why it stopped). docs/home.md § Admin.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AccessibilityInfo, AppState, StyleSheet, View } from 'react-native'
import { router } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import { colors } from '../../../theme'
import { Hi } from '../../../lib/icons'
import { ApiError } from '../../../lib/api'
import { abortFlow, getAdminRegistry, getFlow, getIntegrations, startFlow, stepFlow } from '../../../lib/home/admin/api'
import { carryValues, errorField, flowErrors, initialValues, needsRegistry, searchIntegrations, toInput, validate, viewOf, type FlowValues } from '../../../lib/home/admin/flowModel'
import type { AdminRegistry, DiscoveredFlow, FlowAnswer, IntegrationChoice } from '../../../lib/home/admin/types'
import { T } from '../../../ui/Text'
import { Btn, Press, Spinner } from '../../../ui/kit'
import { success } from '../../../ui/haptics'
import { SheetFrame, FieldInput, actionStyle } from '../../productivity/SheetFrame'
import { ChevronRightIcon } from '../parts'
import { FlowForm, Words } from './FlowForm'
import { ArrowTopRightOnSquareIcon, CheckCircleIcon, ExclamationTriangleIcon } from 'react-native-heroicons/outline'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Tells the admin screen a flow ended, so it reads the integrations again; `flowId` opens one HA found. */
let pending: { ended: () => void; flowId: string | null } | null = null
export function openAddIntegration(ended: () => void, flowId: string | null = null) {
  pending = { ended, flowId }
  router.push('/home/integration')
}

export default function IntegrationSheet() {
  const [{ ended, flowId: openFlow }] = useState(() => pending ?? { ended: () => {}, flowId: null })
  // However the sheet goes (Close, Done, a swipe down), the admin screen reads again, once.
  useEffect(() => () => ended(), [ended])
  const [available, setAvailable] = useState<IntegrationChoice[] | null>(null)
  const [discovered, setDiscovered] = useState<DiscoveredFlow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [starting, setStarting] = useState<string | null>(null)
  const [answer, setAnswer] = useState<FlowAnswer | null>(null)
  const shown = useMemo(() => searchIntegrations(available ?? [], query), [available, query])

  useEffect(() => {
    getIntegrations().then((r) => { setAvailable(r.available); setDiscovered(r.discovered ?? []) }, (e) => setError(message(e)))
    if (openFlow) void resume(openFlow)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- once, on opening
  const close = () => router.back()
  // A flow HA started itself is never Totem's to abort (as in HA's own UI).
  const [foundByHa, setFoundByHa] = useState(false)
  const resume = async (flowId: string) => {
    setStarting(flowId)
    setError(null)
    try { setFoundByHa(true); setAnswer(await getFlow(flowId)) } catch (e) { setError(`Couldn't open it: ${message(e)}`) } finally { setStarting(null) }
  }
  const start = async (i: IntegrationChoice) => {
    setStarting(i.domain)
    setError(null)
    try { setFoundByHa(false); setAnswer(await startFlow(i.domain)) } catch (e) { setError(`Couldn't start ${i.name}: ${message(e)}`) } finally { setStarting(null) }
  }

  if (answer) return <FlowSteps key={answer.step.flowId ?? answer.step.handler} first={answer} foundByHa={foundByHa} onClose={close} />

  return (
    <View style={st.sheet}>
      <SheetFrame kicker="Admin" title="Add an integration" onClose={close}>
        <T size={13} muted lineHeight={18}>Search what Home Assistant can add, or carry on with something it found.</T>
        <FieldInput
          value={query} onChangeText={setQuery} placeholder={available ? `Search ${available.length} integrations` : 'Search integrations'}
          autoCorrect={false} autoCapitalize="none" clearButtonMode="while-editing" returnKeyType="search" accessibilityLabel="Search integrations"
        />
        {error ? <T size={13} color={colors.red} accessibilityRole="alert">{error}</T> : null}
        {discovered.length && !query.trim() ? (
          <View>
            <T size={12} weight={600} muted style={{ letterSpacing: 0.5 }}>FOUND BY HOME ASSISTANT</T>
            {discovered.map((d, index) => (
              <Press key={d.flowId} haptic onPress={() => void resume(d.flowId)} disabled={starting !== null} style={[st.row, index > 0 && st.rule]} accessibilityRole="button" accessibilityLabel={`Set up ${d.name}`}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <T size={15} weight={600} color={colors.accent} numberOfLines={1}>{d.title ? `${d.name}: ${d.title}` : d.name}</T>
                  <T size={12} muted>Continue setting it up</T>
                </View>
                {starting === d.flowId ? <T size={12} muted>Opening…</T> : <Hi icon={ChevronRightIcon} size={16} color={colors.muted} />}
              </Press>
            ))}
            <T size={12} weight={600} muted style={{ letterSpacing: 0.5, marginTop: 12 }}>EVERYTHING</T>
          </View>
        ) : null}
        {!available && !error ? <Spinner label="Reading what Home Assistant can add…" /> : null}
        {available && !shown.length ? <T muted>Nothing matches “{query.trim()}”.</T> : null}
        {shown.slice(0, 80).map((item, index) => (
          <Press key={item.domain} haptic onPress={() => void start(item)} disabled={starting !== null} style={[st.row, index > 0 && st.rule]} accessibilityRole="button" accessibilityLabel={item.name}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size={15} weight={500} numberOfLines={1}>{item.name}</T>
              <T size={12} muted numberOfLines={1}>{item.domain}</T>
            </View>
            {starting === item.domain ? <T size={12} muted>Starting…</T> : <Hi icon={ChevronRightIcon} size={16} color={colors.muted} />}
          </Press>
        ))}
      </SheetFrame>
    </View>
  )
}

/** `foundByHa`: a flow HA started itself, left waiting in HA (Close), never aborted. */
function FlowSteps({ first, foundByHa, onClose }: { first: FlowAnswer; foundByHa: boolean; onClose: () => void }) {
  const [answer, setAnswer] = useState(first)
  const view = useMemo(() => viewOf(answer), [answer])
  const [values, setValues] = useState<FlowValues>(() => (view.kind === 'form' ? initialValues(answer.step, view.fields) : {}))
  const [problems, setProblems] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [registry, setRegistry] = useState<AdminRegistry | null>(null)
  const flowId = answer.step.flowId
  const ended = view.kind === 'done' || view.kind === 'abort'
  // A swipe down (or anything but Cancel) still ends the flow in HA, or it would wait there.
  const live = useRef<{ flowId: string | null; ended: boolean }>({ flowId, ended: ended || foundByHa })
  live.current = { flowId, ended: ended || foundByHa }
  useEffect(() => () => {
    const { flowId: id, ended: done } = live.current
    if (id && !done) void abortFlow(id).catch(() => {})
  }, [])

  const shown = useRef(answer)
  const take = useCallback((next: FlowAnswer) => {
    const prev = shown.current
    shown.current = next
    setAnswer(next)
    const v = viewOf(next)
    // The same form again (a field error): what was typed stays.
    setValues((typed) => (v.kind === 'form' ? carryValues(prev.step, next.step, typed, v.fields) : {}))
    setProblems({})
    setError(null)
    if (next.step.type === 'create_entry') success()
  }, [])
  const formFields = view.kind === 'form' ? view.fields : null
  useEffect(() => {
    if (formFields && needsRegistry(formFields) && !registry) getAdminRegistry().then(setRegistry, () => {})
  }, [formFields, registry])
  const refresh = useCallback(async () => {
    if (!flowId) return
    setBusy(true)
    try { take(await getFlow(flowId)) } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }, [flowId, take])
  useEffect(() => {
    if (view.kind !== 'progress' || !flowId) return
    const t = setInterval(() => { getFlow(flowId).then((next) => { if (next.step.type !== answer.step.type || next.step.stepId !== answer.step.stepId) take(next) }, () => {}) }, 2000)
    return () => clearInterval(t)
  }, [view.kind, flowId, answer, take])
  // Back from the sign-in page (another app, or the browser sheet): look again.
  useEffect(() => {
    if (view.kind !== 'external') return
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void refresh() })
    return () => sub.remove()
  }, [view.kind, refresh])

  const send = async (input: FlowValues) => {
    if (!flowId) return
    setBusy(true)
    setError(null)
    try { take(await stepFlow(flowId, input)) } catch (e) {
      // HA refused the input: each error on the field it names, what was typed kept.
      if (view.kind === 'form' && e instanceof ApiError && e.code === 'invalid_input') {
        const { fields, base } = flowErrors((e.details as { errors?: Record<string, string[]> })?.errors, view.fields)
        setProblems(fields)
        setError(base)
        // Read out what HA refused, field by field, so VoiceOver says it without hunting.
        const said = Object.entries(fields).map(([name, words]) => `${view.fields.find((f) => f.name === name)?.label ?? name}: ${words}`)
        if (said.length || base) AccessibilityInfo.announceForAccessibility([...said, base].filter(Boolean).join('. '))
        return
      }
      // An older HA's "… @ data['x']".
      const field = view.kind === 'form' ? errorField(message(e), view.fields) : null
      if (field) setProblems({ [field]: message(e).replace(/^Home Assistant answered 400: /, '') })
      else setError(message(e))
    } finally { setBusy(false) }
  }
  const submit = () => {
    if (view.kind !== 'form') return
    const found = validate(view.fields, values)
    setProblems(found)
    if (!Object.keys(found).length) void send(toInput(view.fields, values))
  }
  const leaveWord = foundByHa ? 'Close' : 'Cancel'
  const cancel = async () => {
    if (flowId && !ended && !foundByHa) await abortFlow(flowId).catch(() => {})
    live.current = { flowId: null, ended: true }
    onClose()
  }
  const openPage = async (url: string) => {
    await WebBrowser.openBrowserAsync(url).catch(() => {})
    void refresh()
  }

  let actions: React.ReactNode = null
  let body: React.ReactNode = null
  if (view.kind === 'form') {
    body = (
      <>
        {view.baseError ? <T size={13.5} color={colors.red} accessibilityRole="alert">{view.baseError}</T> : null}
        {view.fields.length ? <FlowForm fields={view.fields} values={values} onChange={setValues} problems={problems} registry={registry} disabled={busy} /> : null}
      </>
    )
    actions = (
      <>
        <Btn title={leaveWord} onPress={() => void cancel()} disabled={busy} style={actionStyle} />
        <Btn title={busy ? 'Sending…' : view.lastStep ? 'Finish' : 'Next'} kind="primary" onPress={submit} loading={busy} style={actionStyle} />
      </>
    )
  } else if (view.kind === 'menu') {
    body = (
      <View>
        {view.options.map((o, i) => (
          <Press key={o.value} haptic disabled={busy} onPress={() => void send({ next_step_id: o.value })} style={[st.row, i > 0 && st.rule]} accessibilityRole="button" accessibilityLabel={o.label}>
            <T size={15} weight={500} style={{ flex: 1 }}>{o.label}</T>
            <Hi icon={ChevronRightIcon} size={16} color={colors.muted} />
          </Press>
        ))}
      </View>
    )
    actions = <Btn title={leaveWord} onPress={() => void cancel()} disabled={busy} style={actionStyle} />
  } else if (view.kind === 'external') {
    body = <T size={14} muted lineHeight={20}>Sign in on the page that opens, then come back: Totem picks up where Home Assistant is.</T>
    actions = (
      <>
        <Btn title={leaveWord} onPress={() => void cancel()} disabled={busy} style={actionStyle} />
        {view.url ? <Btn title="Open sign-in" icon={ArrowTopRightOnSquareIcon} kind="primary" onPress={() => void openPage(view.url!)} style={actionStyle} /> : null}
        <Btn title="I've finished" onPress={() => void refresh()} loading={busy} style={actionStyle} />
      </>
    )
  } else if (view.kind === 'progress') {
    body = <Spinner label="Waiting for Home Assistant…" />
    actions = <Btn title={leaveWord} onPress={() => void cancel()} style={actionStyle} />
  } else if (view.kind === 'done') {
    body = (
      <View style={st.result} accessibilityRole="text" accessibilityLiveRegion="polite">
        <Hi icon={CheckCircleIcon} size={22} color={colors.green} />
        <T size={15} style={{ flex: 1 }}>{view.entryTitle ? `Added as “${view.entryTitle}”.` : 'Added.'}</T>
      </View>
    )
    actions = <Btn title="Done" kind="primary" onPress={onClose} style={actionStyle} />
  } else if (view.kind === 'abort') {
    body = (
      <View style={st.result} accessibilityRole="alert">
        <Hi icon={ExclamationTriangleIcon} size={22} color={colors.amber} />
        <T size={15} style={{ flex: 1 }} lineHeight={21}>{view.reason === 'missing_credentials' ? 'Add this integration\'s application credentials in Home Assistant first, then try again.' : 'Nothing was added.'}</T>
      </View>
    )
    actions = <Btn title="Close" kind="primary" onPress={onClose} style={actionStyle} />
  } else {
    actions = <Btn title={leaveWord} onPress={() => void cancel()} style={actionStyle} />
  }

  return (
    <View style={st.sheet}>
      <SheetFrame kicker={answer.integration} title={view.text.title} onClose={() => void cancel()} actions={actions}>
        {view.text.description ? <T size={14} lineHeight={20}><Words text={view.text.description} /></T> : null}
        {view.text.links.map((l) => (
          <Press key={l.url} haptic onPress={() => void WebBrowser.openBrowserAsync(l.url).catch(() => {})} accessibilityRole="link" style={st.link}>
            <T size={14} color={colors.accent}>{l.text}</T>
          </Press>
        ))}
        {error ? <T size={13.5} color={colors.red} accessibilityRole="alert">{error}</T> : null}
        {body}
      </SheetFrame>
    </View>
  )
}

const st = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: colors.bg2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingVertical: 6 },
  rule: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  result: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  link: { minHeight: 44, justifyContent: 'center' },
})
