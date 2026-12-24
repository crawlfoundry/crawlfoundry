import type { input } from 'zod'
import type { Budget, BudgetUsage } from '@crawlfoundry/contracts/order-money'
import { usePage } from './context.ts'
import type { Locale } from './messages.ts'
import { decimal, euro } from './order-money-data.ts'

export * from './order-money-data.ts'

// Provider cost on the operator's own access: nothing spent shows a dash, not 0,00 €.
export const cost = (cents: number | null | undefined, locale: Locale) =>
  cents ? euro(cents, locale) : '–'

// Show the original rate even if the operator has since changed the tariff.
export function BudgetAmounts({
  budget,
  missing,
}: {
  budget: input<typeof Budget | typeof BudgetUsage>
  missing?: string
}) {
  const { t, locale } = usePage()
  const receipt = 'usedCents' in budget
  return (
    <>
      <dt>{t('mlRate')}</dt>
      <dd>1 USD = {decimal(budget.eurPerUsd, locale)} EUR</dd>
      <dt>{t(receipt ? 'odBudgetHeld' : 'mlReserve')}</dt>
      <dd>
        <strong>{euro(budget.maximumCents, locale)}</strong>
      </dd>
      {receipt && (
        <>
          <dt>{t('odBudgetUsed')}</dt>
          <dd>
            {budget.usedCents === null ? (missing ?? t('odNoAmount')) : euro(budget.usedCents, locale)}
          </dd>
        </>
      )}
    </>
  )
}
