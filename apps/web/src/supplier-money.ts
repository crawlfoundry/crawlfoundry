import type { Locale } from './messages.ts'

// Provider amounts are decimal strings with up to 18 places (DecimalAmount). They are
// rounded on their digits, Number() would lose some. Only the display is rounded.
type Rounding = 'nearest' | 'up' | 'down'
export function centDigits(value: string, rounding: Rounding) {
  const [whole = '0', fraction = ''] = value.split('.')
  const rest = fraction.slice(2)
  const up = rounding === 'up' ? /[1-9]/.test(rest) : rounding === 'nearest' && /^[5-9]/.test(rest)
  return BigInt(whole + fraction.slice(0, 2).padEnd(2, '0')) + (up ? 1n : 0n)
}
export function centText(value: string, locale: Locale, rounding: Rounding) {
  const cents = centDigits(value, rounding)
  return (
    new Intl.NumberFormat(locale).format(cents / 100n) +
    (locale === 'de' ? ',' : '.') +
    String(cents % 100n).padStart(2, '0')
  )
}

// Costs, sums and estimates. Something spent never reads as zero.
export const belowCent = (value: string) => /^0\.00\d*[1-9]/.test(value)
export const under = (text: string, locale: Locale) => (locale === 'de' ? 'unter ' : 'less than ') + text
export const amount = (value: string, locale: Locale) =>
  belowCent(value) ? under(centText('0.01', locale, 'down'), locale) : centText(value, locale, 'nearest')
export const usd = (value: string, locale: Locale) => amount(value, locale) + ' USD'

// Prices and maximums a person agrees to. Never show less than can be charged.
export const usdCeiling = (value: string, locale: Locale) => centText(value, locale, 'up') + ' USD'
// The same in euros. Dollars stand there only as long as the server knows no amount in euros.
export const ceiling = (
  cents: number | null | undefined,
  dollars: string | null,
  locale: Locale,
  rate?: string,
) => (dollars === null ? euro(cents ?? 0, locale) : supplierAmount(dollars, locale, rate, true, cents))

// The supplier invoices in US dollars, the product shows euros at the rate of the operator.
// Multiplied on the digits, so nothing is lost before the display rounds.
export function inEuro(usd: string, rate: string) {
  const [a, b] = [usd, rate].map((value) => {
    const [whole = '0', fraction = ''] = value.split('.')
    return { size: BigInt(whole + fraction), places: fraction.length }
  }) as [{ size: bigint; places: number }, { size: bigint; places: number }]
  const places = a.places + b.places
  const digits = String(a.size * b.size).padStart(places + 1, '0')
  const fraction = places ? digits.slice(-places).replace(/0+$/, '') : ''
  return digits.slice(0, digits.length - places) + (fraction ? '.' + fraction : '')
}
// An amount in dollars for which the server names no cents, such as a price per million tokens.
export const euroOf = (usd: string, rate: string, locale: Locale, maximum = false) => {
  const value = inEuro(usd, rate)
  return belowCent(value)
    ? under(euro(1, locale), locale)
    : euro(centDigits(value, maximum ? 'up' : 'nearest'), locale)
}

export function supplierAmount(
  value: string,
  locale: Locale,
  rate?: string | null,
  maximum = false,
  cents?: number | null,
) {
  if (cents != null && (cents > 0 || !/[1-9]/.test(value))) return euro(cents, locale)
  if (rate && /[1-9]/.test(rate)) return euroOf(value, rate, locale, maximum)
  return maximum ? usdCeiling(value, locale) : usd(value, locale)
}

// Exports keep the exact original beside a numeric EUR column. Leave unknown amounts blank.
export function exportEuro(value: string | null, rate?: string | null, maximum = false) {
  if (value === null || !rate || !/[1-9]/.test(rate)) return null
  const exact = inEuro(value, rate)
  if (!maximum && belowCent(exact)) return exact
  const digits = String(centDigits(exact, maximum ? 'up' : 'nearest')).padStart(3, '0')
  return digits.slice(0, -2) + '.' + digits.slice(-2)
}

// Exact text, for exchange rates and prices per unit that can be far below a cent.
export const decimal = (value: string, locale: Locale) =>
  locale === 'de' ? value.replace('.', ',') : value
export function unitPrice(value: string, locale: Locale) {
  const [whole, fraction = ''] = value.split('.')
  return decimal(whole + '.' + fraction.padEnd(2, '0'), locale) + ' USD'
}

export function euro(cents: number | bigint, locale: Locale) {
  // Format the two cent digits without a lossy floating point division.
  const size = cents < 0 ? -BigInt(cents) : BigInt(cents)
  const whole = size / 100n
  // Minus zero keeps the sign of a refund below one euro.
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' })
    .formatToParts(cents < 0 ? (whole ? -whole : -0) : whole)
    .map((part) => (part.type === 'fraction' ? String(size % 100n).padStart(2, '0') : part.value))
    .join('')
}

// Measured values are numbers. Expand small exponents before rounding on the digits.
export const metricUsd = (value: number) =>
  value.toLocaleString('en', { useGrouping: false, maximumSignificantDigits: 16 })
