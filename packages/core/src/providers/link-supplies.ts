import { z } from 'zod'
import type { LinkPart } from '@crawlfoundry/contracts/data-suppliers'
import { belongsTo } from '@crawlfoundry/contracts/documents'
import {
  SuppliedAnchor,
  SuppliedDomain,
  SuppliedHistory,
  SuppliedLink,
  SuppliedSummary,
} from '@crawlfoundry/contracts/link-report'
import { publicUrl } from './keyword-data-values.ts'
import { shorten } from './dataforseo-maps.ts'
import type { Transport } from './provider-http.ts'
import { aside, readRows, seRankingGet, type SeRankingAnswer } from './seranking.ts'

// Fields and limits as documented at https://seranking.com/api/data/backlinks/.
export const linkBytes = 32 * 1024 * 1024
const paths = {
  summary: 'summary',
  links: 'all',
  domains: 'refdomains',
  anchors: 'anchors',
  history: 'history/count',
} as const

export const linkUnits = (part: LinkPart, limit: number) =>
  part === 'summary' ? 100 : part === 'history' ? 10 + limit : limit

type Request = { domain: string; part: LinkPart; limit: number; day: string }
// Both ends of the daily series are inclusive.
const start = ({ day, limit }: Request) =>
  new Date(Date.parse(day) - (limit - 1) * 86400000).toISOString().slice(0, 10)

export function submitLinks(send: Transport, key: string, request: Request) {
  const { domain, part, limit, day } = request
  const query = new URLSearchParams({ target: domain, mode: 'domain', output: 'json' })
  if (part === 'history') {
    query.set('date_from', start(request))
    query.set('date_to', day)
  } else if (part !== 'summary') query.set('limit', String(limit))
  // A small purchase brings the links from the strongest domains, not the newest ones.
  if (part === 'links') query.set('order_by', 'domain_inlink_rank')
  return seRankingGet(send, key, 'backlinks/' + paths[part], query)
}

const page = z
  .string()
  .transform((url) => publicUrl(url)?.url ?? z.NEVER)
  .pipe(SuppliedLink.shape.from)
const short = (most: number) => z.string().transform((value) => shorten(value, most))
const day = aside(SuppliedLink.shape.firstSeen)
const summary = z.object({
  summary: z.tuple([
    z.object({
      ...SuppliedSummary.shape,
      inlink_rank: aside(SuppliedSummary.shape.inlink_rank),
      domain_inlink_rank: aside(SuppliedSummary.shape.domain_inlink_rank),
      target: z.string(),
    }),
  ]),
})
const link = z
  .object({
    url_from: page,
    url_to: page,
    anchor: aside(short(300)),
    inlink_rank: aside(SuppliedLink.shape.inlink_rank),
    title: aside(short(200)),
    nofollow: aside(SuppliedLink.shape.nofollow),
    first_seen: day,
    last_visited: day,
  })
  .transform(({ url_from: from, url_to: to, first_seen: firstSeen, last_visited, ...row }) => ({
    ...{ from, to, ...row },
    ...{ firstSeen, lastVisited: last_visited },
  }))
const referrer = z
  .object({
    refdomain: SuppliedDomain.shape.refdomain,
    backlinks: SuppliedDomain.shape.backlinks,
    first_seen: day,
  })
  .transform(({ first_seen: firstSeen, ...row }) => ({ ...row, firstSeen }))
const anchor = z.object({ anchor: short(300), backlinks: SuppliedAnchor.shape.backlinks })
const change = z.object(SuppliedHistory.shape)
const list = <K extends string>(raw: unknown, name: K) =>
  z.looseObject({ [name]: z.unknown() }).parse(raw)[name]

export function readLinks(request: Request, answer: SeRankingAnswer) {
  if (answer.state !== 'answered' || Buffer.byteLength(answer.raw) > linkBytes) return null
  const { domain, part, limit, day } = request
  try {
    const raw: unknown = JSON.parse(answer.raw)
    switch (part) {
      case 'summary': {
        const [{ target, ...value }] = summary.parse(raw).summary
        return target === domain ? { rows: [value], skipped: 0 } : null
      }
      case 'links': {
        const own = link.refine((row) => belongsTo(new URL(row.to).hostname, domain))
        return readRows(list(raw, 'backlinks'), limit, own, (row) => row.from + '\n' + row.to)
      }
      case 'domains':
        return readRows(list(raw, 'refdomains'), limit, referrer)
      case 'anchors':
        return readRows(list(raw, 'anchors'), limit, anchor)
      case 'history': {
        const first = start(request)
        const asked = change.refine(({ date }) => date >= first && date <= day)
        return readRows(list(raw, 'new_lost_backlinks_count'), limit, asked, (row) => row.date)
      }
    }
  } catch {
    return null
  }
}
