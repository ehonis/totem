import React, { useContext, useState } from 'react'
import { Keyboard, View } from 'react-native'
import { useHasApprovalCode } from '../../lib/approvalCode'
import { delayedReading, accountLabel, allocation, capital, creditSummary, creditUsage, showStale, updatedAgo } from '../../lib/finance/cashflow'
import type { Account, Holding, Money } from '../../lib/finance/types'
import { colors } from '../../theme'
import { T } from '../../ui/Text'
import { Btn } from '../../ui/kit'
import { Field } from '../settings/ui'
import { accountName, day, Entry, Hidden, Section, Stats, st, useAmount } from './figures'
import { LinkAccount, syncTime, useHostedLink } from './LinkAccount'

const GROUPS = { depository: 'Cash', credit: 'Credit cards', loan: 'Loans', investment: 'Investments', other: 'Other' }

export function Accounts({ data, reload }: { data: Money; reload: () => void }) {
  const link = useHostedLink(reload)
  const amount = useAmount()
  const [manage, setManage] = useState(!data.accounts.length || data.institutions.some((i) => !!i.error))
  return (
    <Section
      title="Accounts"
      action={<Btn compact title={manage ? 'Close' : 'Link or relink'} onPress={() => setManage(!manage)} />}
    >
      {manage ? <LinkAccount status={data} link={link} /> : null}
      {Object.entries(GROUPS).map(([type, title]) => {
        const accounts = data.accounts.filter((a) => a.type === type)
        if (!accounts.length) return null
        return (
          <View key={type} style={st.accounts}>
            <T size={15} weight={600}>{title}</T>
            {accounts.map((account) => {
              const institution = data.institutions.find((i) => i.id === account.institutionId)
              const issue = account.stale && institution?.error
              const debt = data.liabilities.find((l) => l.accountId === account.id)
              const currency = account.currency
              return (
                <View key={account.id}>
                  <Entry
                    name={accountLabel(account)}
                    detail={[institution?.name, updatedAgo(account.lastSync) ?? syncTime(account.lastSync)].filter(Boolean).join(' · ')}
                    value={amount(account.current, currency)}
                    note={account.available == null ? undefined : amount(account.available, currency) + ' available'}
                  />
                  {issue || showStale(account) ? (
                    <T size={13} color={colors.amber}>{showStale(account) ? 'Stale · ' : ''}{issue || delayedReading}</T>
                  ) : null}
                  {debt ? (
                    <T size={13} muted>{[
                      debt.apr != null && debt.apr + '% APR',
                      debt.due ? 'Due ' + day(debt.due, true) : 'Due date unavailable',
                      debt.minimum != null && 'Minimum ' + amount(debt.minimum, currency),
                      debt.statement != null && 'Statement ' + amount(debt.statement, currency),
                    ].filter(Boolean).join(' · ')}</T>
                  ) : null}
                </View>
              )
            })}
          </View>
        )
      })}
    </Section>
  )
}

export function Credit({ data, saveScore, busy }: { data: Money; saveScore: (score: number) => Promise<boolean>; busy: boolean }) {
  const hidden = useContext(Hidden)
  const amount = useAmount()
  const hasCode = useHasApprovalCode()
  const [score, setScore] = useState('')
  const [history, setHistory] = useState(false)
  const { cards, measured, label } = creditSummary(data)
  const scores = [...data.scores].sort((a, b) => b.date.localeCompare(a.date))
  const usage = (accounts: Account[]) => {
    const { percent } = creditUsage(accounts)
    if (percent == null) return '—'
    return hidden ? '••••••' : percent.toFixed(1) + '%'
  }
  async function submit() {
    if (await saveScore(Number(score))) {
      Keyboard.dismiss()
      setScore('')
    }
  }
  return (
    <Section title="Credit">
      {cards.length ? <Entry name={label} value={usage(measured)} /> : null}
      {measured.length < cards.length ? <T size={13} muted>Requires a USD limit and a balance from the last 24 hours. Delayed cards also need a confirmed account selection.</T> : null}
      {cards.map((card) => (
        <Entry
          key={card.id} name={accountName(card)} value={usage([card])}
          detail={amount(card.current, card.currency) + ' of ' + amount(card.limit, card.currency)}
        />
      ))}
      <T weight={600} size={15}>Credit score</T>
      {hidden ? <T size={13} muted>Show balances to edit your score.</T> : (
        <>
          {scores.length ? <Entry name={day(scores[0].date, true) ?? ''} value={String(scores[0].score)} /> : null}
          {scores.length > 1 ? (
            <Btn compact kind="ghost" title={history ? 'Hide history' : 'Show history'} onPress={() => setHistory(!history)} />
          ) : null}
          {history && scores.slice(1).map((s) => <Entry key={s.date} name={day(s.date, true) ?? ''} value={String(s.score)} />)}
          {hasCode ? (
            <View style={st.actions}>
              <Field
                style={{ flex: 1 }} accessibilityLabel="Today’s credit score" placeholder="300–850" keyboardType="number-pad"
                value={score} onChangeText={setScore} maxLength={3} editable={!busy}
              />
              <Btn title="Save score" disabled={busy || !score} onPress={submit} />
            </View>
          ) : <T size={13} muted>Set up an approval code in Settings → Security to record a score.</T>}
        </>
      )}
    </Section>
  )
}

function Holdings({ account, rows }: { account: Account; rows: Holding[] }) {
  const [open, setOpen] = useState(false)
  const amount = useAmount()
  const hidden = useContext(Hidden)
  return (
    <View style={st.group}>
      <Btn
        title={`${accountName(account)} · ${rows.length} ${rows.length === 1 ? 'holding' : 'holdings'}`}
        kind={open ? 'on' : 'default'} onPress={() => setOpen(!open)}
      />
      {open && !rows.length ? <T muted>Holdings unavailable.</T> : null}
      {open && rows.map((holding, i) => {
        const units = !hidden && holding.quantity != null && holding.quantity.toLocaleString(undefined, { maximumFractionDigits: 8 }) + ' units'
        return (
          <Entry
            key={i} name={holding.security} detail={[holding.ticker, capital(holding.allocation), units].filter(Boolean).join(' · ')}
            value={amount(holding.value, holding.currency)}
            note={holding.costBasis == null ? undefined : 'Cost ' + amount(holding.costBasis, holding.currency)}
          />
        )
      })}
    </View>
  )
}

export function Investments({ data }: { data: Money }) {
  const hidden = useContext(Hidden)
  const amount = useAmount()
  const assets = allocation(data.holdings)
  const total = assets.reduce((sum, row) => sum + row.value, 0)
  const accounts = data.accounts.filter((a) => a.type === 'investment' || data.holdings.some((h) => h.accountId === a.id))
  return (
    <Section title="Investments">
      {!accounts.length ? <T muted>Link an investment account to see holdings.</T> : null}
      {assets.length ? (
        <>
          <T size={15} weight={600}>Allocation of USD holdings</T>
          <Stats rows={assets.map(({ name, value }) => [
            capital(name),
            total > 0 && !hidden ? (value / total * 100).toFixed(1) + '%' : amount(value),
          ])} />
        </>
      ) : null}
      {accounts.map((account) => (
        <Holdings key={account.id} account={account} rows={data.holdings.filter((holding) => holding.accountId === account.id)} />
      ))}
      {data.contributions.length ? (
        <>
          <T size={15} weight={600}>Contributions this year</T>
          <T size={13} muted>Detected deposits against base limits. HSA assumes self-only coverage.</T>
          {data.contributions.map((plan) => (
            <Entry key={plan.name} name={plan.name} value={amount(plan.amount)} note={plan.limit == null ? 'Limit unavailable' : 'of ' + amount(plan.limit)} />
          ))}
        </>
      ) : null}
    </Section>
  )
}
