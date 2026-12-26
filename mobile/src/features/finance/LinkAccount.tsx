import { delayedReading, needsAttention, updatedAgo } from '../../lib/finance/cashflow'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Linking, View } from 'react-native'
import { useIsFocused } from 'expo-router'
import { ApiError } from '../../lib/api'
import { useHasApprovalCode } from '../../lib/approvalCode'
import { archiveLogin, finishLink, startLink } from '../../lib/finance/api'
import type { FinanceStatus, LinkKind } from '../../lib/finance/types'
import { originOf } from '../../lib/links'
import { pushError, pushSuccess } from '../../lib/toast'
import { navigateTo } from '../../shell/nav'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Btn } from '../../ui/kit'
import { Select } from '../settings/ui'

const KINDS = [
  { value: 'bank', label: 'Bank' },
  { value: 'card', label: 'Credit card' },
  { value: 'investment', label: 'Investment or HSA' },
  { value: 'loan', label: 'Loan' },
]

export function syncTime(iso: string | null, label = 'Updated') {
  if (!iso) return 'Never synced'
  if (!Number.isFinite(Date.parse(iso))) return 'Date unavailable'
  return `${label} ${new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })}`
}

// Hosted Link runs in the system browser. Resume when the owner comes back.
export function useHostedLink(reload: () => void) {
  const [opening, setOpening] = useState(false)
  const [session, setSession] = useState<{ id: string; url: string } | null>(null)
  const id = session?.id
  const active = useIsFocused()
  const inFlight = useRef(false)

  const open = useCallback(async (target: { kind: LinkKind } | { institutionId: string }) => {
    if (inFlight.current || id) return
    inFlight.current = true
    setOpening(true)
    try {
      const link = await startLink(target)
      if (!link.id || originOf(link.url) !== 'https://secure.plaid.com') throw new Error()
      setSession(link)
      await Linking.openURL(link.url)
    } catch (err) {
      // Linking errors can include the full hosted URL.
      pushError(err instanceof ApiError ? err.message : 'Could not open Plaid. Try again.')
    } finally {
      setOpening(false)
      inFlight.current = false
    }
  }, [id])

  const archive = async (institutionId: string, archived: boolean) => {
    setOpening(true)
    try {
      await archiveLogin(institutionId, archived)
      reload()
    } catch (err) {
      pushError(err instanceof ApiError ? err.message : 'Could not update this connection.')
    } finally {
      setOpening(false)
    }
  }

  useEffect(() => {
    if (!id || !active) return
    let stopped = false
    let checking = false
    let failures = 0
    let timer: ReturnType<typeof setTimeout>
    const check = async () => {
      if (checking || AppState.currentState !== 'active') return
      clearTimeout(timer)
      checking = true
      try {
        const result = await finishLink(id)
        if (stopped) return
        failures = 0
        if (result.pending === true) {
          timer = setTimeout(check, 4000)
          return
        }
        if (result.pending !== false) throw new Error()
        setSession(null)
        pushSuccess('Account linked.')
        reload()
      } catch (err) {
        if (stopped) return
        if ((!(err instanceof ApiError) || err.status >= 500) && ++failures <= 3) {
          timer = setTimeout(check, 4000)
          return
        }
        setSession(null)
        reload()
        pushError(err instanceof ApiError ? err.message : 'Could not confirm the link. Check your accounts before linking again.')
      } finally {
        checking = false
      }
    }
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') void check() })
    timer = setTimeout(check, 4000)
    return () => {
      stopped = true
      sub.remove()
      clearTimeout(timer)
    }
  }, [id, active, reload])

  const resume = () => session && Linking.openURL(session.url).catch(() => pushError('Could not open Plaid.'))
  return { open, opening, pending: !!id, busy: opening || !!id, stop: () => setSession(null), resume, archive }
}

export function LinkAccount({ status, link }: { status: FinanceStatus; link: ReturnType<typeof useHostedLink> }) {
  const [kind, setKind] = useState<LinkKind>('bank')
  const hasCode = useHasApprovalCode()
  const production = status.environment === 'production'
  return (
    <View style={{ gap: 8 }}>
      {status.institutions.map((i) => (
        <View key={i.id} style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <View style={{ flex: 1 }}>
            <T weight={500}>{i.name}</T>
            <T size={13} muted>{i.balanceAsOf ? updatedAgo(i.balanceAsOf) ?? syncTime(i.balanceAsOf) : syncTime(i.lastSync, 'Synced')}</T>
            {needsAttention(i) ? <T size={13} color={colors.amber}>{i.error || delayedReading}</T> : null}
          </View>
          {hasCode ? (
            <View style={{ gap: 4 }}>
              <Btn compact title="Relink" disabled={link.busy} onPress={() => link.open({ institutionId: i.id })} />
              <Btn compact title="Archive" disabled={link.busy} onPress={() => link.archive(i.id, true)} />
            </View>
          ) : null}
        </View>
      ))}
      {status.archived?.map(i => (
        <View key={i.id} style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <T style={{ flex: 1 }}>{i.name} · Archived</T>
          {hasCode ? <Btn compact title="Restore" disabled={link.busy} onPress={() => link.archive(i.id, false)} /> : null}
        </View>
      ))}
      {hasCode && status.itemsUsed > 0 ? <T muted size={13}>Archive pauses sync and excludes this login from Money. You can restore it here.</T> : null}
      {production ? (
        <T muted size={13}>{`Plaid Trial · ${status.itemsUsed} of 10 lifetime links used here. Paid plans can incur charges. Use Relink to repair a connection.`}</T>
      ) : <T muted size={13}>Plaid Sandbox · Test data only</T>}
      {!hasCode ? (
        <Btn title="Set up approval code" onPress={() => navigateTo({ tab: 'settings', sub: 'security', hash: 'approval-code' })} />
      ) : link.pending ? (
        <>
          <T size={14}>Waiting for Plaid. Finish signing in, then return here.</T>
          <Btn compact title="Continue to Plaid" onPress={link.resume} />
          <Btn compact title="Stop waiting" onPress={link.stop} />
        </>
      ) : production && status.itemsUsed >= 10 ? <T size={13}>All 10 links are in use.</T> : (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <Select label="Account type" value={kind} options={KINDS} disabled={link.busy} onChange={(v) => setKind(v as LinkKind)} />
          <Btn compact kind="primary" title="Link account" onPress={() => link.open({ kind })} loading={link.opening} />
        </View>
      )}
    </View>
  )
}
