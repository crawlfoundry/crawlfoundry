import { Cents } from '@crawlfoundry/contracts/access'
import { belowCent, centText, euro, inEuro, under } from './supplier-money.ts'
import type { Locale } from './messages.ts'

export * from './supplier-money.ts'

const largest = 2147483646
// null: the field is empty. undefined: not an amount.
export function amountOf(text: string, maximum = largest) {
  const raw = text.trim().replace(/\s*€$/, '')
  if (!raw) return null
  const match = /^(\d{1,8})(?:[.,](\d{1,2}))?$/.exec(raw)
  const cents = match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : NaN
  return cents <= maximum ? cents : undefined
}

// What a person types becomes integer cents. Never round a maximum up or accept exponents.
export function parseEurCents(text: string, maximum: number): Cents | null {
  const cents = amountOf(text, maximum)
  return cents != null ? Cents.parse(cents) : null
}

// Whole cents for the parts of a price, so that what is shown adds up to its total. Every part
// gets its share of the total, the cents left over go to the largest remainders. Without a total
// of the server it is the sum of the parts, rounded up.
export function centShares(parts: readonly string[], fixed?: number) {
  const places = Math.max(0, ...parts.map((part) => part.split('.')[1]?.length ?? 0))
  const sizes = parts.map((part) => {
    const [whole = '0', fraction = ''] = part.split('.')
    return BigInt(whole + fraction.padEnd(places, '0'))
  })
  const sum = sizes.reduce((all, size) => all + size, 0n)
  if (!sum) return parts.map(() => 0)
  const one = 10n ** BigInt(places)
  const total = fixed ?? Number((sum * 100n + one - 1n) / one)
  const shares = sizes.map((size) => ({
    cents: Number((size * BigInt(total)) / sum),
    rest: (size * BigInt(total)) % sum,
  }))
  let left = total - shares.reduce((all, { cents }) => all + cents, 0)
  for (const share of shares.toSorted((a, b) => (a.rest < b.rest ? 1 : a.rest > b.rest ? -1 : 0))) {
    if (left <= 0) break
    share.cents++
    left--
  }
  return shares.map(({ cents }) => cents)
}
// The parts as text. One below a cent says so instead of claiming a whole one or none at all.
export function shareTexts(
  parts: readonly string[],
  total: number | undefined,
  locale: Locale,
  currency: 'EUR' | 'USD' = 'EUR',
) {
  const money = (cents: number) =>
    currency === 'EUR'
      ? euro(cents, locale)
      : centText((cents / 100).toFixed(2), locale, 'down') + ' USD'
  const shares = centShares(parts, total)
  return shares.map((cents, index) => {
    const part = parts[index] ?? '0'
    const small =
      (parts.length > 1 || (total === undefined && currency === 'EUR')) && cents <= 1 && belowCent(part)
    return small || (cents === 0 && /[1-9]/.test(part)) ? under(money(1), locale) : money(cents)
  })
}

// Never add an unpriced dollar line to a euro line.
export function lineAmounts(
  lines: readonly { usd?: string | undefined; eur?: string | undefined }[],
  total: number | undefined,
  locale: Locale,
  rate?: string,
) {
  const dollars = lines.some((line) => line.usd !== undefined)
  const mixed = dollars && !rate && lines.some((line) => line.eur !== undefined)
  const parts = lines.map(({ usd, eur }) => {
    if (usd === undefined) return eur ?? '0'
    return rate ? inEuro(usd, rate) : usd
  })
  if (!mixed) return shareTexts(parts, total, locale, dollars && !rate && total == null ? 'USD' : 'EUR')
  return lines.map(
    ({ usd }, i) => shareTexts([parts[i]!], undefined, locale, usd == null ? 'EUR' : 'USD')[0]!,
  )
}

// A fee or a price per unit in euros, in whole cents. Never less than can be charged.
export const shortPrice = (value: string, locale: Locale) =>
  locale === 'de' ? centText(value, locale, 'up') + '\u00a0€' : '€' + centText(value, locale, 'up')

// The same for 1,000 of them, because many a unit costs less than a cent.
export function perThousand(value: string, locale: Locale) {
  const [whole = '0', fraction = ''] = value.split('.')
  const digits = fraction.padEnd(3, '0')
  return shortPrice(String(BigInt(whole + digits.slice(0, 3))) + '.' + digits.slice(3), locale)
}
// Undefined where whole cents already say it.
export const thousandPrice = (value: string, locale: Locale) =>
  /[1-9]/.test(value.split('.')[1]?.slice(2) ?? '') ? perThousand(value, locale) : undefined

// Provider cost on the operator's own access: nothing spent shows a dash, not 0,00 €.
export const cost = (cents: number | null | undefined, locale: Locale) =>
  cents ? euro(cents, locale) : '–'
