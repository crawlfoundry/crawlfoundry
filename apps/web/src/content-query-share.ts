import type { GoogleReport } from '@crawlfoundry/contracts/monitoring'
import type { QueryMatch } from './content-signals.ts'

// Only the present query/page pairs have prior readings. The result describes
// these pages, never the entire property or pages seen only in the prior period.
export function queryShare(report: GoogleReport, match: QueryMatch, compare: boolean) {
  const rows = [...match.pairs].flatMap(([path, row]) => (row?.impressions ? [{ path, row }] : []))
  function summarize(period: 'current' | 'previous') {
    let total = 0
    let maximum = 0
    let leader: string | null = null
    for (const { path, row } of rows) {
      const impressions = (period === 'current' ? row : row.previous)?.impressions
      if (impressions === undefined) return null
      total += impressions
      if (impressions === maximum) leader = null
      if (impressions > maximum) {
        leader = path
        maximum = impressions
      }
    }
    return total ? { total, leader } : null
  }
  const current = summarize('current')
  if (!current || rows.length < 2) return null
  const paired =
    compare &&
    report.previous &&
    (!report.partial || report.totals === 'direct') &&
    !report.limited?.includes('queryPage') &&
    !report.unavailable?.includes('queryPage') &&
    !report.limited?.includes('previous') &&
    rows.length === report.queryPages?.filter((row) => row.name === match.query.name).length
  const previous = paired ? summarize('previous') : null
  return {
    current,
    previous,
    changed: !!current.leader && !!previous?.leader && current.leader !== previous.leader,
  }
}
