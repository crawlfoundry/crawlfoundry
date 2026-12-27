import { supplierNames, type DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import type { TipRow, ValueTip } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { Locale } from './messages.ts'
import { comparableDays, daysApart } from './supplier-reading.ts'

// One figure of one supplier: its number to compare, the text on display and when it was measured.
export type Sourced = {
  name: string
  // The second supplier stands below the first one in every tip.
  second: boolean
  value: number
  text: string
  at: number
}
export const sourced = (supplier: DataSupplier, value: number, text: string, at: number): Sourced => ({
  ...{ name: supplierNames[supplier], second: supplier === 'seranking' },
  ...{ value, text, at },
})
export const displayDay = (at: number, locale: Locale) =>
  new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
// Below a value there is little room, so the day is short and names the year only if it is another.
const shortDay = (at: number, locale: Locale) =>
  new Intl.DateTimeFormat(locale, {
    ...{ day: 'numeric', month: 'short' },
    ...(new Date(at).getFullYear() !== new Date().getFullYear() && { year: '2-digit' }),
  }).format(at)

export function useCompared() {
  const { t, locale } = usePage()
  // Who measured each value and when, always in the same order.
  const tip = (title: string, sides: Sourced[], note?: string): ValueTip => ({
    title,
    rows: sides
      .toSorted((a, b) => Number(a.second) - Number(b.second))
      .map(({ name, text, at }): TipRow => ({
        ...{ name, value: text },
        date: Number.isFinite(at) ? displayDay(at, locale) : undefined,
      })),
    note,
  })
  // The line below a value: both ends, or the other value where the two cannot be set side by side.
  function compared(title: string, used: Sourced, other: Sourced, scale = false) {
    const pair = [used, other]
    const apart = daysApart({ observedAt: used.at }, { observedAt: other.at })
    if (apart > comparableDays)
      return {
        text: t('dvsFrom', { value: other.text, date: shortDay(other.at, locale) }),
        tip: tip(title, pair, t('dvsApart', { days: apart, limit: comparableDays })),
      }
    if (scale)
      return {
        text: t('dvsOtherScale', { value: other.text }),
        tip: tip(title, pair, t('dvsScale')),
      }
    const [low, high] = pair.toSorted((a, b) => a.value - b.value)
    return {
      text: low!.text === high!.text ? t('dvsSame') : t('dvsRange', { from: low!.text, to: high!.text }),
      tip: tip(title, pair),
    }
  }
  // The same in one line, for a point of a small course.
  const from = (supplier: DataSupplier, at: number) =>
    supplierNames[supplier] + ' · ' + displayDay(at, locale)
  return { tip, compared, from }
}
