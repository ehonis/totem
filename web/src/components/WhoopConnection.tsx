import React, { useCallback, useEffect, useState } from 'react'
import { Hi, ChevronDownIcon, HeartIcon, ArrowPathIcon, ExclamationTriangleIcon, CheckCircleIcon } from '../icons'
import { getWhoopStatus, AuthError } from '../api'

// The WHOOP connection, in one place so every surface tells the same story.
//
// The bug this exists to prevent: "connected" used to mean nothing more than "a
// refresh token is on disk". WHOOP rotates that token on every exchange and kills
// the old pair immediately, so when a rotation response is lost — a gateway 502 in
// front of WHOOP is the observed case — the stored token is dead but `connected`
// stays `true` forever. The Habits tab therefore hid its Connect button and
// offered a Sync that could only fail, with no way to reconnect from the UI.
//
// So: the way to reconnect is always shown, never conditional on a health check
// that can be wrong. The server's `state` drives the wording, not the link's
// existence.
//
// The grant is Bushido's (since 2026-10-14): Totem reads the owner's WHOOP from
// there (whoop/remote.ts), so connecting happens in Bushido and these surfaces
// link to it rather than offering it.

export interface WhoopStatus {
  configured: boolean
  connected: boolean
  needsReauth?: boolean
  state?: 'unconfigured' | 'disconnected' | 'needs-reauth' | 'missing-scopes' | 'ready' | 'unreachable'
  source?: 'bushido'
  bushidoUrl?: string | null
  detail?: string
  lastError?: string | null
  lastErrorAt?: string | null
  scopes?: string[]
  missingScopes?: string[]
  connectedAt?: string | null
  valueField?: string
}

/** Poll-free WHOOP status with a manual `reload`. Shared by Habits and Connections. */
export function useWhoopStatus(enabled = true) {
  const [status, setStatus] = useState<WhoopStatus | null>(null)

  const reload = useCallback(async () => {
    if (!enabled) return
    try { setStatus(await getWhoopStatus()) }
    catch (e) { if (!(e instanceof AuthError)) setStatus(null) }
  }, [enabled])

  useEffect(() => { reload() }, [reload])
  // A reconnect finishes in Bushido, in another tab, so re-check when this one is focused
  // again rather than making the user reload to see it worked.
  useEffect(() => {
    if (!enabled) return
    const onFocus = () => reload()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [enabled, reload])

  return { status, reload }
}

const TONE: Record<string, 'ok' | 'warn' | 'bad'> = {
  ready: 'ok',
  'missing-scopes': 'warn',
  'needs-reauth': 'bad',
  disconnected: 'warn',
  unconfigured: 'bad',
  unreachable: 'bad',
}

const LABEL: Record<string, string> = {
  ready: 'Connected',
  'missing-scopes': 'Needs more access',
  'needs-reauth': 'Reconnect needed',
  disconnected: 'Not connected',
  unconfigured: 'Not set up',
  unreachable: 'Bushido unreachable',
}

function stateOf(status: WhoopStatus | null): string {
  if (!status) return 'disconnected'
  if (status.state) return status.state
  // Older bridge without the `state` field — derive the same thing.
  if (!status.configured) return 'unconfigured'
  if (!status.connected) return 'disconnected'
  if (status.needsReauth) return 'needs-reauth'
  if (status.missingScopes?.length) return 'missing-scopes'
  return 'ready'
}

/**
 * Where WHOOP is connected: a link to Bushido, which holds the grant.
 *
 * Shown whenever Bushido's address is known, including when the status says
 * everything is fine: a token can be dead while Bushido still believes it isn't,
 * and that is precisely when you need the way there.
 */
export function WhoopBushidoLink({
  status,
  className = 'btn compact',
}: {
  status: WhoopStatus | null
  className?: string
}) {
  const state = stateOf(status)
  if (!status?.bushidoUrl) return null
  return (
    <a
      className={`${className} ${state === 'ready' ? 'ghost' : 'primary'}`}
      href={status.bushidoUrl}
      target="_blank"
      rel="noopener noreferrer"
      title="WHOOP is connected in Bushido: profile → Settings → Connect WHOOP"
    >
      {state === 'ready' ? 'Open Bushido' : 'Connect in Bushido'}
    </a>
  )
}

/** The one-line health note. Rendered wherever the sync can be triggered. */
export function WhoopStatusNote({ status }: { status: WhoopStatus | null }) {
  const state = stateOf(status)
  if (state === 'ready') return null
  const tone = TONE[state]
  return (
    <div className={`whoop-note ${tone}`}>
      <Hi icon={ExclamationTriangleIcon} size={13} />
      <span>
        {status?.detail || LABEL[state]}
        {status?.lastError && state === 'needs-reauth' ? <> <span className="muted">({status.lastError})</span></> : null}
      </span>
    </div>
  )
}

/** Grant states (WHOOP's and Strava's) that need the owner to act, in Bushido. */
export const GRANT_PROBLEMS = new Set(['needs-reauth', 'unreachable', 'missing-scopes'])

/**
 * The Connections-tab row, under Accounts beside Strava. WHOOP is neither an MCP app
 * nor a keyless data source. "Not set up" is a neutral chip here (WHOOP is optional),
 * though Habits' note keeps it red: there the sleep sync cannot run.
 */
export function WhoopConnectionRow({ onProblem, reloadKey = 0 }: { onProblem?: (name: string, problem: boolean) => void; reloadKey?: number }) {
  const { status, reload } = useWhoopStatus(true)
  const [expanded, setExpanded] = useState(false)
  const state = stateOf(status)
  const tone = state === 'unconfigured' ? '' : TONE[state] === 'ok' ? 'on' : TONE[state]
  useEffect(() => { if (status) onProblem?.('WHOOP', GRANT_PROBLEMS.has(state)) }, [status, state, onProblem])
  useEffect(() => { if (reloadKey) reload() }, [reloadKey]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!status) return null

  return (
    <section className={`app-row ${expanded ? 'open' : ''} ${state === 'unconfigured' || state === 'disconnected' ? 'disabled' : ''}`}>
      <button className="app-row-head" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
        <span className="connection-icon fallback" style={{ width: 30, height: 30, background: '#d4204c', color: '#fff' }}>
          <Hi icon={HeartIcon} size={17} />
        </span>
        <span className="app-row-title">
          <strong>WHOOP</strong>
          <span>Sleep, workouts and recovery · through Bushido</span>
        </span>
        <span className="app-row-status">
          {state !== 'ready' && <span className={`app-row-chip ${tone}`}>{LABEL[state]}</span>}
        </span>
        <Hi icon={ChevronDownIcon} size={16} className={`app-row-caret ${expanded ? 'up' : ''}`} />
      </button>

      {expanded && (
        <div className="app-row-body">
          <p className="app-row-desc">
            Fills the sleep habit each morning with last night's sleep and recovery. Bushido holds the grant: connect,
            reconnect or disconnect it there (<code>docs/whoop-sleep-ingest.md</code>).
          </p>

          <WhoopStatusNote status={status} />

          {status.connectedAt && (
            <p className="app-row-desc muted">
              Grant last written {new Date(status.connectedAt).toLocaleString()}.
            </p>
          )}

          {status.scopes?.length ? (
            <div className="whoop-scopes">
              {status.scopes.map((s) => (
                <span key={s} className="skill-var-chip used" title="Granted">
                  <Hi icon={CheckCircleIcon} size={11} /> {s}
                </span>
              ))}
              {status.missingScopes?.map((s) => (
                <span key={s} className="skill-var-chip" title="Not granted — reconnect in Bushido to add it">{s}</span>
              ))}
            </div>
          ) : null}

          <div className="app-row-controls">
            <WhoopBushidoLink status={status} />
            <button className="btn compact ghost" onClick={reload} title="Ask Bushido for the grant's state again">
              <Hi icon={ArrowPathIcon} size={13} /> Refresh status
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
