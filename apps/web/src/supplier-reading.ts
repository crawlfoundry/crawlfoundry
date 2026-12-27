import { supplierNames, type DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import type { FigureSource } from '@crawlfoundry/contracts/rankings'

export type Reading = NonNullable<KeywordRow['metrics']>
type Measurer = Pick<FigureSource, 'source' | 'supplier'>

// leading: whose figures count first. picked: the one a person chose, whose figures stand alone.
export type Suppliers = { leading: DataSupplier; picked?: DataSupplier | undefined }

type Observed = { observedAt: number }
const day = 86400000
// How many rows of a list the second supplier is asked for.
export const rowLimits = [100, 1000, 5000, 10000] as const
// Whether a stored list already holds what a purchase of that many rows would bring. A list that
// ends between two limits is the whole one. One that ends at a limit was cut there.
export const holdsRows = (list: { total: number; skipped: number }, limit: number) => {
  const delivered = list.total + list.skipped
  return delivered >= limit || !rowLimits.some((most) => most === delivered)
}
// Values further apart describe different times, so they are named one by one instead of as a range.
export const comparableDays = 45
export const daysApart = (a: Observed, b: Observed) =>
  Math.round(Math.abs(a.observedAt - b.observedAt) / day)
// Undefined: a figure somebody entered or imported, or one from the keyword research.
export const supplierOf = (reading: Measurer): DataSupplier | undefined =>
  reading.source !== 'provider' ? undefined : (reading.supplier ?? 'dataforseo')
// Its name, empty for a figure somebody entered.
export const supplierNameOf = (reading: Measurer) => {
  const supplier = supplierOf(reading)
  return supplier ? supplierNames[supplier] : ''
}
// A list of the first supplier, the only one that sells keyword gaps.
export const boughtOn = (day: string | undefined): FigureSource | undefined =>
  day ? { source: 'provider', observedAt: new Date(day + 'T12:00').getTime() } : undefined
export const isSecond = (reading: Reading | null | undefined) =>
  !!reading && supplierOf(reading) === 'seranking'
// The difficulty of both suppliers is measured differently. Everything not from the second one
// counts as the scale of the first.
export const otherScale = (reading: Reading | null | undefined, suppliers: Suppliers | undefined) =>
  !!reading &&
  reading.value.difficulty !== null &&
  !!suppliers &&
  !suppliers.picked &&
  isSecond(reading) !== (suppliers.leading === 'seranking')
