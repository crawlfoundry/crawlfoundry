import type { input } from 'zod'
import { Cents } from '@crawlfoundry/contracts/access'
import type { Budget, BudgetUsage } from '@crawlfoundry/contracts/order-money'
import { usePage } from './context.ts'
import type { Locale } from './messages.ts'

// Schedule caps are integer cents. Never round a person's maximum up or accept exponents.
export function parseEurCents(text: string, maximum: number): Cents | null {
  const amount = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(text.trim())
  if (!amount) return null
  const digits = amount[1] + (amount[2] ?? '').padEnd(2, '0')
  if (digits.length > String(maximum).length) return null
  const cents = Number(digits)
  return cents <= maximum ? Cents.parse(cents) : null
}

export function euro(cents: number, locale: Locale) {
  // Format the two cent digits without a lossy floating point division.
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' })
    .formatToParts(BigInt(cents) / 100n)
    .map((part) => (part.type === 'fraction' ? String(cents % 100).padStart(2, '0') : part.value))
    .join('')
}

// Provider cost on the operator's own access: nothing spent shows a dash, not 0,00 €.
export const cost = (cents: number | null | undefined, locale: Locale) =>
  cents ? euro(cents, locale) : '–'

export const decimal = (value: string, locale: Locale) =>
  locale === 'de' ? value.replace('.', ',') : value
export const usd = (value: string, locale: Locale) => decimal(value, locale) + ' USD'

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
