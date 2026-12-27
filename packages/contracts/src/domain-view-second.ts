import type { DomainData } from './data-suppliers.ts'
import { normalize, type Market } from './keywords.ts'
import type { LinkData } from './link-report.ts'
import type { DomainReportDocument } from './market-reports.ts'
import type { DomainKeyword } from './market-snapshots.ts'
import {
  emptyDocs,
  kpis,
  pageKey,
  pageList,
  rankedRows,
  type Docs,
  type Kpi,
  type PageRow,
} from './domain-view.ts'

// The domain overview of the second supplier in the shape every card already reads. Nothing is
// mixed here: a figure it does not have stays missing.
const day = (at: number) => new Date(at).toISOString().slice(0, 10)
type Report = DomainReportDocument['report']

export function secondDocs(
  data: DomainData | undefined,
  links: Pick<LinkData, 'summary'> | undefined,
  market: Market,
): Docs {
  const docs = emptyDocs()
  const report = (at: number, value: Report): DomainReportDocument => ({
    ...{ kind: 'domainReport', delivery: 'purchase', source: 'provider', partial: false },
    ...{ domain: data!.domain, date: day(at), market, report: value },
  })
  const { overview, keywords, competitors, history } = data ?? {}
  if (overview)
    docs.totals = report(overview.observedAt, {
      type: 'totals',
      rows: [{ organic: overview.value.organic, paid: overview.value.paid ?? undefined }],
    })
  if (history)
    docs.history = report(history.observedAt, {
      type: 'history',
      rows: history.value.flatMap(({ month, keywords, traffic }) =>
        keywords === null && traffic === null
          ? []
          : [{ month, organic: { keywords: keywords ?? undefined, traffic: traffic ?? undefined } }],
      ),
    })
  if (competitors)
    docs.rivals = report(competitors.observedAt, {
      type: 'rivals',
      rows: competitors.value.map(({ domain, commonKeywords, traffic }) => ({
        ...{ domain, intersections: commonKeywords },
        ...(traffic !== null && { full: { organic: { traffic } } }),
      })),
    })
  if (keywords) {
    const saved = keywords.value.length
    const total = overview ? Math.max(saved, overview.value.organic.keywords) : undefined
    docs.ranked = {
      ...{ kind: 'domainSnapshot', delivery: 'purchase', origin: 'snapshot', source: 'provider' },
      ...{ domain: data!.domain, date: day(keywords.observedAt), market, depth: 100, total },
      // Without a total nobody knows what is missing, and a row that was left out is missing.
      partial: total === undefined || total > saved || keywords.skipped > 0,
      rows: keywords.value.map((row) => rowOf(row, data!.domain)),
    }
  }
  if (links?.summary)
    docs.linkTotals = {
      ...{ kind: 'linkReport', delivery: 'purchase', source: 'provider', partial: false, market },
      ...{ domain: data?.domain ?? '', date: day(links.summary.observedAt) },
      report: {
        type: 'linkTotals',
        rows: [
          {
            links: links.summary.backlinks,
            domains: links.summary.refdomains,
            // The cards divide by ten. The scale itself stays the one of this supplier.
            ...(links.summary.domain_inlink_rank !== null && {
              rank: links.summary.domain_inlink_rank * 10,
            }),
          },
        ],
      },
    }
  return docs
}

function rowOf(
  row: NonNullable<DomainData['keywords']>['value'][number],
  domain: string,
): DomainKeyword {
  const { position, previousPosition: before } = row
  const known = row.volume !== null || row.difficulty !== null || row.cpc !== null
  return {
    phrase: row.keyword,
    organic: [
      {
        ...{ position, absolute: position, url: row.url ?? `https://${domain}/` },
        ...(row.url === null && { cut: true as const }),
        ...(row.newlyRanked
          ? { change: { state: 'new' as const } }
          : before !== null && {
              change: {
                state:
                  before > position
                    ? ('up' as const)
                    : before < position
                      ? ('down' as const)
                      : ('same' as const),
                previous: before,
              },
            }),
      },
    ],
    ...(row.traffic !== null && { traffic: row.traffic }),
    ...(known && {
      stats: {
        ...{ volume: row.volume, difficulty: row.difficulty, cpc: row.cpc },
        ...{ competition: null, intent: null, trend: [] },
      },
    }),
  }
}

// What the page shows while the second supplier's values are chosen. Lists it does not deliver
// keep the values at hand, so no card turns empty. Search intent and the elements of the result
// page are always those of the first supplier, and the page names it there.
export function shownDocs(first: Docs, second: Docs): Docs {
  const { ranked, totals, rivals } = second
  const own = new Map(first.ranked?.rows.map((row) => [normalize(row.phrase), row]))
  return {
    ...first,
    history: first.history ?? second.history,
    ...(totals && { totals }),
    ...(rivals && { rivals }),
    ...(ranked && {
      ranked: {
        ...ranked,
        rows: ranked.rows.map((row) => {
          const known = own.get(normalize(row.phrase))
          return {
            ...row,
            ...(known?.serpTypes && { serpTypes: known.serpTypes }),
            ...(row.stats && { stats: { ...row.stats, intent: known?.stats?.intent ?? null } }),
          }
        }),
      },
      // Pages follow from its keywords.
      ...{ totals, pages: undefined },
    }),
  }
}

// Every keyword of the domain is on the list, so what is counted from it is complete.
export const wholeList = (docs: Docs) => !!docs.ranked && !docs.ranked.partial

// Pages by address, to set one supplier beside the other.
export const pagesOf = (docs: Docs): Map<string, PageRow> =>
  new Map(
    pageList({ ...docs, linkPages: undefined }, rankedRows(docs.ranked)).map((p) => [pageKey(p.url), p]),
  )

export type SecondKpi = { value: number | null; at: number; months: Map<string, number> }
// Key figures of the second supplier by name, with their course by month.
export function secondKpis(
  second: Docs,
  data: DomainData | undefined,
  links: Pick<LinkData, 'summary'> | undefined,
  { span, from }: { span: number; from: string },
): Map<Kpi['key'], Kpi & SecondKpi> {
  return new Map(
    // The length of its keyword list is no count of its keywords.
    kpis({ ...second, ranked: undefined }, span, from).flatMap((k) => {
      const at = k.block === 'links' ? links?.summary?.observedAt : data?.overview?.observedAt
      const last = k.block === 'links' ? undefined : data?.history?.observedAt
      const observed = at ?? last
      if (k.value === null || observed === undefined) return []
      const field = k.key === 'traffic' || k.key === 'keywords' ? k.key : undefined
      const months = new Map(
        field &&
          data?.history?.value.flatMap((row) => {
            const value = row[field]
            return value === null ? [] : [[row.month.slice(0, 7), value] as const]
          }),
      )
      return [[k.key, { ...k, at: observed, months }]]
    }),
  )
}
