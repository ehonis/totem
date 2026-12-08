// Adding an integration: search what Home Assistant can add, start its config
// flow, and draw every step from flowModel.ts (a form, a menu, a page to open, a
// wait, the entry it made, or why it stopped). docs/home.md § Admin.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Hi } from '../../icons'
import { ApiError } from '../../api'
import { abortFlow, abortFlowOnUnload, getAdminRegistry, getFlow, startFlow, stepFlow } from './api'
import { FlowForm, Words } from './FlowForm'
import { carryValues, errorField, flowErrors, initialValues, needsRegistry, searchIntegrations, toInput, validate, viewOf, type FlowValues } from './flowModel'
import { ArrowTopRightOnSquareIcon, CheckCircleIcon, ExclamationTriangleIcon, MagnifyingGlassIcon } from './icons'
import type { AdminRegistry, DiscoveredFlow, FlowAnswer, IntegrationChoice } from './types'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function AddIntegration({ available, discovered = [], loading, error, open = null, onFlow, onDone }: {
  available: IntegrationChoice[]
  /** Flows HA started on its own (a dongle it found), to continue. */
  discovered?: DiscoveredFlow[]
  loading: boolean
  error: string | null
  /** A discovered flow to open straight away. */
  open?: DiscoveredFlow | null
  /** A flow is open (true) or not, so the page can drop its subtitle. */
  onFlow?: (open: boolean) => void
  /** A flow ended (added, aborted, cancelled or left): the list should be read again. */
  onDone: () => void
}) {
  const [query, setQuery] = useState('')
  const [answer, setAnswer] = useState<FlowAnswer | null>(null)
  // A flow HA started itself is the owner's to finish or leave, never Totem's to abort.
  const [foundByHa, setFoundByHa] = useState(false)
  useEffect(() => { onFlow?.(Boolean(answer)) }, [answer, onFlow])
  const [starting, setStarting] = useState<string | null>(null)
  const [startError, setStartError] = useState<string | null>(null)
  const shown = useMemo(() => searchIntegrations(available, query).slice(0, 80), [available, query])

  const start = async (choice: IntegrationChoice) => {
    setStarting(choice.domain)
    setStartError(null)
    try { setFoundByHa(false); setAnswer(await startFlow(choice.domain)) } catch (e) { setStartError(`Couldn't start ${choice.name}: ${message(e)}`) } finally { setStarting(null) }
  }

  const resumeFlow = async (d: DiscoveredFlow) => {
    setStarting(d.flowId)
    setStartError(null)
    try { setFoundByHa(true); setAnswer(await getFlow(d.flowId)) } catch (e) { setStartError(`Couldn't open ${d.name}: ${message(e)}`) } finally { setStarting(null) }
  }

  useEffect(() => { if (open) void resumeFlow(open) }, []) // eslint-disable-line react-hooks/exhaustive-deps -- once, on opening

  if (answer) return <FlowSteps key={answer.step.flowId ?? answer.step.handler} first={answer} foundByHa={foundByHa} onClose={() => { setAnswer(null); onDone() }} />

  return (
    <section className="pk-card hm-card" aria-label="Add an integration">
      <label className="hm-ad-search">
        <Hi icon={MagnifyingGlassIcon} size={16} />
        <input
          className="hm-input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus
          placeholder={available.length ? `Search ${available.length} integrations` : 'Search integrations'} aria-label="Search integrations"
        />
      </label>
      {startError && <p className="hm-error" role="alert">{startError}</p>}
      {discovered.length > 0 && !query.trim() && (
        <>
          <h3 className="hm-eyebrow">Found by Home Assistant</h3>
          <ul className="hm-ad-list hm-ad-found">
            {discovered.map((d) => (
              <li key={d.flowId}>
                <button type="button" className="hm-ad-row" onClick={() => void resumeFlow(d)} disabled={starting !== null}>
                  <span className="hm-light-text"><span className="hm-name">{d.title ? `${d.name}: ${d.title}` : d.name}</span><span className="hm-meta">Continue setting it up</span></span>
                  {starting === d.flowId && <span className="hm-meta">Opening…</span>}
                </button>
              </li>
            ))}
          </ul>
          <h3 className="hm-eyebrow">Everything</h3>
        </>
      )}
      {loading && !available.length ? <p className="hm-empty-line" aria-busy>Reading what Home Assistant can add…</p>
        : error && !available.length ? <p className="hm-error" role="alert">Couldn't read the integrations: {error}</p>
        : !shown.length ? <p className="hm-empty-line">Nothing matches “{query.trim()}”.</p>
        : (
          <ul className="hm-ad-list">
            {shown.map((i) => (
              <li key={i.domain}>
                <button type="button" className="hm-ad-row" onClick={() => void start(i)} disabled={starting !== null}>
                  <span className="hm-light-text"><span className="hm-name">{i.name}</span><span className="hm-meta">{i.domain}</span></span>
                  {starting === i.domain && <span className="hm-meta">Starting…</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
    </section>
  )
}

/** Every step of one flow, until it ends. */
/**
 * `foundByHa`: HA started this flow itself (a discovery). It is never aborted: leaving it, or
 * Close, leaves it waiting in HA, as HA's own frontend does. A flow Totem started is aborted
 * when left any way but finishing it.
 */
export function FlowSteps({ first, foundByHa = false, onClose }: { first: FlowAnswer; foundByHa?: boolean; onClose: () => void }) {
  const [answer, setAnswer] = useState(first)
  const view = useMemo(() => viewOf(answer), [answer])
  const [values, setValues] = useState<FlowValues>(() => (view.kind === 'form' ? initialValues(answer.step, view.fields) : {}))
  const [problems, setProblems] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [registry, setRegistry] = useState<AdminRegistry | null>(null)
  const flowId = answer.step.flowId
  const ended = view.kind === 'done' || view.kind === 'abort'
  const head = useRef<HTMLHeadingElement>(null)
  const form = useRef<HTMLFormElement>(null)
  // After HA refuses a field, focus lands on the first field it named (its error is read out).
  const [focusError, setFocusError] = useState(0)
  useEffect(() => {
    if (focusError) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [focusError])
  // Leaving any way but Cancel (Back, another page) still ends the flow in HA, or it
  // would wait there half set up.
  const gone = useRef(false) // aborted as the page went (below)
  const live = useRef<{ flowId: string | null; ended: boolean }>({ flowId, ended: ended || foundByHa })
  live.current = { flowId, ended: ended || foundByHa || gone.current }
  useEffect(() => () => {
    const { flowId: id, ended: done } = live.current
    if (id && !done) void abortFlow(id).catch(() => {})
  }, [])
  // Closing or reloading the page unmounts nothing, so the same abort goes on `pagehide`, as a
  // keepalive request. A page kept in the back/forward cache and shown again has lost its flow,
  // so it goes back to the list.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    const hide = () => {
      const { flowId: id, ended: done } = live.current
      if (!id || done) return
      abortFlowOnUnload(id)
      gone.current = true
      live.current = { flowId: id, ended: true }
    }
    const show = (e: PageTransitionEvent) => { if (gone.current && e.persisted) onCloseRef.current() }
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', show)
    return () => { window.removeEventListener('pagehide', hide); window.removeEventListener('pageshow', show) }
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
  }, [])
  // A new step is read from its title.
  useEffect(() => { head.current?.focus() }, [answer])

  const formFields = view.kind === 'form' ? view.fields : null
  useEffect(() => {
    if (formFields && needsRegistry(formFields) && !registry) getAdminRegistry().then(setRegistry, () => {})
  }, [formFields, registry])

  const refresh = useCallback(async () => {
    if (!flowId) return
    setBusy(true)
    try { take(await getFlow(flowId)) } catch (e) { setError(message(e)) } finally { setBusy(false) }
  }, [flowId, take])

  // A progress step moves on its own: ask again every two seconds.
  useEffect(() => {
    if (view.kind !== 'progress' || !flowId) return
    const timer = window.setInterval(() => { getFlow(flowId).then((next) => { if (next.step.type !== answer.step.type || next.step.stepId !== answer.step.stepId) take(next) }, () => {}) }, 2000)
    return () => window.clearInterval(timer)
  }, [view.kind, flowId, answer, take])
  // After an external page, coming back to this tab is when to look.
  useEffect(() => {
    if (view.kind !== 'external') return
    const onFocus = () => { void refresh() }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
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
        if (Object.keys(fields).length) setFocusError((n) => n + 1)
        return
      }
      // An older HA's "… @ data['x']".
      const field = view.kind === 'form' ? errorField(message(e), view.fields) : null
      if (field) setProblems({ [field]: message(e).replace(/^Home Assistant answered 400: /, '') })
      else setError(message(e))
    } finally { setBusy(false) }
  }
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (view.kind !== 'form') return
    const found = validate(view.fields, values)
    setProblems(found)
    if (Object.keys(found).length) { setFocusError((n) => n + 1); return }
    void send(toInput(view.fields, values))
  }
  // Totem's own flow is cancelled; one HA found stays waiting there, so the button only closes.
  const leaveWord = foundByHa ? 'Close' : 'Cancel'
  const cancel = async () => {
    if (flowId && !ended && !foundByHa) await abortFlow(flowId).catch(() => {})
    live.current = { flowId: null, ended: true }
    onClose()
  }

  return (
    <section className="pk-card hm-card hm-ad-flow" aria-label={`Adding ${answer.integration}`} aria-busy={busy}>
      <div className="hm-card-head">
        <span className="hm-eyebrow">{answer.integration}</span>
      </div>
      <h2 className="pk-title hm-ad-step-title" tabIndex={-1} ref={head}>{view.text.title}</h2>
      {view.text.description && <p className="hm-ad-desc"><Words text={view.text.description} /></p>}
      {view.text.links.length > 0 && (
        <ul className="hm-ad-links">{view.text.links.map((l) => <li key={l.url}><a href={l.url} target="_blank" rel="noreferrer noopener">{l.text} <Hi icon={ArrowTopRightOnSquareIcon} size={12} /></a></li>)}</ul>
      )}
      {error && <p className="hm-error" role="alert">{error}</p>}

      {view.kind === 'form' && (
        <form ref={form} onSubmit={submit} className="hm-ad-step" noValidate>
          {view.baseError && <p className="hm-error" role="alert">{view.baseError}</p>}
          {view.fields.length > 0 && <FlowForm fields={view.fields} values={values} onChange={setValues} problems={problems} registry={registry} disabled={busy} />}
          <div className="hm-ed-foot">
            <button type="submit" className="pk-btn pk-primary" disabled={busy}>{busy ? 'Sending…' : view.lastStep ? 'Finish' : 'Next'}</button>
            <button type="button" className="pk-btn" onClick={() => void cancel()} disabled={busy}>{leaveWord}</button>
          </div>
        </form>
      )}
      {view.kind === 'menu' && (
        <>
          <ul className="hm-ad-list">
            {view.options.map((o) => (
              <li key={o.value}><button type="button" className="hm-ad-row" disabled={busy} onClick={() => void send({ next_step_id: o.value })}><span className="hm-name">{o.label}</span></button></li>
            ))}
          </ul>
          <div className="hm-ed-foot"><button type="button" className="pk-btn" onClick={() => void cancel()} disabled={busy}>{leaveWord}</button></div>
        </>
      )}
      {view.kind === 'external' && (
        <>
          <p className="hm-ad-desc">Sign in on the page that opens, then come back here: Totem picks up where Home Assistant is.</p>
          <div className="hm-ed-foot">
            {view.url
              ? <a className="pk-btn pk-primary" href={view.url} target="_blank" rel="noreferrer noopener"><Hi icon={ArrowTopRightOnSquareIcon} size={14} /> Open {hostOf(view.url)}</a>
              : <span className="hm-error">Home Assistant gave no page to open.</span>}
            <button type="button" className="pk-btn" onClick={() => void refresh()} disabled={busy}>I've finished</button>
            <button type="button" className="pk-btn pk-ghost" onClick={() => void cancel()} disabled={busy}>{leaveWord}</button>
          </div>
        </>
      )}
      {view.kind === 'progress' && (
        <>
          <p className="hm-ad-wait" role="status"><span className="hm-ad-spinner" aria-hidden /> Waiting for Home Assistant…</p>
          <div className="hm-ed-foot"><button type="button" className="pk-btn" onClick={() => void cancel()}>{leaveWord}</button></div>
        </>
      )}
      {view.kind === 'done' && (
        <>
          <p className="hm-ad-result ok" role="status"><Hi icon={CheckCircleIcon} size={20} /> {view.entryTitle ? `Added as “${view.entryTitle}”.` : 'Added.'}</p>
          <div className="hm-ed-foot"><button type="button" className="pk-btn pk-primary" onClick={onClose}>Done</button></div>
        </>
      )}
      {view.kind === 'abort' && (
        <>
          <p className="hm-ad-result bad" role="alert"><Hi icon={ExclamationTriangleIcon} size={20} /> {view.reason === 'missing_credentials' ? 'Add this integration\'s application credentials in Home Assistant first (Settings → Devices & services → ⋮ → Application credentials), then try again.' : 'Nothing was added.'}</p>
          <div className="hm-ed-foot"><button type="button" className="pk-btn pk-primary" onClick={onClose}>Close</button></div>
        </>
      )}
      {view.kind === 'unknown' && (
        <div className="hm-ed-foot"><button type="button" className="pk-btn" onClick={() => void cancel()}>{leaveWord}</button></div>
      )}
    </section>
  )
}

function hostOf(url: string) {
  try { return new URL(url).host } catch { return 'the page' }
}
