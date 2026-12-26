// Pieces the Connections pane and its detail screens share (web McpSettingsView.tsx,
// WhoopConnection.tsx, StravaConnection.tsx): the connection marks, the Google
// account APIs, Bushido's grant states, and finishing an OAuth sign-in from the phone.
import React, { useEffect, useState } from 'react'
import { Linking, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { Image } from 'expo-image'
import * as Clipboard from 'expo-clipboard'
import {
  getCalendarAccounts, renameCalendarAccount, removeCalendarAccount, startCalendarAccountAuth,
  getGmailAccounts, renameGmailAccount, removeGmailAccount, startGmailAccountAuth,
  getDriveAccounts, renameDriveAccount, removeDriveAccount, startDriveAccountAuth,
  authHeaders, finishSignIn, type SignInKind,
} from '../../../lib/api'
import { bridgeFetch } from '../../../lib/connection'
import { uploadUrl } from '../../../lib/chat/api'
import { THREAD_ICONS } from '../../../lib/chat/threadIcons.gen'
import { useConnectionIcon } from '../../../lib/connections/icons'
import { letterHue, markInk } from '../../../lib/connections/ink'
import { MARKS } from '../../../lib/connections/marks.gen'
import { displayName } from '../../../lib/connections/names'
import { finishPasted } from '../../../lib/connections/callback'
import { PASTE_LABEL, signInCopy, type SignInPhase } from '../../../lib/connections/signin'
import type { ServerState } from '../../../lib/connections/state'
import { getSourceRuns, since, type SourceRun } from '../../../lib/sources/health'
import { plainError } from '../../../lib/sources/plainError'
import { Hi, CheckIcon, ChevronDownIcon, ExclamationTriangleIcon, type IconType } from '../../../lib/icons'
import { colors } from '../../../theme'
import { T } from '../../../ui/Text'
import { Btn } from '../../../ui/kit'
import { success } from '../../../ui/haptics'
import { Field, Group, Note, copy } from '../ui'

// ---------------------------------------------------------------------------
// Marks
// ---------------------------------------------------------------------------

// The web's bundled full-colour logos. The rest are brand marks (lib/connections/marks.gen.ts),
// and a connection with neither gets its first letter on a colour of its own.
const LOGOS: Record<string, number> = {
  'google-calendar': require('../../../../assets/images/connection-icons/google-calendar.png'),
  plaud: require('../../../../assets/images/connection-icons/plaud.png'),
  slack: require('../../../../assets/images/connection-icons/slack.png'),
  canva: require('../../../../assets/images/connection-icons/canva.png'),
}

export function ConnectionIcon({ id, name, size = 30, icon, color }: { id: string; name?: string; size?: number; icon?: IconType; color?: string }) {
  // The owner's pick from the dashboard (a chat icon, a picture or a site's icon)
  // wins over the logo; rows that pass their own glyph are Totem's, not a connection's.
  const pick = useConnectionIcon(id)
  const picked = icon ? undefined : pick
  const pickedIcon = !picked?.imageUrl && picked?.icon ? THREAD_ICONS[picked.icon] : undefined
  const logo = LOGOS[id]
  const box = { width: size, height: size, borderRadius: Math.round(size * 0.24) }
  if (picked?.image && picked.imageUrl) {
    return (
      <View style={[box, { alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' }]}>
        <Image source={{ uri: uploadUrl(picked.image, { url: picked.imageUrl }), headers: authHeaders() }} style={{ width: Math.round(size * 0.7), height: Math.round(size * 0.7) }} contentFit="contain" accessibilityIgnoresInvertColors />
      </View>
    )
  }
  if (logo && !pickedIcon) return <Image source={logo} style={[box, { backgroundColor: '#fff' }]} accessibilityIgnoresInvertColors />
  const glyph = icon || pickedIcon
  const mark = glyph ? undefined : MARKS[id]
  if (mark) {
    const inner = Math.round(size * 0.66)
    return (
      <View style={[box, { alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' }]}>
        <Svg width={inner} height={inner} viewBox="0 0 24 24"><Path d={mark.path} fill={markInk(mark.hex)} /></Svg>
      </View>
    )
  }
  return (
    <View style={[box, { alignItems: 'center', justifyContent: 'center', backgroundColor: color || `hsl(${letterHue(id)}, 55%, 45%)` }]}>
      {glyph ? <Hi icon={glyph} size={Math.round(size * 0.56)} color="#fff" />
        : <T size={Math.round(size * 0.46)} weight={700} color="#fff">{displayName(name, id).slice(0, 1).toUpperCase() || '?'}</T>}
    </View>
  )
}

export const errorText = (e: any) => e?.message || String(e)

// ---------------------------------------------------------------------------
// Google accounts (Calendar, Gmail and Drive each keep their own token store)
// ---------------------------------------------------------------------------

export interface GoogleAccountsApi {
  id: string
  name: string
  summary: string
  about: string
  list: () => Promise<any>
  rename: (from: string, to: string) => Promise<any>
  remove: (label: string) => Promise<any>
  start: (label: string) => Promise<any>
  kind: SignInKind
  /** What stops working when an account is disconnected, for the confirm. */
  removes: string
}

export const GOOGLE: Record<'gmail' | 'drive' | 'calendar', GoogleAccountsApi> = {
  gmail: {
    id: 'gmail', name: 'Gmail', summary: 'Search, read, label and draft. Never sends.',
    about: 'Agents get gmail__* tools for every account here. An email they write waits in your Inbox for you to send. The same sign-in adds the account’s calendar. Uses Calendar’s Google OAuth client with the Gmail API enabled (docs/gmail.md).',
    list: getGmailAccounts, rename: renameGmailAccount, remove: removeGmailAccount, start: startGmailAccountAuth, kind: 'gmail',
    removes: 'Agents lose access to its mail, and Totem asks Google to revoke the grant.',
  },
  drive: {
    id: 'google-drive', name: 'Google Drive', summary: 'Find, read and organise files. Edit Sheets and Docs.',
    about: 'Agents get drive__* tools for every account here, shared drives included. They cannot share a file or delete one for good. Uses Calendar’s Google OAuth client with the Drive, Sheets and Docs APIs enabled (docs/drive.md).',
    list: getDriveAccounts, rename: renameDriveAccount, remove: removeDriveAccount, start: startDriveAccountAuth, kind: 'drive',
    removes: 'Agents lose access to its files, and Totem asks Google to revoke the grant.',
  },
  calendar: {
    id: 'google-calendar', name: 'Google Calendar', summary: 'The calendars on Overview and in Calendar.',
    about: 'Each account’s calendars sync into Totem. Gmail’s sign-in adds an account’s calendar too.',
    list: getCalendarAccounts, rename: renameCalendarAccount, remove: removeCalendarAccount, start: startCalendarAccountAuth, kind: 'calendar',
    removes: 'Its calendar stops syncing here.',
  },
}

// ---------------------------------------------------------------------------
// WHOOP and Strava: Bushido holds both grants (whoop/remote.mjs, strava/remote.mjs)
// ---------------------------------------------------------------------------

export const GRANT_TONE: Record<string, 'ok' | 'warn' | 'error'> = {
  ready: 'ok', 'missing-scopes': 'warn', 'needs-reauth': 'error', disconnected: 'warn', unconfigured: 'error', unreachable: 'error',
}
export const GRANT_LABEL: Record<string, string> = {
  ready: 'Connected', 'missing-scopes': 'Needs more access', 'needs-reauth': 'Reconnect needed', disconnected: 'Not connected', unconfigured: 'Not set up', unreachable: 'Bushido unreachable',
}
/** Grant states that need the owner to act, in Bushido. */
export const GRANT_PROBLEMS = new Set(['needs-reauth', 'unreachable', 'missing-scopes'])

export function grantState(s: any): string {
  if (!s) return 'disconnected'
  if (s.state) return s.state
  if (!s.configured) return 'unconfigured'
  if (!s.connected) return 'disconnected'
  if (s.needsReauth) return 'needs-reauth'
  if (s.missingScopes?.length) return 'missing-scopes'
  return 'ready'
}

// ---------------------------------------------------------------------------
// Finishing an OAuth sign-in from the phone
// ---------------------------------------------------------------------------

/** Finish a sign-in from a pasted address. `id` is the server, or the Google account's label. */
export const finishCallback = (pasted: string, kind: SignInKind, id: string) => finishPasted(pasted, {
  ask: () => finishSignIn(kind, id, pasted),
  load: async (path) => { const r = await bridgeFetch(path); return { ok: r.ok, status: r.status, html: await r.text().catch(() => '') } },
})

/**
 * One step of a sign-in: whose it is, what it says, and its controls. Its logo wears
 * a mark once the sign-in has worked or failed.
 */
export function SignInCard({ id, name, phase, title, body, children }: {
  id?: string
  name?: string
  phase: SignInPhase
  title: string
  body: string
  children?: React.ReactNode
}) {
  const badge = phase === 'done' ? { icon: CheckIcon, color: colors.green } : phase === 'failed' ? { icon: ExclamationTriangleIcon, color: colors.red } : null
  return (
    <Group style={{ marginBottom: 22 }}>
      <View style={{ alignItems: 'center', gap: 14, paddingHorizontal: 18, paddingTop: 24, paddingBottom: 20 }}>
        {id ? (
          <View>
            <ConnectionIcon id={id} name={name} size={56} />
            {badge ? (
              <View style={{ position: 'absolute', right: -7, bottom: -7, width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: badge.color, borderWidth: 2, borderColor: colors.bg2 }}>
                <Hi icon={badge.icon} size={13} color="#06121f" strokeWidth={2.4} />
              </View>
            ) : null}
          </View>
        ) : null}
        <View style={{ alignItems: 'center', gap: 5 }} accessible accessibilityLiveRegion="polite" accessibilityLabel={`${title}. ${body}`}>
          <T size={18} weight={600} style={{ textAlign: 'center' }}>{title}</T>
          <T size={14} muted lineHeight={20} style={{ textAlign: 'center' }}>{body}</T>
        </View>
        {children}
      </View>
    </Group>
  )
}

/**
 * The waiting step: open the provider's page in Safari and approve. A sign-in that ends
 * on Totem's public address finishes by itself (`alone`); for the rest the address Safari
 * cannot open is pasted back. `onDone` refreshes the caller.
 */
export function SignInHelper({ id, name, kind, target, authUrl, alone, onWithout, onDone, onCancel }: {
  id?: string
  name?: string
  kind: SignInKind
  /** What the sign-in is for: the server, or the Google account's label. */
  target: string
  authUrl: string
  alone: boolean
  /** Start again without the public address, for a service that refused it on its own page. */
  onWithout?: () => void
  onDone: () => void
  onCancel?: () => void
}) {
  const [pasted, setPasted] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [open, setOpen] = useState(!alone)
  const { title, body } = signInCopy({ phase: 'waiting', name: name || 'your account', phone: true, paste: !alone })

  async function finish(text = pasted) {
    setBusy(true)
    setProblem('')
    const r = await finishCallback(text, kind, target)
    setBusy(false)
    if (r.ok) { success(); setPasted(''); onDone() } else setProblem(r.message)
  }

  async function pasteAndFinish() {
    const text = await Clipboard.getStringAsync().catch(() => '')
    setPasted(text)
    void finish(text)
  }

  return (
    <SignInCard id={id} name={name} phase="waiting" title={title} body={body}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
        <Btn kind="primary" title="Open in Safari" onPress={() => { void Linking.openURL(authUrl) }} />
        <Btn title="Copy link" onPress={() => void copy(authUrl, 'Link copied')} />
      </View>
      {alone ? (
        <Btn compact kind="ghost" title="The last page didn’t open?" icon={ChevronDownIcon} onPress={() => setOpen(!open)} />
      ) : null}
      {open ? <View style={{ alignSelf: 'stretch', gap: 6, marginTop: 4 }}>
        <T size={13} muted>{PASTE_LABEL}</T>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Field
            style={{ flex: 1, minWidth: 0 }}
            value={pasted}
            onChangeText={setPasted}
            placeholder={alone ? 'https://…' : 'http://localhost…'}
            keyboardType="url"
            accessibilityLabel="The address Safari could not open"
            returnKeyType="go"
            onSubmitEditing={() => { if (pasted.trim()) void finish() }}
          />
          {pasted.trim()
            ? <Btn title="Finish" loading={busy} onPress={() => void finish()} />
            : <Btn title="Paste" loading={busy} onPress={() => void pasteAndFinish()} />}
        </View>
        <Note text={problem} error style={{ paddingHorizontal: 0 }} />
        {onWithout ? (
          <>
            <T size={13} muted>Did {name} refuse Totem’s address instead?</T>
            <Btn compact title="Sign in without it" onPress={onWithout} />
          </>
        ) : null}
      </View> : null}
      {onCancel ? <Btn compact kind="ghost" title="Cancel" onPress={onCancel} /> : null}
    </SignInCard>
  )
}

/** A dot in a state's colour, for source and server rows. */
export function Dot({ color, dim }: { color: string; dim?: boolean }) {
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color, opacity: dim ? 0.55 : 1 }} />
}

// ---------------------------------------------------------------------------
// The pane's pieces its screens reuse
// ---------------------------------------------------------------------------

/** One source's newest runs, loaded when shown. Also used by a server's screen (`mcp:<id>`). */
export function SourceRuns({ source }: { source: string }) {
  const [runs, setRuns] = useState<SourceRun[] | null>(null)
  useEffect(() => {
    let alive = true
    getSourceRuns(source, 10).then((r) => { if (alive) setRuns(r.runs) }).catch(() => { if (alive) setRuns([]) })
    return () => { alive = false }
  }, [source])
  if (runs === null) return <T size={12.5} muted>Loading recent checks…</T>
  if (!runs.length) return <T size={12.5} muted>No checks in the log yet.</T>
  return (
    <View style={{ gap: 5 }} accessibilityLabel="Recent checks">
      {runs.map((r, i) => (
        <View key={`${r.finishedAt}-${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Dot color={r.ok ? colors.green : colors.red} />
          <T size={12.5} muted style={{ width: 64 }}>{since(r.finishedAt)}</T>
          <T size={12.5} style={{ flex: 1 }} numberOfLines={2}>{r.ok ? (r.rows != null ? `${r.rows} rows` : 'OK') : plainError(r.error)}</T>
        </View>
      ))}
    </View>
  )
}

/** Installed servers (catalog entries merged in) apart from the catalog apps not added yet. */
export function splitCatalog(catalog: any, data: any) {
  const connections: any[] = data?.connections || []
  const byId = Object.fromEntries(connections.map((c) => [c.id, c]))
  const installed: any[] = []
  const available: any[] = []
  for (const entry of (catalog?.catalog || [])) {
    const conn = byId[entry.id]
    if (conn) installed.push({ ...entry, ...conn, enabled: conn.enabled !== false, custom: false })
    else available.push(entry)
  }
  const ids = new Set((catalog?.catalog || []).map((c: any) => c.id))
  for (const conn of connections) {
    if (!ids.has(conn.id)) installed.push({ ...conn, enabled: conn.enabled !== false, custom: true, category: conn.category || 'Custom' })
  }
  return { installed, available }
}

/** The pill a server's row wears. A working one wears none. */
export const STATE_CHIP: Record<ServerState, { label: string; tone?: 'warn' | 'error' }> = {
  signin: { label: 'Needs sign-in', tone: 'warn' },
  error: { label: 'Not working', tone: 'error' },
  checking: { label: 'Not checked' },
  live: { label: '' },
  off: { label: 'Off' },
}
