import { belongsTo } from '@crawlfoundry/contracts/documents'
import { comparable, type DomainSample, type MeasuredRow } from './domains-data.ts'

function position(reading: MeasuredRow['latest'], index: number) {
  return reading.observed?.[index] === false ? undefined : reading.ranks[index]
}

// Both sources have already validated the URLs with PublicPage. Bind each
// best page to its own host and reading before claiming a change of URL.
function page(reading: MeasuredRow['latest'], index: number, domain: string) {
  const value = reading.urls?.[index]
  if (!value || position(reading, index) == null) return
  const url = URL.parse(value)
  return url && belongsTo(url.hostname, domain) ? url.href : undefined
}

export function matrixRows(data: DomainSample) {
  return data.rows.flatMap((row) => {
    const previous = comparable(row)
    if (!previous) return []
    const cells = data.domains.map((domain, index) => {
      const before = position(previous, index)
      const now = position(row.latest, index)
      const from = page(previous, index, domain)
      const to = page(row.latest, index, domain)
      return {
        domain,
        before,
        now,
        change: from && to && from !== to ? { from, to } : null,
      }
    })
    if (!cells.some(({ before, now }) => before !== undefined && now !== undefined)) return []
    return [{ phrase: row.phrase, previous, latest: row.latest, cells }]
  })
}
