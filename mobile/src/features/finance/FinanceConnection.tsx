import React, { useEffect, useState } from 'react'
import { Linking, View } from 'react-native'
import { useIsFocused } from 'expo-router'
import { ApiError } from '../../lib/api'
import { useHasApprovalCode } from '../../lib/approvalCode'
import { getFinanceStatus, saveFinance } from '../../lib/finance/api'
import { needsAttention } from '../../lib/finance/cashflow'
import type { Environment, FinanceStatus } from '../../lib/finance/types'
import { ChevronDownIcon, Hi } from '../../lib/icons'
import { NAV_ICONS } from '../../lib/navIcons'
import { pushError, pushSuccess } from '../../lib/toast'
import { navigateTo } from '../../shell/nav'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, Segmented } from '../../ui/kit'
import { Field, Notice, Row } from '../settings/ui'
import { LinkAccount, useHostedLink } from './LinkAccount'
import { useFinance } from './useFinance'

function Credentials({ status, saved }: { status: FinanceStatus; saved: () => void }) {
  const [environment, setEnvironment] = useState(status.environment)
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const linked = status.itemsUsed > 0

  async function save() {
    setBusy(true)
    try {
      const result = await saveFinance({ clientId: clientId.trim(), secret: secret.trim(), environment })
      if (!result.configured) throw new Error()
      setClientId('')
      setSecret('')
      pushSuccess('Plaid settings saved.')
      saved()
    } catch (e) {
      pushError(e instanceof ApiError ? e.message : 'Could not save Plaid settings. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <T size={13}>
        Get your API keys from the{' '}
        <T size={13} color={colors.accent} accessibilityRole="link" onPress={() => Linking.openURL('https://dashboard.plaid.com/developers/keys').catch(() => pushError('Could not open the Plaid dashboard.'))}>Plaid dashboard</T>.
        {linked ? '' : ' For live accounts, use Production on the free trial. Paid plans may incur charges.'}
      </T>
      {linked ? <T size={13} muted>Use the same client ID and a new secret for {status.environment}.</T> : (
        <Segmented<Environment>
          options={[{ label: 'Sandbox', value: 'sandbox' }, { label: 'Production', value: 'production' }]}
          value={environment} onChange={setEnvironment}
        />
      )}
      <Field accessibilityLabel="Plaid client ID" placeholder="Plaid client ID" editable={!busy} secureTextEntry autoComplete="off" value={clientId} onChangeText={setClientId} />
      <Field accessibilityLabel="Plaid secret" placeholder="Plaid secret" editable={!busy} secureTextEntry autoComplete="off" value={secret} onChangeText={setSecret} />
      <Btn title="Save keys" loading={busy} disabled={!clientId.trim() || !secret.trim()} onPress={save} />
    </View>
  )
}

export function FinanceConnection({ reloadKey, onProblem }: { reloadKey: number; onProblem: (name: string, problem: boolean) => void }) {
  const { data, error, reload } = useFinance(getFinanceStatus, reloadKey)
  const link = useHostedLink(reload)
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const focused = useIsFocused()
  const hasCode = useHasApprovalCode()
  const stale = !!error || !!data?.institutions.some(needsAttention)
  useEffect(() => { if (data || stale) onProblem('Money', stale) }, [data, stale, onProblem])
  const summary = data?.configured ? `Plaid · ${data.environment} · ${data.institutions.length} linked` : 'Balances, transactions, debt and investments · read-only through Plaid'
  return (
    <Row
      title="Money"
      icon={<NAV_ICONS.money color={colors.text} size={21} />}
      description={summary}
      onPress={() => setOpen(!open)}
      status={stale ? <T size={13} color={colors.amber}>Needs attention</T> : undefined}
      accessory={<Hi icon={ChevronDownIcon} size={16} color={colors.muted} style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }} />}
    >
      {open && focused ? (
        <View style={{ gap: 12 }}>
          {error ? <><Notice tone="error">{error}</Notice><Btn compact title="Retry" onPress={reload} /></> : null}
          {data?.configured ? <Btn title="Open Money" onPress={() => navigateTo('money')} /> : null}
          {!data && !error ? <T muted>Checking Plaid settings…</T> : null}
          {data?.configured && !editing ? <LinkAccount status={data} link={link} /> : null}
          {data && !data.configured && !hasCode ? (
            <Btn title="Set up approval code" onPress={() => navigateTo({ tab: 'settings', sub: 'security', hash: 'approval-code' })} />
          ) : null}
          {data?.configured && hasCode ? (
            <Btn compact kind="ghost" title={editing ? 'Cancel' : 'Update Plaid keys'} disabled={link.busy} onPress={() => setEditing(!editing)} />
          ) : null}
          {data && hasCode && (editing || !data.configured) ? (
            <Credentials key={data.environment} status={data} saved={() => { setEditing(false); void reload() }} />
          ) : null}
        </View>
      ) : null}
    </Row>
  )
}
