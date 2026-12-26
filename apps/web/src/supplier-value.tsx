import { createContext, useContext, type ReactNode } from 'react'
import { SourcedValue, type TipRow, type ValueTip } from '@crawlfoundry/ui'
import { supplierNames, suppliedLasts } from '@crawlfoundry/contracts/data-suppliers'
import type { KeywordRow, Statistics } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { isSecond, otherScale, supplierOf, type Reading, type Suppliers } from './supplier-reading.ts'
import { displayDay, useCompared, type Sourced } from './supplied-figures.ts'
import { currency, readingLabel } from './keyword-library-data.ts'
import type { Label, Locale } from './messages.ts'

// Who measured a figure. Everything here stays silent while only one supplier measured keywords of
// the website, so the page looks as it always did.
export type SuppliedFigure = 'volume' | 'difficulty' | 'cpc' | 'competition'
const titles = {
  volume: 'dvsVolume',
  difficulty: 'dvsDifficulty',
  cpc: 'dvsPrice',
  competition: 'dvsCompetition',
} as const satisfies Record<SuppliedFigure, Label>

const Known = createContext<Suppliers | undefined>(undefined)
export const SuppliersProvider = Known.Provider
export const useSuppliers = () => useContext(Known)

const day = 86400000
function figure(value: Statistics, field: SuppliedFigure, locale: Locale) {
  if (field === 'cpc') return value.cpc ? currency(value.cpc, locale) : null
  const number = value[field]
  return number === null ? null : number.toLocaleString(locale)
}
const amount = (value: Statistics, field: SuppliedFigure) =>
  field === 'cpc' ? value.cpc?.minor : value[field]

// The texts of the tips, always with the first supplier on top.
export function useSourceTips() {
  const { t, locale } = usePage()
  const line = (reading: Reading, value: string, look?: string): TipRow => {
    const supplier = supplierOf(reading)
    return {
      name: supplier ? supplierNames[supplier] : t(readingLabel(reading.source)),
      value,
      date: displayDay(reading.observedAt, locale),
      look,
    }
  }
  const tipOf = (field: SuppliedFigure, readings: Reading[], note?: string): ValueTip => ({
    title: t(titles[field]),
    rows: readings.flatMap((reading) => {
      const value = figure(reading.value, field, locale)
      return value === null ? [] : [line(reading, value)]
    }),
    note,
  })
  // The lower and the upper end, or the value on the other scale. Nothing without a second value.
  const { compared } = useCompared()
  function beside(field: SuppliedFigure, used: Reading, other: Reading | null | undefined) {
    if (!other) return undefined
    const [a, b] = [amount(used.value, field), amount(other.value, field)]
    if (a == null || b == null) return undefined
    if (field === 'cpc' && used.value.cpc?.currency !== other.value.cpc?.currency) return undefined
    const side = (reading: Reading, value: number): Sourced => ({
      ...{ name: line(reading, '').name, second: isSecond(reading), at: reading.observedAt, value },
      text: figure(reading.value, field, locale)!,
    })
    return compared(t(titles[field]), side(used, a), side(other, b), field === 'difficulty')
  }
  return { tipOf, beside, line }
}

// A figure of the keyword table with its source, and below it what the other supplier says.
export function SourcedFigure({
  row,
  field,
  derived = false,
  children,
}: {
  row: KeywordRow
  field: SuppliedFigure
  // A figure worked out from this one, such as the potential clicks: its source, no range.
  derived?: boolean
  children: ReactNode
}) {
  const { t, locale } = usePage()
  const suppliers = useSuppliers()
  const { tipOf, beside } = useSourceTips()
  if (!suppliers) return <>{children}</>
  const used = row.metrics
  const silent = row.suppliers?.silentAt
  if (used?.value[field] == null) {
    if (field !== 'volume' || derived || suppliers.picked || silent == null) return <>{children}</>
    const empty = t('dvsEmpty')
    return (
      <SourcedValue
        mark
        quiet
        tip={{
          title: t('dvsChecked', { date: displayDay(silent, locale) }),
          rows: [supplierNames.dataforseo, supplierNames.seranking].map((name) => ({
            name,
            value: empty,
          })),
          note: t('dvsAgain', { date: displayDay(silent + suppliedLasts.unknown * day, locale) }),
        }}
      >
        {t('dvsNoData')}
      </SourcedValue>
    )
  }
  const other = row.suppliers?.other
  const filled =
    !suppliers.picked && suppliers.leading === 'dataforseo' && isSecond(used) && !other?.value.volume
  const foreign = field === 'difficulty' && otherScale(used, suppliers)
  const tip = tipOf(
    field,
    [used],
    foreign
      ? t('dvsScaleApart', { supplier: supplierNames[suppliers.leading] })
      : filled && field === 'volume'
        ? t('dvsFilled', { supplier: supplierNames.dataforseo })
        : undefined,
  )
  const main = (
    <SourcedValue
      tip={tip}
      mark={
        !suppliers.picked && supplierOf(used) !== suppliers.leading && supplierOf(used) !== undefined
      }
    >
      {children}
    </SourcedValue>
  )
  const second = derived || suppliers.picked ? undefined : beside(field, used, other)
  if (!second) return main
  return (
    <span className="src-two">
      {main}
      <small>
        <SourcedValue mark tip={second.tip}>
          {second.text}
        </SourcedValue>
      </small>
    </span>
  )
}
