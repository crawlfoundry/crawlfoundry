import type { HeaderBalance } from '@crawlfoundry/contracts/funds'
import type { Label, Locale } from './messages.ts'
import { centText } from './order-money-data.ts'

type Balance = HeaderBalance['balance'] | undefined
const euros = (cents: number, locale: Locale) =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100)
type Translate = (label: Label, values?: Record<string, string>) => string

// US dollars stay US dollars. Cut to cents so the header never shows more than is left.
const dollars = (amount: string, locale: Locale) => centText(amount, locale, 'down') + '\u00a0USD'

// The amount is null whenever it is not known. An unknown balance is never 0.
export function balanceAmount(balance: Balance, locale: Locale) {
  if (!balance || balance.source === 'unknown') return null
  return balance.source === 'supplier'
    ? dollars(balance.amountUsd, locale)
    : euros(balance.availableCents, locale)
}

// Tooltip and screen readers keep the word that the header itself leaves out.
export function balanceLabel(balance: Balance, t: Translate, locale: Locale) {
  const parts = [t('orgFunds')]
  const amount = balanceAmount(balance, locale)
  if (amount)
    parts.push(
      balance?.source === 'supplier'
        ? t('acBalanceSupplier', { amount })
        : t('fundsAvailable') + ' ' + amount,
    )
  if (balance && 'checkedAt' in balance)
    parts.push(
      t('acBalanceAsOf', {
        time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(balance.checkedAt),
      }),
    )
  if (balance?.source === 'unknown' && balance.reason === 'unavailable')
    parts.push(t('acBalanceUnavailable'))
  if (balance?.source === 'unknown' && balance.reason === 'setup') parts.push(t('acBalanceSetup'))
  return parts.join(' · ')
}
