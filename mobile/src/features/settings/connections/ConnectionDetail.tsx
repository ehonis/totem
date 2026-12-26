// One connection's own screen, pushed from Settings → Connections: an MCP server
// (`?server=<id>`, the web's expanded server row) or an account (`?account=gmail|
// drive|calendar|whoop|strava`, the web's Accounts rows).
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, View } from 'react-native'
import { Stack, router, useLocalSearchParams } from 'expo-router'
import * as WebBrowser from 'expo-web-browser'
import {
  AuthError, getGatewayStatus, getMcpCatalog, getMcpSettings, getSignInStatus, getStravaGear, getStravaStats, getStravaStatus, getWhoopStatus,
  removeMcpConnection, resetGatewayOAuth, setMcpOnDemand, startGatewayOAuth, syncStrava, toggleMcpConnection,
} from '../../../lib/api'
import { displayName } from '../../../lib/connections/names'
import { hostOf } from '../../../lib/connections/search'
import { SIGN_IN_MS, afterPoll, afterSignIn, finishesAlone, pollSignIn, signInCopy, type SignInFailure, type SignInPhase } from '../../../lib/connections/signin'
import { isRemote, serverState } from '../../../lib/connections/state'
import { plainError } from '../../../lib/sources/plainError'
import { Hi, PlusIcon } from '../../../lib/icons'
import { pushError, pushSuccess } from '../../../lib/toast'
import { colors, fonts } from '../../../theme'
import { T } from '../../../ui/Text'
import { Btn, Press } from '../../../ui/kit'
import { confirm, prompt, showMenu } from '../../../ui/menu'
import { success, tap } from '../../../ui/haptics'
import { Code, Field, Loading, Note, Notice, PaneScroll, Pill, Row, Section, Switch, copy } from '../ui'
import {
  ConnectionIcon, GOOGLE, GRANT_LABEL, GRANT_TONE, STATE_CHIP, SignInCard, SignInHelper, SourceRuns, errorText, grantState, splitCatalog,
  type GoogleAccountsApi,
} from './shared'

export default function ConnectionDetail() {
  const { server, account } = useLocalSearchParams<{ server?: string; account?: string }>()
  return (
    <PaneScroll>
      {server ? <ServerDetail id={server} />
        : account === 'whoop' || account === 'strava' ? <BushidoDetail which={account} />
          : account && account in GOOGLE ? <GoogleDetail g={GOOGLE[account as keyof typeof GOOGLE]} />
            : <Loading error="No such connection." />}
    </PaneScroll>
  )
}

// ---------------------------------------------------------------------------
// An MCP server
// ---------------------------------------------------------------------------

/** The open sign-in's step (lib/connections/signin.ts says what each one means). */
interface Step { phase: SignInPhase; again: boolean; failure?: SignInFailure; message?: string; authUrl?: string; alone?: boolean; ownClient?: boolean; redirectUri?: string }

function ServerDetail({ id }: { id: string }) {
  const [app, setApp] = useState<any>(null)
  const [mcpOn, setMcpOn] = useState(false)
  const [gateway, setGateway] = useState<any>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState<Step | null>(null)
  const [raw, setRaw] = useState(false)
  const [cid, setCid] = useState('')
  const [csec, setCsec] = useState('')

  const name = displayName(app?.name, id)
  const fail = (e: unknown) => { if (!(e instanceof AuthError)) setError(errorText(e)) }

  const load = useCallback(async (force = false) => {
    try {
      const [cat, settings] = await Promise.all([getMcpCatalog(), getMcpSettings({ verify: false })])
      const found = splitCatalog(cat, settings).installed.find((a) => a.id === id)
      setApp(found || false)
      setMcpOn(settings?.mcpMode === 'gateway')
      setGateway(await getGatewayStatus({ force }))
    } catch (e) {
      fail(e)
      setGateway((g: any) => g || { ok: false, servers: [] })
    }
  }, [id])
  useEffect(() => { void load() }, [load])

  // The sign-in landed: say so at once, then read the server again for its tools.
  const signedIn = useCallback(() => {
    success()
    setStep((s) => (s ? { ...s, phase: 'done' } : s))
    setGateway(null)
    void load(true)
  }, [load])

  // The bridge knows how the sign-in went even when it was finished elsewhere. One
  // without that route (an older Totem) never says; pasting the address still does.
  const waiting = step?.phase === 'waiting'
  useEffect(() => {
    if (!waiting) return
    let alive = true
    const since = Date.now()
    const poll = pollSignIn({
      ms: 3000,
      visible: () => AppState.currentState === 'active',
      ask: async () => {
        const next = await getSignInStatus(id).then(afterPoll, () => (Date.now() - since < SIGN_IN_MS ? afterPoll({ state: 'waiting' }) : afterPoll({ state: 'none' })))
        if (!alive) return 'stop'
        if (next.phase === 'waiting') return 'again'
        if (next.phase === 'done') signedIn()
        else setStep((s) => (s ? { ...s, ...next } : s))
        return 'stop'
      },
    })
    const back = AppState.addEventListener('change', poll.wake)
    return () => { alive = false; poll.stop(); back.remove() }
  }, [waiting, id, signedIn])

  // Cancelling moves the attempt on, so its late answer opens nothing.
  const attempt = useRef(0)
  const byHand = useRef(false)  // the service refused the public address on its own page
  const closeSignIn = () => { attempt.current++; setBusy(false); setStep(null) }

  async function startAuth(again: boolean, clientId?: string, clientSecret?: string) {
    const mine = ++attempt.current
    setBusy(true); setError('')
    if (!clientId) setStep({ phase: 'starting', again })
    try {
      const r: any = await startGatewayOAuth(id, { ...(clientId ? { clientId, clientSecret } : {}), ...(byHand.current ? { redirect: 'localhost' } : {}) })
      if (mine !== attempt.current) return
      if (r.ok) setStep({ phase: 'waiting', again, authUrl: r.authUrl, alone: finishesAlone(r), ownClient: r.ownClient })
      else if (r.code === 'needs-client-credentials') setStep({ phase: 'credentials', again, redirectUri: r.redirectUri })
      else setStep({ phase: 'failed', again, failure: 'start', message: r.message })
    } catch (e) {
      if (mine !== attempt.current) return
      if (e instanceof AuthError) setStep(null)
      else setStep({ phase: 'failed', again, failure: 'start', message: errorText(e) })
    } finally { if (mine === attempt.current) setBusy(false) }
  }

  async function signOut() {
    if (!(await confirm(`Sign out of ${name}?`, { message: 'Your agents can’t use it until you sign in again.', confirmLabel: 'Sign out' }))) return
    setBusy(true)
    try { await resetGatewayOAuth(id); setStep(null); await load(true) } catch (e) { fail(e) } finally { setBusy(false) }
  }

  async function toggle(enabled: boolean) {
    setBusy(true)
    try { await toggleMcpConnection(id, enabled); await load(true) } catch (e) { fail(e) } finally { setBusy(false) }
  }

  async function changeOnDemand(onDemand: boolean) {
    setBusy(true); setError('')
    try { await setMcpOnDemand(id, onDemand); await load() } catch (e) { fail(e) } finally { setBusy(false) }
  }

  async function remove() {
    if (!(await confirm(`Remove ${name}?`, { message: 'Your agents can’t use it any more. You can add it again later.', confirmLabel: 'Remove' }))) return
    setBusy(true)
    try { await removeMcpConnection(id); pushSuccess(`Removed ${name}`); router.back() } catch (e) { fail(e); setBusy(false) }
  }

  if (app === null) return <Loading error={error || undefined} />
  if (app === false) return <Loading error="This server has been removed." />

  const health = (gateway?.servers || []).find((s: any) => s.id === id)
  const state = serverState(app, health)
  const remote = isRemote(app)
  const chip = STATE_CHIP[state]
  const pill = state === 'checking' && !gateway ? 'Checking…' : chip.label
  const words = step && signInCopy({
    ...step, name, phone: true, mcpOff: !mcpOn, ...afterSignIn(id, gateway),
  })
  return (
    <>
      <Stack.Screen options={{ title: name }} />
      {step?.phase === 'waiting' && step.authUrl ? (
        <SignInHelper
          key={step.authUrl} id={id} name={name} kind="mcp" target={id} authUrl={step.authUrl} alone={!!step.alone} onDone={signedIn} onCancel={closeSignIn}
          onWithout={step.alone && !step.ownClient ? () => { byHand.current = true; void startAuth(step.again) } : undefined}
        />
      ) : step && words ? (
        <SignInCard id={id} name={name} phase={step.phase} {...words}>
          {step.phase === 'credentials' ? (
            <View style={{ alignSelf: 'stretch', gap: 10 }}>
              {step.redirectUri ? (
                <View style={{ gap: 5 }}>
                  <T size={13} muted>Redirect address to give {name}</T>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={{ flex: 1 }}><Code>{step.redirectUri}</Code></View>
                    <Btn compact title="Copy" onPress={() => void copy(step.redirectUri!, 'Address copied')} />
                  </View>
                </View>
              ) : null}
              <Field value={cid} onChangeText={setCid} placeholder="Client ID" accessibilityLabel="Client ID" />
              <Field value={csec} onChangeText={setCsec} secureTextEntry placeholder="Client secret, if it gave you one" accessibilityLabel="Client secret, if it gave you one" />
              <Btn kind="primary" title="Continue" disabled={!cid.trim()} loading={busy} onPress={() => void startAuth(step.again, cid.trim(), csec.trim())} />
            </View>
          ) : null}
          {step.phase === 'failed' ? <Btn kind="primary" title="Try again" onPress={() => void startAuth(step.again)} /> : null}
          {step.phase === 'done' ? <Btn kind="primary" title="Done" onPress={closeSignIn} />
            : <Btn compact kind="ghost" title="Cancel" onPress={closeSignIn} />}
        </SignInCard>
      ) : null}
      <Section
        footer={error ? <Note text={error} error /> : undefined}
        description={!mcpOn ? 'MCP is off, so no agent can use this server. Switch it on in Connections.' : undefined}
      >
        <Row
          title={name}
          icon={<ConnectionIcon id={app.id} name={name} size={26} />}
          description={state === 'live' ? `${health.toolCount} tool${health.toolCount === 1 ? '' : 's'} · ${hostOf(app)}` : hostOf(app)}
          control={pill ? <Pill label={pill} tone={chip.tone} /> : undefined}
        />
        {state === 'error' && health?.error ? (
          <Row title={plainError(health.error)} tone="danger">
            <Press onPress={() => { tap(); setRaw(!raw) }} accessibilityRole="button" accessibilityState={{ expanded: raw }}>
              <T size={12.5} weight={600} color={colors.accent}>{raw ? 'Hide details' : 'Details'}</T>
            </Press>
            {raw ? <T size={11.5} selectable color={colors.red} lineHeight={16} style={{ fontFamily: fonts.mono, marginTop: 6 }}>{health.error}</T> : null}
          </Row>
        ) : null}
        <Row title={remote ? 'Endpoint' : 'Command'} stacked control={<Code>{app.url || `${app.command || ''}${app.package ? ` ${app.package}` : ''}`}</Code>} />
        {app.envKeys?.length ? <Row title="Environment" stacked control={<Code>{app.envKeys.join(', ')}</Code>} /> : null}
        {app.headerKeys?.length ? <Row title="Headers" stacked control={<Code>{app.headerKeys.join(', ')}</Code>} /> : null}
      </Section>

      {/* While the card above is up it has the sign-in's controls. */}
      {remote && state !== 'off' && !step ? (
        <Section description="Every agent uses this one sign-in.">
          <Row title={state === 'signin' || state === 'checking' ? `Sign in to ${name}` : 'Sign in again'} onPress={() => void startAuth(state === 'live')} disabled={busy} tone="accent" />
          {state === 'live' ? <Row title="Sign out" onPress={() => void signOut()} disabled={busy} tone="danger" /> : null}
        </Section>
      ) : null}

      {app.id === 'google-calendar' ? <GoogleAccounts g={GOOGLE.calendar} /> : null}

      {state !== 'off' ? (
        <Section>
          <Row title="Recent checks" stacked><SourceRuns source={`mcp:${app.id}`} /></Row>
        </Section>
      ) : null}

      {/* An older bridge says nothing of it. */}
      {typeof app.onDemand === 'boolean' && state !== 'off' ? (
        <Section description={`Agents search ${name}’s tools instead of listing them all, so chats start lighter. For Claude Code on Full access.`}>
          <Row title="Load tools on demand" control={<Switch label="Load tools on demand" value={app.onDemand} disabled={busy} onChange={(v) => void changeOnDemand(v)} />} />
        </Section>
      ) : null}

      <Section description="Off keeps it here but hides it from every agent.">
        <Row title="On for every agent" control={<Switch label="On for every agent" value={!!app.enabled} disabled={busy} onChange={(v) => void toggle(v)} />} />
        <Row title="Remove this server" tone="danger" disabled={busy} onPress={() => void remove()} />
      </Section>
    </>
  )
}

// ---------------------------------------------------------------------------
// Google accounts (Calendar's, Gmail's or Drive's)
// ---------------------------------------------------------------------------

function GoogleDetail({ g }: { g: GoogleAccountsApi }) {
  return (
    <>
      <Stack.Screen options={{ title: g.name }} />
      <Section plain description={g.about}><View /></Section>
      <GoogleAccounts g={g} />
    </>
  )
}

/** The signed-in accounts: rename, disconnect, or add one through Google sign-in. */
function GoogleAccounts({ g }: { g: GoogleAccountsApi }) {
  const [info, setInfo] = useState<any>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [auth, setAuth] = useState<{ label: string; authUrl: string; alone: boolean } | null>(null)

  const load = useCallback(async () => {
    try { setInfo(await g.list()); setError('') } catch (e) { if (!(e instanceof AuthError)) setError(errorText(e)) }
  }, [g])
  useEffect(() => { void load() }, [load])

  // Back from Safari: take the account in once it is there.
  useEffect(() => {
    if (!auth) return
    const back = AppState.addEventListener('change', async (state) => {
      if (state !== 'active') return
      const next = await g.list().catch(() => null)
      if (next?.accounts?.some((a: any) => a.label === auth.label)) { success(); setInfo(next); setAuth(null) }
    })
    return () => back.remove()
  }, [auth, g])

  async function run(label: string, fn: () => Promise<any>) {
    setBusy(label); setError('')
    try { const r = await fn(); setInfo((i: any) => ({ ...i, ...r })) } catch (e) { if (!(e instanceof AuthError)) setError(errorText(e)) } finally { setBusy('') }
  }

  async function rename(label: string) {
    const to = await prompt('Rename account', { defaultValue: label })
    if (to && to !== label) void run(label, () => g.rename(label, to))
  }

  async function disconnect(label: string) {
    if (await confirm(`Disconnect “${label}”?`, { message: g.removes, confirmLabel: 'Disconnect' })) void run(label, () => g.remove(label))
  }

  /** Start Google's sign-in for a label; the walkthrough below finishes it. */
  async function begin(label: string, busyKey = '__add__') {
    setBusy(busyKey); setError('')
    try {
      const r: any = await g.start(label)
      setAuth({ label, authUrl: r.authUrl, alone: finishesAlone(r) })
    } catch (e) { if (!(e instanceof AuthError)) setError(errorText(e)) } finally { setBusy('') }
  }

  async function add() {
    const label = await prompt('Add a Google account', { message: 'A label for it, e.g. work.', placeholder: 'work' })
    if (label) await begin(label)
  }

  // The bridge refuses a label that is already connected, so the web's remedy
  // for a broken token, re-adding the account, is done whole: remove it, then
  // sign the same label in again.
  async function signInAgain(label: string) {
    const ok = await confirm(`Sign “${label}” in again?`, {
      message: 'Its broken sign-in is removed. Then you sign the same label back in with Google, below.',
      confirmLabel: 'Sign in again',
      destructive: false,
    })
    if (!ok) return
    setBusy(label); setError('')
    try {
      const r = await g.remove(label)
      setInfo((i: any) => ({ ...i, ...r }))
    } catch (e) {
      if (!(e instanceof AuthError)) setError(errorText(e))
      setBusy('')
      return
    }
    await begin(label, label)
  }

  if (!info) return <Section title="Accounts"><Loading error={error || undefined} /></Section>
  if (info.configured === false) {
    return <Notice tone="warn">No Google OAuth client yet. Set one up as for Calendar (docs/self-hosting.md), then come back.</Notice>
  }
  const accounts: any[] = info.accounts || []
  return (
    <>
      <Section
        title="Signed-in accounts"
        description="Tap an account to rename or disconnect it."
        footer={error ? <Note text={error} error /> : undefined}
      >
        {accounts.length ? accounts.map((a) => (
          <Row
            key={a.label}
            title={a.label}
            description={<T size={12.5} color={a.status === 'error' ? colors.red : colors.muted} numberOfLines={2}>{a.status === 'error' ? plainError(a.error) || 'Token error: add this account again' : a.email || 'resolving…'}</T>}
            disabled={busy === a.label}
            onPress={() => showMenu([
              // A broken token is fixed the web's way: sign the account in again.
              ...(a.status === 'error' ? [{ label: 'Sign in again', onPress: () => void signInAgain(a.label) }] : []),
              { label: 'Rename', onPress: () => void rename(a.label) },
              { label: 'Disconnect', destructive: true, onPress: () => void disconnect(a.label) },
            ], { title: a.email || a.label })}
            accessory={a.status === 'error' ? <Pill label="Token error" tone="error" /> : null}
          />
        )) : <Row title="No accounts yet" description="Add one below." />}
        <Row
          title={busy === '__add__' ? 'Opening…' : 'Add account'}
          tone="accent"
          icon={<Hi icon={PlusIcon} size={15} color={colors.accent} />}
          disabled={busy === '__add__'}
          onPress={() => void add()}
        />
      </Section>
      {auth ? (
        <SignInHelper key={auth.authUrl} id={g.id} name={g.name} kind={g.kind} target={auth.label} authUrl={auth.authUrl} alone={auth.alone} onDone={() => { setAuth(null); void load() }} onCancel={() => setAuth(null)} />
      ) : null}
    </>
  )
}

// ---------------------------------------------------------------------------
// WHOOP and Strava: Bushido holds the grants, so reconnecting happens there
// ---------------------------------------------------------------------------

const mi = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v).toLocaleString()} mi`)

function BushidoDetail({ which }: { which: 'whoop' | 'strava' }) {
  const [status, setStatus] = useState<any>(undefined)
  const [stats, setStats] = useState<any>(null)
  const [gear, setGear] = useState<any>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const name = which === 'whoop' ? 'WHOOP' : 'Strava'

  const load = useCallback(async () => {
    try { setStatus(await (which === 'whoop' ? getWhoopStatus() : getStravaStatus())) } catch { setStatus(null) }
  }, [which])
  useEffect(() => { void load() }, [load])
  const state = grantState(status)

  // Totals and gear are two live Strava reads, so only on this screen and only with a healthy grant.
  useEffect(() => {
    if (which !== 'strava' || state !== 'ready') return
    let alive = true
    getStravaStats().then((s) => { if (alive) setStats(s) }).catch((e) => { if (alive) setStats({ error: errorText(e) }) })
    getStravaGear().then((g) => { if (alive) setGear(g) }).catch(() => {})
    return () => { alive = false }
  }, [which, state, status?.connectedAt])

  async function sync(full: boolean) {
    setBusy(full ? 'full' : 'sync')
    try {
      const r: any = await syncStrava({ full })
      pushSuccess(`${r.added} new, ${r.updated} refreshed · ${r.count} activities cached${r.complete ? '' : ' (more history remains; run again)'}`)
    } catch (e) { pushError(errorText(e)) } finally { setBusy(null); void load() }
  }

  if (status === undefined) return <Loading />
  if (status === null) return <Loading error={`Could not read ${name}’s status.`} />
  const rl = status.rateLimit?.read || status.rateLimit?.overall
  return (
    <>
      <Stack.Screen options={{ title: name }} />
      <Section
        title="Status"
        description={which === 'whoop'
          ? 'Fills the sleep habit each morning with last night’s sleep and recovery. Bushido holds the grant: connect, reconnect or disconnect it there (docs/whoop-sleep-ingest.md).'
          : 'Every ride, run and walk, plus each bike’s odometer, for agents (strava__*). Bushido holds the grant: connect, reconnect or disconnect it there (docs/strava.md).'}
      >
        <Row
          title={name}
          description={status.athlete?.name || undefined}
          control={state === 'ready' ? undefined : <Pill label={GRANT_LABEL[state]} tone={state === 'unconfigured' ? undefined : GRANT_TONE[state]} />}
        />
        {state !== 'ready' ? (
          <Row
            title={status.detail || GRANT_LABEL[state]}
            description={status.lastError && state === 'needs-reauth' ? plainError(status.lastError) : undefined}
            tone={GRANT_TONE[state] === 'error' ? 'danger' : undefined}
          />
        ) : null}
        {status.connectedAt ? (
          <Row
            title="Grant last written"
            description={[
              new Date(status.connectedAt).toLocaleString(),
              status.cache ? (status.cache.count ? `${status.cache.count.toLocaleString()} activities cached${status.cache.complete ? '' : ' (history incomplete)'}` : 'nothing cached yet') : '',
              rl ? `API budget ${rl.usage15}/${rl.limit15} this quarter-hour, ${rl.usageDay}/${rl.limitDay} today` : '',
            ].filter(Boolean).join(' · ')}
          />
        ) : null}
        {status.scopes?.length || status.missingScopes?.length ? (
          <Row
            title="Access"
            stacked
            description={[
              status.scopes?.length ? `Granted: ${status.scopes.join(', ')}` : '',
              status.missingScopes?.length ? `Not granted (reconnect in Bushido to add): ${status.missingScopes.join(', ')}` : '',
            ].filter(Boolean).join('. ')}
          />
        ) : null}
      </Section>

      {which === 'strava' && state === 'ready' && stats ? (
        <Section title="Totals" description={stats.error ? `Totals unavailable: ${plainError(stats.error)}` : 'Strava’s own totals.'}>
          {!stats.error ? (['ride', 'run', 'swim'] as const).filter((k) => k !== 'swim' || stats.swim?.all?.count).map((k) => (
            <Row
              key={k}
              title={k === 'ride' ? 'Rides' : k === 'run' ? 'Runs' : 'Swims'}
              description={`${mi(stats[k]?.recent?.distanceMi)} in 4 weeks · ${mi(stats[k]?.ytd?.distanceMi)} this year · ${mi(stats[k]?.all?.distanceMi)} all time`}
            />
          )) : null}
          {(gear?.bikes || []).map((b: any) => (
            <Row key={b.id} title={b.name || b.id} description={`${mi(b.distanceMi)}${b.primary ? ' · primary' : ''}${b.retired ? ' · retired' : ''}`} />
          ))}
        </Section>
      ) : null}

      <Section>
        {status.bushidoUrl ? (
          <Row
            title={state === 'ready' ? 'Open Bushido' : 'Connect in Bushido'}
            description={`Profile → Settings → Connect ${name}`}
            tone="accent"
            onPress={() => { void WebBrowser.openBrowserAsync(status.bushidoUrl).then(() => load()) }}
          />
        ) : null}
        {which === 'strava' && state === 'ready' ? (
          <>
            <Row title={busy === 'sync' ? 'Syncing…' : 'Sync now'} description="New and recently edited activities." disabled={busy !== null} onPress={() => void sync(false)} />
            <Row
              title={busy === 'full' ? 'Syncing…' : status.cache?.complete ? 'Re-read history' : 'Sync history'}
              description="Walks back through your whole history, a few hundred activities a run."
              disabled={busy !== null}
              onPress={() => void sync(true)}
            />
          </>
        ) : null}
        <Row title="Refresh status" onPress={() => void load()} />
      </Section>
    </>
  )
}
