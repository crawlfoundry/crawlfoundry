import { useState } from 'react'
import {
  OperatorCredit,
  operatorCreditMaximumCents,
  type OperatorOrganizations,
} from '@crawlfoundry/contracts/operator-users'
import { AmountField, amountText, plainEuro } from './admin-amount.tsx'
import { Facts, Reason } from './admin-board-parts.tsx'
import { usePeopleActions } from './admin-people.ts'
import { RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import { Form } from './form-dialog.tsx'
import { useBoardActions } from './operator-board-api.ts'
import { euro, parseEurCents } from './order-money.tsx'

export type Team = Pick<OperatorOrganizations['organizations'][number], 'id' | 'name' | 'availableCents'>
const uncertain = (error: unknown) =>
  error instanceof RequestError && ['network', 'proxy', 'unavailable'].includes(error.code)
const usual = [500, 1000, 2500, 5000]

export function GiftDialog({ team, close }: { team: Team; close: () => void }) {
  const { t, locale } = useSessionPage()
  const { credit } = usePeopleActions()
  const { refresh } = useBoardActions()
  // Sending the same request again after a lost answer books nothing twice.
  const [requestId] = useState(() => crypto.randomUUID())
  const [amount, setAmount] = useState(() => amountText(1000, locale))
  const [reason, setReason] = useState('')
  const given = parseEurCents(amount, 100_000_000) ?? 0
  const input = OperatorCredit.safeParse({ requestId, cents: given, reason })
  const fits = given > 0 && given <= operatorCreditMaximumCents
  const money = (cents: number) => euro(cents, locale)
  return (
    <Form
      title={t('adCreditTo', { name: team.name })}
      label={fits ? t('obGive', { amount: money(given) }) : t('obGiveNone')}
      ready={input.success}
      close={close}
      run={async () => {
        if (!input.success) return
        await credit(team.id, input.data)
        await refresh()
      }}
      failure={(e) => {
        if (uncertain(e)) return 'adCreditUnclear'
        if (e instanceof RequestError && e.code === 'conflict') return 'adCreditConflict'
        return undefined
      }}
    >
      <AmountField
        label={t('adAmount', { limit: plainEuro(operatorCreditMaximumCents, locale) })}
        value={amount}
        change={setAmount}
        cents={given}
        picks={usual}
      />
      {given > operatorCreditMaximumCents && (
        <p role="alert" className="feature-error">
          {t('adAmountHigh', { limit: plainEuro(operatorCreditMaximumCents, locale) })}
        </p>
      )}
      <Reason
        value={reason}
        change={setReason}
        placeholder={t('obTheySee')}
        picks={[t('obOutage'), t('obOurFault'), t('obGoodwill')]}
      />
      <Facts
        facts={[
          { name: t('adBalanceNow'), value: money(team.availableCents) },
          {
            name: t('adBalanceThen'),
            value: <strong>{fits ? money(team.availableCents + given) : '–'}</strong>,
          },
          { name: t('obCountsAs'), value: t('obCountsGift') },
        ]}
      />
    </Form>
  )
}
