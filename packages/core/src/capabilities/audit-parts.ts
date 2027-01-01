import type { z } from 'zod'
import { UrlId } from '@crawlfoundry/contracts/access'
import type { FindingRow, RunRef, TrafficBasis } from '@crawlfoundry/contracts/agent/audit'
import type { Run } from '@crawlfoundry/contracts/agent/audit-api'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { Rule, fileRules } from '@crawlfoundry/contracts/evidence'
import { addresses, auditRuns, runService } from '../index.ts'
import { wrong } from './execute.ts'
import { pages } from './paging.ts'
import type { Call } from './registry.ts'

// What the capabilities of the Site Audit share.
export async function missingAudit(
  { db, actor, site }: Pick<Call, 'db' | 'actor' | 'site'>,
  audit?: string,
) {
  if (audit && audit !== 'latest') return
  if ((await auditRuns(db, actor, site.id, { limit: 1 })).total) return
  const active = await runService(db).list(actor, site.id, {
    kinds: ['audit'],
    states: ['queued', 'running'],
    limit: 1,
  })
  const next = active.items.length
    ? 'Wait for the first audit to finish.'
    : 'No completed audit yet. Use audit_start to begin one.'
  return [{ fields: ['run'], reason: 'not_measured' as const, next }]
}

// Only counts of affected elements, links or pages are occurrences.
const occurrences = new Set([
  'security_headers',
  'external_link_broken',
  'external_link_redirect',
  'external_link_insecure',
  'external_anchor_empty',
  'link_environment',
  'link_redirect_broken',
  'link_self',
  'links_navigation_only',
  'sitemap_redirect',
  'sitemap_error',
  'sitemap_blocked',
  'sitemap_unreadable',
  'hreflang_duplicate',
  'hreflang_canonical',
  'rendered_links_delta',
  'render_script_error',
  'render_resource_blocked',
  'link_http_internal',
  ...fileRules,
  'device_links_missing',
  'device_structured_missing',
  'title_multiple',
  'description_multiple',
  'heading_multiple',
  'alt_missing',
  'canonical_multiple',
  'jsonld_malformed',
  'title_duplicate',
  'description_duplicate',
  'heading_duplicate',
  'content_duplicate',
  'hreflang_target',
  'hreflang_return',
  'hreflang_invalid',
  'link_broken',
  'link_redirect',
  'link_noindex',
  'link_canonical',
  'link_nofollow',
  'anchor_empty',
  'anchor_generic',
  'anchor_conflict',
  'links_weak',
  'image_unsized',
  'mixed_content',
  'form_insecure',
  'link_script',
  'structured_fields',
  'structured_untyped',
])
export const findingCount = (rule: string, count: number) =>
  occurrences.has(rule) && count > 0 ? { count } : {}

export const paths = addresses.sitePaths
export const time = (value: number | null | undefined) => (value ? instant(value) : null)
export const runOf = (run: RunRef): z.infer<typeof Run> => ({
  id: run.auditId,
  number: run.number,
  at: instant(run.checkedAt),
  pages: run.pagesChecked,
  pageLimit: run.pageLimit,
  complete: run.coverage === 'complete',
  details: run.details,
  ...(run.assets && { assets: run.assets }),
})
// Every answer about one run says when it was measured and opens the same view.
export const about = (run: RunRef, ...view: string[]) => ({
  asOf: run.checkedAt,
  source: 'crawl' as const,
  link: paths.auditRun(run.number, ...view),
})
export const comparedAbout = ({ before, after }: { before: RunRef; after: RunRef }) => ({
  asOf: after.checkedAt,
  source: 'crawl' as const,
  link: paths.auditCompare(before.number, after.number),
})
// A row without fields that only the app needs.
export function without<T extends object, K extends keyof T>(row: T, ...fields: K[]) {
  const rest = { ...row }
  for (const field of fields) delete (rest as Partial<T>)[field]
  return rest as Omit<T, K>
}
export const pageRef = <T extends { urlId: string; path: string }>({ urlId, ...page }: T) => ({
  id: urlId,
  ...page,
})
export function ruleOf(name: string): Rule {
  const found = Rule.safeParse(name)
  if (!found.success) throw wrong('rule', 'invalid_value')
  return found.data
}
export const place = (page: string | undefined) => {
  if (page === undefined) return {}
  const id = UrlId.safeParse(page.toLowerCase())
  return id.success ? { pageId: id.data } : { url: page }
}
export const findingOf = ({ change, since, ...row }: FindingRow) => ({
  rule: row.rule,
  title: row.title,
  severity: row.severity,
  category: row.category,
  pages: row.pages,
  change: change?.pages ?? null,
  move: change?.move ?? null,
  since: time(since?.checkedAt),
})
// Clicks beside pages of a run: where they come from, or why they are missing.
export const trafficOf = (traffic: TrafficBasis, ...fields: string[]) =>
  'missing' in traffic
    ? { missing: [{ fields: fields.map((name) => 'items.' + name), reason: traffic.missing }] }
    : {
        source: 'mixed' as const,
        period: { period: traffic.period, compare: traffic.compare },
      }

type Row<R> = R extends { items: (infer T)[] } ? T : never
// The services read windows that begin at a multiple of their size. first carries what
// the answer says beside its rows, also when it has none and names the reason instead.
export async function windowed<R extends object>(
  { page }: Pick<Call, 'page'>,
  load: (range: { limit: number; offset: number }) => Promise<R>,
) {
  const parts: R[] = []
  const found = await pages<Row<R>>(
    page,
    500,
    async (number, size) => {
      const part = await load({ limit: size, offset: (number - 1) * size })
      parts.push(part)
      return listed(part) ? part : none
    },
    1,
  )
  const [first] = parts
  if (!first) throw new Error('A list was not read')
  return { ...found, first }
}
const none = { items: [], total: 0 }
const listed = (part: object): part is { items: never[]; total: number } => 'items' in part
