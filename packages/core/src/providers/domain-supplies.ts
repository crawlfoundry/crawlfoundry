import { z } from 'zod'
import {
  DomainValues,
  type DomainDataQuery,
  type DomainPart,
} from '@crawlfoundry/contracts/data-suppliers'
import { publicUrl } from './keyword-data-values.ts'
import { seRankingSource } from './keyword-supplies.ts'
import type { Transport } from './provider-http.ts'
import { aside, readRows, seRankingGet, type SeRankingAnswer } from './seranking.ts'

// Fields and limits as documented at https://seranking.com/api/data/domain-analysis/.
export const domainUnits = 100
export const domainBytes = 8 * 1024 * 1024
const paths = {
  overview: 'overview/db',
  keywords: 'keywords',
  competitors: 'competitors',
  history: 'overview/history',
}
const totals = z.object({
  keywords_count: z.int().nonnegative(),
  traffic_sum: z.int().nonnegative(),
})
const estimate = (row: z.infer<typeof totals>) => ({
  keywords: row.keywords_count,
  traffic: row.traffic_sum,
})
const figures = totals.transform(estimate)
// price_sum is never read, its currency is not documented for these requests.
const overview = z
  .object({ organic: figures, adv: aside(figures) })
  .transform(({ organic, adv }) => ({ organic, paid: adv }))
const ranked = DomainValues.keywords.element.shape
const keyword = z
  .object({
    keyword: ranked.keyword,
    position: ranked.position,
    // Documented: null for a new keyword.
    prev_pos: ranked.previousPosition.optional().catch(undefined),
    url: aside(z.string().transform((url) => publicUrl(url)?.url ?? null)).pipe(ranked.url.catch(null)),
    volume: aside(ranked.volume),
    difficulty: aside(ranked.difficulty),
    traffic: aside(ranked.traffic),
    // Documented in US dollars for this list only.
    cpc: aside(z.number().nonnegative().max(1000000)),
  })
  .transform(({ prev_pos: previous, cpc, ...row }) => ({
    ...row,
    previousPosition: previous ?? null,
    newlyRanked: previous === undefined ? null : previous === null,
    cpc: cpc === null ? null : { minor: Math.round(cpc * 100), currency: 'USD' as const },
  }))
const rival = DomainValues.competitors.element.shape
const competitor = z
  .object({
    domain: rival.domain,
    common_keywords: rival.commonKeywords,
    traffic_sum: aside(rival.traffic),
  })
  .transform((row) => ({
    domain: row.domain,
    commonKeywords: row.common_keywords,
    traffic: row.traffic_sum,
  }))
const monthly = totals
  .extend({ year: z.int().min(1000).max(9999), month: z.int().min(1).max(12) })
  .transform((row) => ({
    month: row.year + '-' + String(row.month).padStart(2, '0') + '-01',
    ...estimate(row),
  }))

export function submitDomain(
  send: Transport,
  key: string,
  { domain, market }: z.infer<typeof DomainDataQuery>,
  part: DomainPart,
) {
  const query = new URLSearchParams({ source: seRankingSource(market), domain })
  if (part === 'keywords') query.set('limit', '1000')
  return seRankingGet(send, key, 'domain/' + paths[part], query)
}

export function readDomain(part: DomainPart, answer: SeRankingAnswer) {
  if (answer.state !== 'answered' || Buffer.byteLength(answer.raw) > domainBytes) return null
  try {
    const raw: unknown = JSON.parse(answer.raw)
    if (part === 'overview') return { value: overview.parse(raw), skipped: 0 }
    const list =
      part === 'keywords'
        ? readRows(raw, 1000, keyword)
        : part === 'competitors'
          ? readRows(raw, 500, competitor)
          : readRows(raw, 1200, monthly, (row) => row.month)
    return list && { value: list.rows, skipped: list.skipped }
  } catch {
    return null
  }
}
