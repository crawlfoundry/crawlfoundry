import type { Locale } from './words.ts'

// Numbers, amounts and dates the way the app writes them. No long tails of decimals.
export function formats(locale: Locale, timeZone?: string) {
  const zone = timeZone ? { timeZone } : {}
  const decimal = (options: Intl.NumberFormatOptions = {}) => {
    const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, ...options })
    return (value: number) => format.format(value)
  }
  const number = decimal()
  const short = decimal({ notation: 'compact' })
  const percent = decimal({ style: 'percent' })
  const amount = (minor: number, currency: string) =>
    new Intl.NumberFormat(locale, { style: 'currency', currency }).format(minor / 100)
  const instant = (options: Intl.DateTimeFormatOptions) => {
    const date = new Intl.DateTimeFormat(locale, { ...zone, ...options })
    return (value: string) => date.format(new Date(value))
  }
  // Calendar days carry no time zone.
  const calendar = (options: Intl.DateTimeFormatOptions) => {
    const date = instant({ ...options, timeZone: 'UTC' })
    return (value: string) => date(value.slice(0, 10))
  }
  const date = calendar({ dateStyle: 'medium' })
  return {
    number,
    compact: (value: number) => (Math.abs(value) < 10_000 ? number : short)(value),
    signed: decimal({ signDisplay: 'exceptZero' }),
    percent: (value: number) => percent(value / 100),
    cents: (cents: number) => amount(cents, 'EUR'),
    amount,
    day: instant({ dateStyle: 'medium' }),
    moment: instant({ dateStyle: 'medium', timeStyle: 'short' }),
    clock: instant({ timeStyle: 'short' }),
    date,
    dayMonth: calendar({ day: 'numeric', month: 'short' }),
    month: calendar({ month: 'short', year: '2-digit' }),
    span: ({ from, to }: { from: string; to: string }) => `${date(from)} – ${date(to)}`,
  }
}

// A code the browser does not know stays as it is.
export function displayName(locale: Locale, type: 'region' | 'language', code: string) {
  try {
    return new Intl.DisplayNames(locale, { type }).of(code) ?? code
  } catch {
    return code
  }
}

export const distance = (locale: Locale, metres: number) =>
  new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: metres < 1000 ? 'meter' : 'kilometer',
    maximumFractionDigits: 1,
  }).format(metres < 1000 ? Math.round(metres) : metres / 1000)
export type Formats = ReturnType<typeof formats>
