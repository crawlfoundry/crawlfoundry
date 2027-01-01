import type { PaymentView } from '@crawlfoundry/contracts/payments'
import { Table } from '@crawlfoundry/ui'
import { BalanceCourse } from './balance-course.tsx'
import { displayDate, type Shell } from './context.ts'
import { euro } from './order-money.tsx'

const labels = {
  paid: 'creditPaid',
  start: 'wgTitle',
  bonus: 'creditBonus',
  other: 'creditOther',
} as const

// Whether the second bonus still waits for this person, and until when.
const offerOf = ({ credit, asOf }: PaymentView) =>
  credit?.qualifyUntil && credit.qualifyUntil > asOf ? credit.qualifyUntil : null

function BonusOffer({
  payments,
  selected,
  t,
  locale,
}: Pick<Shell, 't' | 'locale'> & { payments: PaymentView; selected?: number }) {
  const until = offerOf(payments)
  if (until === null) return null
  return (
    <div className="pay-bonus" aria-live="polite">
      <div className="pay-bonus-head">
        <strong>{t('creditNext')}</strong>
        {selected ? (
          <span>
            {selected < 1000
              ? t('creditShort', { amount: euro(1000 - selected, locale) })
              : t('creditEnough')}
          </span>
        ) : null}
      </div>
      <p>
        {t('creditCondition', { until: displayDate(until, locale) })} {t('wgDaily')}
      </p>
    </div>
  )
}

// What the chosen amount adds to the balance. Everything the table by source says stands here
// too. The server promises the bonus to this person for one live payment before the date, no
// other figure is a promise. selected is 0 while the amount is invalid or only a trial.
export function TopUpPlan({
  payments,
  selected,
  trial,
  t,
  locale,
}: Pick<Shell, 't' | 'locale'> & { payments: PaymentView; selected: number; trial: boolean }) {
  const { credit, availableCents, debtCents } = payments
  const euros = (n: number) => euro(n, locale)
  const shares = (['paid', 'start', 'bonus', 'other'] as const).flatMap((key) => {
    const share = credit?.sources[key]
    return share?.balanceCents ? [{ key, ...share }] : []
  })
  const total = shares.reduce((sum, { balanceCents }) => sum + balanceCents, 0)
  // Starting credit has a daily limit and reserved money waits. Then the whole balance adds up.
  const limited = total > availableCents
  const from = limited ? total : availableCents
  const bonus = offerOf(payments) !== null && selected >= 1000 && !debtCents ? 500 : 0
  const source = ({ key, balanceCents, availableCents: today }: (typeof shares)[number]) =>
    t(today < balanceCents ? 'payPlanSourceToday' : 'payPlanSource', {
      name: t(labels[key]),
      amount: euros(balanceCents),
      today: euros(today),
    })
  return (
    <BalanceCourse
      kind={debtCents ? 'owed' : limited ? 'balance' : 'available'}
      from={from}
      to={from + Math.max(0, selected - debtCents) + bonus}
      credited={selected}
      bonus={bonus}
      notes={[
        trial && t('payTestNote'),
        debtCents > 0 && t('payPlanOwed', { amount: euros(debtCents) }),
        (shares.length > 1 || limited) &&
          t('payPlanBefore', { sources: shares.map(source).join(' · ') }),
      ]}
      t={t}
      locale={locale}
    >
      <BonusOffer payments={payments} selected={debtCents ? 0 : selected} t={t} locale={locale} />
    </BalanceCourse>
  )
}

export function CreditBreakdown({
  payments,
  t,
  locale,
}: Pick<Shell, 't' | 'locale'> & { payments: PaymentView }) {
  const { credit, accounts } = payments
  if (!credit) return null
  const { sources } = credit
  const showWelcome = offerOf(payments) !== null || sources.start || sources.bonus
  if (!showWelcome && !sources.paid && !sources.other && !accounts.length) return null
  const euros = (n: number) => euro(n, locale)
  const row = (key: keyof typeof labels) => {
    const share = sources[key]
    return (
      <tr>
        <th scope="row">{t(labels[key])}</th>
        <td>{euros(share?.balanceCents ?? 0)}</td>
        <td>{euros(share?.availableCents ?? 0)}</td>
      </tr>
    )
  }
  return (
    <div className="pay-breakdown">
      <Table caption={t('creditDetails')}>
        <thead>
          <tr>
            <th scope="col">{t('payBalance')}</th>
            <th scope="col">{t('creditLeft')}</th>
            <th scope="col">{t('creditToday')}</th>
          </tr>
        </thead>
        <tbody>
          {row('paid')}
          {showWelcome && row('start')}
          {sources.bonus && row('bonus')}
          {!!sources.other?.balanceCents && row('other')}
        </tbody>
      </Table>
      <BonusOffer payments={payments} t={t} locale={locale} />
    </div>
  )
}
