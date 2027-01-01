import type { HeaderBalance } from '@crawlfoundry/contracts/funds'
import type { Label, Locale } from './messages.ts'
import { centDigits, centText, decimal, euro, inEuro } from './order-money-data.ts'

type Balance = HeaderBalance['balance'] | undefined
type Translate = (label: Label, values?: Record<string, string>) => string

// The supplier's account is kept in US dollars, the header shows euros at the rate of the
// operator. Cut to cents so it never shows more than is left. Without a rate there is no amount.
// The amount is null whenever it is not known. An unknown balance is never 0.
export function balanceAmount(balance: Balance, locale: Locale) {
  if (!balance || balance.source === 'unknown') return null
  if (balance.source !== 'supplier') return euro(balance.availableCents, locale)
  return balance.eurPerUsd === null
    ? null
    : euro(Number(centDigits(inEuro(balance.amountUsd, balance.eurPerUsd), 'down')), locale)
}

// Tooltip and screen readers keep the word that the header itself leaves out.
export function balanceLabel(balance: Balance, t: Translate, locale: Locale) {
  const parts = [t('orgFunds')]
  const amount = balanceAmount(balance, locale)
  if (balance?.source === 'supplier') {
    const dollars = centText(balance.amountUsd, locale, 'down') + '\u00a0USD'
    parts.push(t('acBalanceSupplier', { amount: amount ?? dollars }))
    if (balance.eurPerUsd !== null)
      parts.push(dollars, `1\u00a0USD = ${decimal(balance.eurPerUsd, locale)}\u00a0EUR`)
  } else if (amount) parts.push(t('fundsAvailable') + ' ' + amount)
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
