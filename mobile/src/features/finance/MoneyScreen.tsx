import React, { useContext, useState } from 'react'
import { RefreshControl, ScrollView, View } from 'react-native'
import { ApiError, resolveInboxItem } from '../../lib/api'
import { useHasApprovalCode } from '../../lib/approvalCode'
import { addScore, getMoney, syncFinance } from '../../lib/finance/api'
import { capital, folded, freshnessMessage, needsAttention, syncNotice } from '../../lib/finance/cashflow'
import type { Money } from '../../lib/finance/types'
import { ArrowPathIcon, EyeIcon, EyeSlashIcon } from '../../lib/icons'
import { originOf } from '../../lib/links'
import { pushError, pushSuccess } from '../../lib/toast'
import { notifyInboxChanged } from '../../lib/useInboxCount'
import { FAB_CLEARANCE, Screen } from '../../shell/Screen'
import { navigateTo } from '../../shell/nav'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Btn, Card, Spinner } from '../../ui/kit'
import { followLink } from '../chat/openLink'
import { Notice } from '../settings/ui'
import { Accounts, Credit, Investments } from './Accounts'
import { CashFlow } from './CashFlow'
import { accountName, day, Entry, Headline, Hidden, Section, ShowAll, st, useAmount } from './figures'
import { useHideBalances } from './privacy'
import { useFinance } from './useFinance'

const EVENTS = { payment: 'Payment due', payday: 'Expected payday', subscription: 'Likely renewal' }

function Upcoming({ data }: { data: Money }) {
  const amount = useAmount()
  const [all, setAll] = useState(false)
  // A payment that is due is never folded away.
  const rows = folded(data.upcoming, all, (event) => event.kind === 'payment')
  return (
    <Section title="Upcoming" action={<T muted size={13}>Next 30 days</T>}>
      {!data.upcoming.length ? <T muted>No upcoming payments or paydays detected.</T> : null}
      {rows.map((event, index) => {
        const account = data.accounts.find((a) => a.id === event.accountId)
        const payment = event.kind === 'payment'
        const label = payment && account?.type === 'credit' ? 'Minimum ' : ''
        return (
          <Entry
            key={index} name={day(event.date) + ' · ' + EVENTS[event.kind]}
            detail={[!payment && event.name, accountName(account)].filter(Boolean).join(' · ')}
            value={label + amount(event.amount == null ? null : Math.abs(event.amount), 'USD', event.kind === 'payday')}
            note={event.statement == null ? undefined : 'Statement ' + amount(event.statement)}
          />
        )
      })}
      <ShowAll total={data.upcoming.length} shown={rows.length} all={all} toggle={() => setAll(!all)} />
    </Section>
  )
}

function Subscriptions({ data }: { data: Money }) {
  const amount = useAmount()
  const [all, setAll] = useState(false)
  // Nor is a charge whose price changed.
  const rows = folded(data.subscriptions, all, (sub) => sub.amount !== sub.previous)
  return (
    <Section title="Subscriptions">
      {!data.subscriptions.length ? <T muted>No recurring charges detected.</T> : null}
      {rows.map((sub, index) => (
        <Entry
          key={index} name={sub.merchant} value={amount(sub.amount)}
          detail={`${capital(sub.cadence)} · ${accountName(data.accounts.find((a) => a.id === sub.accountId))} · Expected ${day(sub.next)}`}
          note={sub.amount !== sub.previous ? 'Changed from ' + amount(sub.previous) : undefined} warn
        />
      ))}
      <ShowAll total={data.subscriptions.length} shown={rows.length} all={all} toggle={() => setAll(!all)} />
    </Section>
  )
}

function Advisor({ proposals, busy, resolve }: {
  proposals: Money['proposals']
  busy: boolean
  resolve: (item: Money['proposals'][number], action: 'accept' | 'deny') => void
}) {
  const hidden = useContext(Hidden)
  const amount = useAmount()
  const hasCode = useHasApprovalCode()
  return (
    <Section title="Advisor">
      {!proposals.length ? <T muted>No pending proposals.</T>
        : hidden ? <T muted>Show balances to review proposals.</T>
        : proposals.map((item) => {
          const link = item.link
          const origin = link && originOf(link)
          return (
            <Card key={item.id} style={st.proposal}>
              <T size={15} weight={600}>{item.title}</T>
              <T>{item.reasoning}</T>
              {item.amount != null ? <T weight={600} style={st.num}>{amount(item.amount)}</T> : null}
              {item.fromAccount ? <T>From {item.fromAccount}</T> : null}
              {item.toAccount ? <T>To {item.toAccount}</T> : null}
              {link && origin?.startsWith('https://') ? (
                <T accessibilityRole="link" color={colors.accent} onPress={() => followLink(link)}>{origin.slice(8)}</T>
              ) : null}
              <T muted size={13}>You carry out accepted actions yourself.</T>
              {hasCode ? (
                <View style={st.actions}>
                  <Btn kind="primary" title="Accept" disabled={busy} onPress={() => resolve(item, 'accept')} />
                  <Btn title="Dismiss" disabled={busy} onPress={() => resolve(item, 'deny')} />
                </View>
              ) : <Btn title="Set up approval code" onPress={() => navigateTo({ tab: 'settings', sub: 'security', hash: 'approval-code' })} />}
            </Card>
          )
        })}
    </Section>
  )
}

export default function MoneyScreen() {
  const { data, error, reload } = useFinance(getMoney)
  const warning = data && freshnessMessage(data)
  const [hidden, hide] = useHideBalances()
  const [busy, setBusy] = useState('')
  const [delayedAt, setDelayedAt] = useState<string | null>(null)
  async function act(action: string, fn: () => Promise<unknown>) {
    setBusy(action)
    try {
      await fn()
      return true
    } catch (e) {
      pushError(e instanceof ApiError ? e.message : 'Could not reach Totem. Check your connection.')
      return false
    } finally {
      await reload()
      setBusy('')
    }
  }
  const sync = () => act('sync', async () => {
    setDelayedAt(null)
    const result = await syncFinance()
    const notice = syncNotice(result)
    if (!notice) pushSuccess('Sync complete.')
    if (notice?.kind === 'error') pushError(notice.message)
    if (notice?.kind === 'info') setDelayedAt(result.institutions.find(needsAttention)?.lastSync ?? null)
  })

  return (
    <Screen title="Money">
      <ScrollView
        contentContainerStyle={[st.page, { paddingBottom: FAB_CLEARANCE }]}
        refreshControl={<RefreshControl refreshing={false} onRefresh={reload} tintColor={colors.muted} />}
        keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
      >
        {error ? (
          <Notice tone="error">
            <T>{error}{data ? ' Figures may be out of date.' : ''}</T>
            <Btn compact title="Retry" onPress={reload} />
          </Notice>
        ) : null}
        {!data && !error ? <Spinner label="Loading accounts…" /> : null}
        {data && !data.configured ? (
          <>
            <T muted>Set up Money in Connections to link bank, credit and investment accounts.</T>
            <Btn kind="primary" title="Open Connections" onPress={() => navigateTo({ tab: 'settings', sub: 'connections', hash: 'conn-accounts' })} />
          </>
        ) : null}
        {data?.configured ? (
          <Hidden.Provider value={hidden}>
            <View style={st.actions}>
              {data.environment === 'sandbox' ? <T size={13} muted>Sandbox</T> : null}
              <Btn compact title={hidden ? 'Show balances' : 'Hide balances'} icon={hidden ? EyeIcon : EyeSlashIcon} onPress={() => hide(!hidden)} />
              {data.institutions.length ? <Btn compact title="Sync" icon={ArrowPathIcon} disabled={!!busy} loading={busy === 'sync'} onPress={sync} /> : null}
            </View>
            {warning && (data.accounts.length || data.institutions.length) ? (
              <T color={colors.amber} accessibilityLiveRegion="polite">
                {delayedAt && !error && !data.institutions.some(i => i.error) && data.institutions.some(i => needsAttention(i) && i.lastSync === delayedAt)
                  ? 'Sync completed with delayed data. ' : ''}
                {warning}
              </T>
            ) : null}
            {data.accounts.length ? <Headline data={data} /> : null}
            {data.accounts.length ? <CashFlow data={data} /> : null}
            <Accounts data={data} reload={reload} />
            <Upcoming data={data} />
            <Subscriptions data={data} />
            <Investments data={data} />
            <Credit data={data} busy={!!busy} saveScore={(score) => act('score', () => addScore(score))} />
            <Advisor proposals={data.proposals} busy={!!busy} resolve={(item, action) => act('proposal', async () => {
              await resolveInboxItem(item.id, action, item.digest)
              notifyInboxChanged()
              pushSuccess(action === 'accept' ? 'Accepted for you to carry out.' : 'Proposal dismissed.')
            })} />
          </Hidden.Provider>
        ) : null}
      </ScrollView>
    </Screen>
  )
}
