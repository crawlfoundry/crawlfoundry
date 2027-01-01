import { z } from 'zod'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import { LinkGapReport, linkGapScope } from '@crawlfoundry/contracts/link-report'
import { MarketSelection } from '@crawlfoundry/contracts/market-library'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { utc } from './keyword-data-values.ts'

type Fields = Record<string, unknown>

// backlinks/domain_intersection: referring domains of the rival that link to
// none of the excluded targets. The excluded target is the domain itself, so
// every row is a domain that links to the rival but not to the domain.
export function linkGapParams(
  domain: string,
  rival: string | undefined,
  rows: number,
): { body: Fields; defaults: Fields; optional: Fields } {
  if (
    !rival ||
    WebsiteDomain.parse(domain) !== domain ||
    WebsiteDomain.parse(rival) !== rival ||
    belongsTo(rival, domain) ||
    belongsTo(domain, rival) ||
    !Number.isInteger(rows) ||
    rows < 1 ||
    rows > 1000
  )
    throw new Error('Invalid link gap request')
  const defaults = {
    exclude_targets: [domain],
    include_subdomains: true,
    exclude_internal_backlinks: true,
    rank_scale: 'one_thousand',
    intersection_mode: 'all',
    offset: 0,
  }
  return {
    body: { targets: { '1': rival }, ...defaults, limit: rows, order_by: ['1.backlinks,desc'] },
    defaults,
    optional: { filters: null, internal_list_limit: null, backlinks_status_type: null },
  }
}

const count = z.int().nonnegative()
const day = utc.transform((time) => new Date(time).toISOString().slice(0, 10))
const entry = z.object({
  target: z.string(),
  backlinks: count.nullish(),
  rank: count.max(1000).nullish(),
  referring_pages: count.nullish(),
  first_seen: day.nullish(),
  broken_backlinks: count.nullish(),
  backlinks_spam_score: z.int().min(0).max(100).nullish().catch(null),
})
const item = z.object({ domain_intersection: z.record(z.string(), entry.nullish()) })
const list = z.object({
  items_count: count,
  total_count: count.nullish(),
  items: z.array(z.unknown()).max(1000).nullable(),
})

export function readLinkGap(
  selection: MarketSelection,
  value: unknown,
  day: string,
  limit: number,
  rival: string | undefined,
): { report: LinkGapReport; total?: number; partial: boolean } {
  const { kind, domain, from, to, page } = MarketSelection.parse(selection)
  linkGapParams(domain, rival, limit)
  if (kind !== 'marketLinks' || page !== 1 || day < from || day > to)
    throw new Error('Invalid report scope')
  const data = list.parse(value)
  const items = data.items ?? []
  if (
    items.length !== data.items_count ||
    items.length > limit ||
    (data.total_count != null && data.total_count < items.length)
  )
    throw new Error('Invalid row count')
  let partial = false
  const seen = new Set<string>()
  const rows = items.flatMap((raw) => {
    const found = item.parse(raw).domain_intersection['1']
    const name = found?.target.toLowerCase()
    const host = name ? WebsiteDomain.safeParse(name) : undefined
    // A referring domain that is not a plain public host is withheld.
    if (
      !found ||
      !host?.success ||
      seen.has(host.data) ||
      belongsTo(host.data, domain) ||
      belongsTo(host.data, rival ?? '') ||
      (found.first_seen != null && found.first_seen > day)
    ) {
      partial = true
      return []
    }
    seen.add(host.data)
    return [
      {
        domain: host.data,
        links: found.backlinks ?? 0,
        ...(found.rank != null && { rank: found.rank }),
        ...(found.referring_pages != null && { pages: found.referring_pages }),
        ...(found.first_seen != null && { first: found.first_seen }),
        ...(found.broken_backlinks != null && { broken: found.broken_backlinks }),
        ...(found.backlinks_spam_score != null && { spam: found.backlinks_spam_score }),
      },
    ]
  })
  const report = LinkGapReport.parse({ type: 'linkGap', rival, rows })
  if (!linkGapScope(report, domain, day)) throw new Error('Invalid link gap data')
  const total = data.total_count
  if (total == null) return { report, partial: partial || items.length > 0 }
  return { report, total, partial: partial || rows.length < total }
}
