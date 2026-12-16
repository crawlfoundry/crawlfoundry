import { sameMarket, type Index, type Stored } from '@crawlfoundry/contracts/documents'
import type { DomainReport } from '@crawlfoundry/contracts/domain-report'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { catalogEntries, monthly, reportBody, type ReportScope } from './market-report-data.ts'

// One chart stays readable with the website and up to four competitors.
export const trendLimit = 5
export type TrendMetric = 'traffic' | 'keywords'
export type HistoryRow = Extract<DomainReport, { type: 'history' }>['rows'][number]
export type TrendEntry = {
  domain: string
  // null: no saved history in the period. The domain stays in the legend as missing.
  history: { id: string; date: string; partial: boolean; rows: HistoryRow[] } | null
}

export function trendDomains(own: string, rivals: readonly string[]) {
  const all = [...new Set([own, ...rivals])]
  return { shown: all.slice(0, trendLimit), omitted: all.slice(trendLimit) }
}

// The newest saved history of exactly this workspace, domain and market. `null` means none is
// saved. `undefined` rejects an answer with foreign or mismatched entries.
export function newestHistory(index: Index, workspaceId: string, domain: string, market: Market) {
  if (
    index.workspaceId !== workspaceId ||
    index.items.some(
      (item) =>
        item.workspaceId !== workspaceId ||
        item.kind !== 'domainReport' ||
        item.reportType !== 'history' ||
        item.snapshot?.domain !== domain ||
        !sameMarket(item.snapshot.market, market),
    )
  )
    return undefined
  return catalogEntries(index.items, 'history')[0] ?? null
}

// The saved body must match the requested workspace, document, target, market and period.
export function historyRows(doc: Stored, workspaceId: string, id: string, scope: ReportScope) {
  const body = reportBody(doc, workspaceId, id, 'history', scope)
  if (!body || body.kind !== 'domainReport' || body.report.type !== 'history') return null
  return { id, date: body.date, partial: body.partial, rows: body.report.rows }
}

const read = (row: HistoryRow, metric: TrendMetric) =>
  (metric === 'traffic' ? row.organic?.traffic : row.organic?.keywords) ?? null

// One row per calendar month from the earliest to the latest saved month of any domain.
// A month without a value stays null for that domain and never becomes 0.
export function trendTable(entries: readonly TrendEntry[], metric: TrendMetric) {
  const found = entries.map(
    ({ history }) => new Map(history?.rows.map((row) => [row.month.slice(0, 7), row]) ?? []),
  )
  const months = [...new Set(found.flatMap((rows) => [...rows.keys()]))].toSorted()
  return monthly(months, (month) => month).map(({ month }) => ({
    month,
    values: found.map((rows) => {
      const row = rows.get(month)
      return row ? read(row, metric) : null
    }),
  }))
}

// Connected runs of known values. A gap ends a run, so lines never bridge missing months.
export function trendRuns(values: readonly (number | null)[]) {
  const runs: { start: number; values: number[] }[] = []
  let run: { start: number; values: number[] } | undefined
  values.forEach((value, index) => {
    if (value === null) run = undefined
    else if (run) run.values.push(value)
    else runs.push((run = { start: index, values: [value] }))
  })
  return runs
}
