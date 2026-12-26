import type { ReactNode } from 'react'
import { DataSupplier, supplierNames, type DomainPart } from '@crawlfoundry/contracts/data-suppliers'
import {
  bands,
  bandLabels,
  segmentBands,
  totalsRow,
  type Kpi,
  type PageRow,
  type Ranked,
} from '@crawlfoundry/contracts/domain-view'
import { pagesOf, wholeList } from '@crawlfoundry/contracts/domain-view-second'
import { rankedRows } from '@crawlfoundry/contracts/domain-view'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { Button, Segments, SourcedValue, type ValueTip } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { SupplierView } from './domain-second.ts'
import type { Shared } from './domain-view-model.ts'
import { euro } from './order-money.tsx'
import { sourced, useCompared, displayDay } from './supplied-figures.ts'
import { SecondOrder } from './supplied-order.tsx'
import { firstDay, FromFirst } from './supplied-title.tsx'

// Where the values of two suppliers meet in the domain overview. Everything here stays silent
// while only one supplier is connected.
type Supplied = NonNullable<Shared['supplied']>
export const firstColor = 'var(--viz-info)'
export const secondColor = 'var(--viz-domain-5)'
const partLabel = {
  overview: 'dvModTotals',
  keywords: 'dvModRanked',
  competitors: 'dvModRivals',
  history: 'dvModHistory',
} as const

export function SupplierSwitch({
  shown,
  pick,
}: {
  shown: SupplierView
  pick: (view: SupplierView) => void
}) {
  const { t } = usePage()
  return (
    <Segments
      label={t('dvsWhose')}
      value={shown}
      change={pick}
      options={[
        ...DataSupplier.options.map((value) => ({ value, label: supplierNames[value] })),
        { value: 'both' as const, label: t('dvsBoth') },
      ]}
    />
  )
}

export function SecondDomainOrder({
  shared,
  supplied,
  kind,
}: {
  shared: Shared
  supplied: Supplied
  kind: 'compare' | 'refresh' | 'first'
}) {
  const { t } = usePage()
  const { stored, load, buy, held, has, at } = supplied
  const label = { compare: 'kdoCompare', refresh: 'kdoRefresh', first: 'dsoFetch' } as const
  return (
    <SecondOrder
      name={['domain', shared.domain, shared.market.market, supplied.version]}
      load={async () => {
        const terms = await load()
        const named = (parts: typeof terms.due) => parts.map((part) => t(partLabel[part]))
        return { ...terms, due: named(terms.due), current: named(terms.current) }
      }}
      {...{ buy, stored }}
      label={t(label[kind])}
      title={kind === 'compare' ? t('kdoCompareTitle') : undefined}
      subject={shared.domain}
      stays={held ? at.dataforseo : undefined}
      replaces={has ? at.seranking : undefined}
      variant={kind === 'first' ? 'primary' : kind === 'compare' ? 'ghost' : 'plain'}
      icon={kind === 'compare' ? 'compare' : kind === 'first' ? 'download' : 'refresh'}
    />
  )
}

// The same place offers further values first and then the choice between both.
export function CompareSlot({ shared }: { shared: Shared }) {
  const { t, locale, site } = usePage()
  const { supplied } = shared
  if (!supplied) return null
  const { both, has, held, shown, renews, pick, stored } = supplied
  const refresh = has && renews === 'seranking' && site.canStart && (
    <SecondDomainOrder shared={shared} supplied={supplied} kind="refresh" />
  )
  if (both)
    return (
      <>
        {refresh}
        <SupplierSwitch shown={shown} pick={pick} />
      </>
    )
  if (held)
    return site.canStart || stored.running ? (
      <SecondDomainOrder shared={shared} supplied={supplied} kind="compare" />
    ) : null
  return (
    <>
      {refresh}
      {has && shared.canBuy && shared.due.length > 0 && (
        <span className="kl-priced">
          <Button variant="ghost" icon="compare" disabled={shared.busy} onClick={shared.buyAll}>
            {t('kdoCompare')}
          </Button>
          <span className="kl-price">
            {t('ppAtMostPrice', { price: euro(shared.dueCents, locale) })}
          </span>
        </span>
      )}
    </>
  )
}

export function AsOf({ shared: { supplied } }: { shared: Shared }) {
  const { t, locale } = usePage()
  if (!supplied?.has) return null
  const { at, main, other, both, shown } = supplied
  const date = displayDay(at[main], locale)
  return (
    <p className="sub">
      {both && shown === 'both'
        ? t('dvsAsOfTwo', { date, other: displayDay(at[other], locale) })
        : t('dvsAsOf', { date })}
    </p>
  )
}

// Cards the second supplier has no values for keep the ones of the first and name it.
export function Filled({
  shared: { supplied },
  part,
  children,
}: {
  shared: Shared
  part?: DomainPart
  children: ReactNode
}) {
  const own = part && supplied?.data?.[part]
  return <FromFirst value={own ? undefined : firstDay(supplied)}>{children}</FromFirst>
}

export type ShownKpi = Kpi & {
  tip?: ValueTip | undefined
  // What the other supplier says: the line below the value and its course by month.
  second?: { text: string; tip: ValueTip } | undefined
  course?: (day: string) => number | null
  // The value comes from the second supplier.
  foreign?: boolean
  // Only the first supplier has it, while the values of the other one were chosen.
  only?: boolean
}
// The key figures on display. A figure the chosen supplier lacks keeps the value of the other one.
export function useShownKpis(
  shared: Shared,
  title: (key: Kpi['key']) => string,
  format: (key: Kpi['key'], value: number) => string,
): ShownKpi[] {
  const { tip, compared } = useCompared()
  const { figures, supplied, docs } = shared
  if (!supplied) return figures
  const day = (k: Kpi) => {
    const first = supplied.main === 'seranking' ? supplied.beside : docs
    const date = k.block === 'links' ? first.linkTotals?.date : first.totals?.date
    return date ? Date.parse(date) : supplied.at.dataforseo
  }
  return figures.map((first) => {
    const name = title(first.key)
    const other = supplied.figures.get(first.key)
    const side = (supplier: DataSupplier, value: number, at: number) =>
      sourced(supplier, value, format(first.key, value), at)
    const own = first.value === null ? undefined : side('dataforseo', first.value, day(first))
    const far = other?.value == null ? undefined : side('seranking', other.value, other.at)
    const foreign = !!far && (!own || supplied.main === 'seranking')
    const used = foreign ? far : own
    if (!used) return first
    const against = foreign ? own : far
    const shown = foreign ? other! : first
    return {
      ...shown,
      foreign,
      only: !foreign && supplied.shown === 'seranking',
      // A course the chosen supplier has not measured yet is drawn from the other one.
      ...(foreign && shown.series.length < 2 && { series: [] }),
      tip: tip(name, against ? [used, against] : [used]),
      second: against && compared(name, used, against, first.key === 'authority'),
      course: foreign
        ? monthly(first.series.map((p) => [p.day.slice(0, 7), p.value]))
        : monthly([...(other?.months ?? [])]),
    }
  })
}
const monthly = (rows: [string, number][]) => {
  const months = new Map(rows)
  return (day: string) => months.get(day.slice(0, 7)) ?? null
}

// Whose list a card shows, when it was measured, and whether the other supplier has one too. Each
// list has its own day, which is not the one of the key figures.
type Listed = 'keywords' | 'competitors' | 'pages' | 'bands'
function listOf(supplied: Supplied, part: Listed) {
  const { main, other, docs, beside, data } = supplied
  const second = data?.[part === 'competitors' ? 'competitors' : 'keywords']
  // Without a list of its own the one of the first supplier stays.
  const from: DataSupplier = main === 'seranking' && !second ? 'dataforseo' : main
  const first = main === 'seranking' ? beside : docs
  const document =
    part === 'competitors'
      ? first.rivals
      : (part === 'pages' && first.pages) ||
        (part === 'bands' && segmentBands(totalsRow(first)?.organic) && first.totals) ||
        first.ranked
  const day = Date.parse(document?.date ?? '')
  const at = {
    dataforseo: Number.isFinite(day) ? day : supplied.at.dataforseo,
    seranking: second?.observedAt ?? supplied.at.seranking,
  }
  const both = supplied.both && from === main && !!(other === 'seranking' ? second : document)
  return { from, other, beside, both, at }
}

// How many keywords the other supplier counts per band, while both are on display. Only a
// complete list can be counted.
export function useSecondBands({ supplied }: Shared, active: boolean) {
  if (!active || supplied?.shown !== 'both') return undefined
  const { beside, other, both, from, at } = listOf(supplied, 'bands')
  if (!both || (other === 'seranking' && !wholeList(beside))) return undefined
  const values = bands(beside, rankedRows(beside.ranked), 'keywords')
  return values && { values, supplier: other, at: at[other], from, since: at[from] }
}
export type SecondBands = NonNullable<ReturnType<typeof useSecondBands>>
export function BandValue({
  index,
  text,
  second,
  shared,
}: {
  index: number
  text: string
  second: SecondBands
  shared: Shared
}) {
  const { t } = usePage()
  const { tip } = useCompared()
  const value = second.values[index]!
  const shown = shared.fmt.big(value)
  return (
    <SourcedValue
      mark
      tip={tip(t('dvPosition') + ' ' + bandLabels[index], [
        sourced(second.from, 0, text, second.since),
        sourced(second.supplier, value, shown, second.at),
      ])}
    >
      {shown}
    </SourcedValue>
  )
}

type PageField = 'traffic' | 'keywords'
// A figure of a page with its source and, below it, what the other supplier says.
export function usePageSource(shared: Shared) {
  const { t } = usePage()
  const { tip, compared } = useCompared()
  const { supplied } = shared
  if (!supplied)
    return Object.assign((_: PageRow, __: PageField, value: ReactNode) => value, { ranges: false })
  const { from, other, beside, at, both } = listOf(supplied, 'pages')
  // Counted from keywords, so both lists have to be complete.
  const comparable = both && [beside, supplied.docs].every((docs) => !!docs.pages || wholeList(docs))
  const pages = comparable ? pagesOf(beside) : new Map<string, PageRow>()
  const read = (page: PageRow, field: PageField, value: ReactNode) => {
    const own = page[field]
    if (own == null) return value
    const title = t(field === 'traffic' ? 'dvTraffic' : 'dvKeywords')
    const show = field === 'traffic' ? shared.fmt.big : shared.fmt.int
    const used = sourced(from, own, show(own), at[from])
    const far = pages.get(page.path)?.[field]
    const first = <SourcedValue tip={tip(title, [used])}>{value}</SourcedValue>
    if (far == null) return first
    const second = compared(title, used, sourced(other, far, show(far), at[other]))
    return (
      <span className="src-two">
        {first}
        <small>
          <SourcedValue mark tip={second.tip}>
            {second.text}
          </SourcedValue>
        </small>
      </span>
    )
  }
  return Object.assign(read, { ranges: comparable })
}

const keywordFields = { volume: 'dvsVolume', traffic: 'dvTraffic', difficulty: 'dvsDifficulty' } as const
// The source of a keyword's figure. The table is narrow, so both values stand in the tip.
export function useKeywordSource(shared: Shared) {
  const { t } = usePage()
  const { tip, compared } = useCompared()
  const { supplied } = shared
  if (!supplied) return undefined
  const { from, other, beside, at, both } = listOf(supplied, 'keywords')
  const far = new Map(
    both ? rankedRows(beside.ranked).map((row) => [normalize(row.phrase), row]) : undefined,
  )
  return (row: Ranked, field: keyof typeof keywordFields, value: ReactNode) => {
    const own = row[field]
    if (own == null) return value
    const title = t(keywordFields[field])
    const used = sourced(from, own, shared.fmt.big(own), at[from])
    const next = far.get(normalize(row.phrase))?.[field]
    return (
      <SourcedValue
        tip={
          next == null
            ? tip(title, [used])
            : compared(
                title,
                used,
                sourced(other, next, shared.fmt.big(next), at[other]),
                field === 'difficulty',
              ).tip
        }
      >
        {value}
      </SourcedValue>
    )
  }
}

// A figure of a competitor with its source, and the other supplier's beside it in the tip.
export function useRivalSource(shared: Shared) {
  const { t } = usePage()
  const { tip, compared } = useCompared()
  const { supplied } = shared
  if (!supplied) return (_: { domain: string }, __: number | undefined, value: ReactNode) => value
  const { from, other, beside, at, both } = listOf(supplied, 'competitors')
  const report = both && beside.rivals?.report
  const far = new Map(
    report && report.type === 'rivals'
      ? report.rows.map((row) => [row.domain, row.intersections])
      : undefined,
  )
  return (rival: { domain: string }, own: number | undefined, value: ReactNode) => {
    if (own === undefined) return value
    const title = t('dvSharedKeywords')
    const used = sourced(from, own, shared.fmt.int(own), at[from])
    const next = far.get(rival.domain)
    return (
      <SourcedValue
        tip={
          next === undefined
            ? tip(title, [used])
            : compared(title, used, sourced(other, next, shared.fmt.int(next), at[other])).tip
        }
      >
        {value}
      </SourcedValue>
    )
  }
}
