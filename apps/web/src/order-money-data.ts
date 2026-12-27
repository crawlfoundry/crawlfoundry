import { Cents } from '@crawlfoundry/contracts/access'
import type { Locale } from './messages.ts'

// What a person types becomes integer cents. Never round a maximum up or accept exponents.
export function parseEurCents(text: string, maximum: number): Cents | null {
  const amount = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(text.trim())
  if (!amount) return null
  const cents = Number(amount[1] + (amount[2] ?? '').padEnd(2, '0'))
  return cents <= maximum ? Cents.parse(cents) : null
}

// Provider amounts are decimal strings with up to 18 places (DecimalAmount). They are
// rounded on their digits, Number() would lose some. Only the display is rounded.
export function centText(value: string, locale: Locale, rounding: 'nearest' | 'up' | 'down') {
  const [whole = '0', fraction = ''] = value.split('.')
  const rest = fraction.slice(2)
  const up = rounding === 'up' ? /[1-9]/.test(rest) : rounding === 'nearest' && /^[5-9]/.test(rest)
  const cents = BigInt(whole + fraction.slice(0, 2).padEnd(2, '0')) + (up ? 1n : 0n)
  return (
    new Intl.NumberFormat(locale).format(cents / 100n) +
    (locale === 'de' ? ',' : '.') +
    String(cents % 100n).padStart(2, '0')
  )
}

// Costs, sums and estimates. Something spent never reads as zero.
export const amount = (value: string, locale: Locale) =>
  /^0\.00\d*[1-9]/.test(value)
    ? '< ' + centText('0.01', locale, 'down')
    : centText(value, locale, 'nearest')
export const usd = (value: string, locale: Locale) => amount(value, locale) + ' USD'

// Prices and maximums a person agrees to. Never show less than can be charged.
export const usdCeiling = (value: string, locale: Locale) => centText(value, locale, 'up') + ' USD'

// Exact text, for exchange rates and prices per unit that can be far below a cent.
export const decimal = (value: string, locale: Locale) =>
  locale === 'de' ? value.replace('.', ',') : value
export function unitPrice(value: string, locale: Locale, currency = 'USD') {
  const [whole, fraction = ''] = value.split('.')
  return decimal(whole + '.' + fraction.padEnd(2, '0'), locale) + ' ' + currency
}

// Price per unit in a purchase preview: four places, below 0.0005 two significant digits.
// Rounded on the digits and only for display, the amounts of a purchase never depend on it.
export function shortPrice(value: string, locale: Locale, currency: 'EUR' | 'USD') {
  const [whole = '0', fraction = ''] = value.split('.')
  const small = whole === '0' && Number(fraction.slice(0, 4).padEnd(4, '0')) < 5
  const places = small && /[1-9]/.test(fraction) ? fraction.search(/[1-9]/) + 2 : 4
  const scaled =
    BigInt(whole + fraction.slice(0, places).padEnd(places, '0')) +
    (/^[5-9]/.test(fraction.slice(places)) ? 1n : 0n)
  const digits = String(scaled).padStart(places + 1, '0')
  const rest = digits.slice(-places).replace(/0+$/, '').padEnd(2, '0')
  return priced(decimal(digits.slice(0, -places) + '.' + rest, locale), locale, currency)
}
const priced = (text: string, locale: Locale, currency: 'EUR' | 'USD') =>
  currency === 'USD' ? text + '\u00a0USD' : locale === 'de' ? text + '\u00a0€' : '€' + text

// A price per unit below one cent reads per 1,000. Never less than can be charged.
export function thousandPrice(value: string, locale: Locale, currency: 'EUR' | 'USD') {
  const [whole = '0', fraction = ''] = value.split('.')
  if (/[1-9]/.test(whole + fraction.slice(0, 2)) || !/[1-9]/.test(fraction)) return null
  const digits = fraction.padEnd(3, '0')
  return priced(
    centText(Number(digits.slice(0, 3)) + '.' + digits.slice(3), locale, 'up'),
    locale,
    currency,
  )
}

export function euro(cents: number, locale: Locale) {
  // Format the two cent digits without a lossy floating point division.
  const size = BigInt(Math.abs(cents))
  const whole = size / 100n
  // Minus zero keeps the sign of a refund below one euro.
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' })
    .formatToParts(cents < 0 ? (whole ? -whole : -0) : whole)
    .map((part) => (part.type === 'fraction' ? String(size % 100n).padStart(2, '0') : part.value))
    .join('')
}

// Provider cost on the operator's own access: nothing spent shows a dash, not 0,00 €.
export const cost = (cents: number | null | undefined, locale: Locale) =>
  cents ? euro(cents, locale) : '–'
