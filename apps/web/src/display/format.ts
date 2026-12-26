import type { Locale } from './words.ts'

// Numbers, amounts and dates the way the app writes them. No long tails of decimals.
export function formats(locale: Locale, timeZone?: string) {
  const zone = timeZone ? { timeZone } : {}
  const plain = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const short = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 })
  const signed = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, signDisplay: 'exceptZero' })
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 })
  const money = (currency: string) => new Intl.NumberFormat(locale, { style: 'currency', currency })
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', ...zone })
  const moment = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', ...zone })
  const clock = new Intl.DateTimeFormat(locale, { timeStyle: 'short', ...zone })
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' })
  const month = new Intl.DateTimeFormat(locale, { month: 'short', year: '2-digit', timeZone: 'UTC' })
  const dayMonth = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
  // Names of countries and languages. A code the browser does not know stays as it is.
  const names = (type: 'region' | 'language') => (code: string) => {
    try {
      return new Intl.DisplayNames(locale, { type }).of(code) ?? code
    } catch {
      return code
    }
  }
  return {
    country: names('region'),
    language: names('language'),
    number: (value: number) => plain.format(value),
    compact: (value: number) => (Math.abs(value) < 10_000 ? plain : short).format(value),
    signed: (value: number) => signed.format(value),
    // 0 to 100, as every answer carries it.
    percent: (value: number) => percent.format(value / 100),
    cents: (cents: number) => money('EUR').format(cents / 100),
    amount: (minor: number, currency: string) => money(currency).format(minor / 100),
    // An estimate, which has no cents.
    about: (value: number, currency: string) =>
      new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 0 }).format(
        value,
      ),
    day: (instant: string) => day.format(new Date(instant)),
    moment: (instant: string) => moment.format(new Date(instant)),
    clock: (instant: string) => clock.format(new Date(instant)),
    // Calendar days carry no time zone.
    date: (value: string) => date.format(new Date(value.slice(0, 10))),
    dayMonth: (value: string) => dayMonth.format(new Date(value.slice(0, 10))),
    distance: (metres: number) =>
      new Intl.NumberFormat(locale, {
        style: 'unit',
        unit: metres < 1000 ? 'meter' : 'kilometer',
        maximumFractionDigits: 1,
      }).format(metres < 1000 ? Math.round(metres) : metres / 1000),
    span: ({ from, to }: { from: string; to: string }) =>
      `${date.format(new Date(from))} – ${date.format(new Date(to))}`,
    month: (value: string) => month.format(new Date(value.slice(0, 10))),
  }
}
export type Formats = ReturnType<typeof formats>
