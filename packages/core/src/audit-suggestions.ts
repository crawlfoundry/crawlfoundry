import { z } from 'zod'
import { ReviewReason, type ReviewHold } from '@crawlfoundry/contracts/task-work'
import type { AuditId, UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Missing } from '@crawlfoundry/contracts/agent/common'
import type { FindingPages } from '@crawlfoundry/contracts/agent/audit'
import { pageAddress, WorkList, type CreatePackage, type Rule } from '@crawlfoundry/contracts/evidence'
import { findingTitle } from '@crawlfoundry/contracts/audit-export'
import { auditReader, evidence, taskWork, type Database, type Principal } from '@crawlfoundry/database'
import { auditIssue } from './action-evidence.ts'
import { templateOf } from './audit-performance.ts'
import { auditFindingPages, auditOverview } from './audit-reader.ts'
import { digest } from './digest.ts'
import { Fault } from './fault.ts'
import { allWindows } from './listing.ts'
import { siteLocale } from './market-access.ts'
import { moduleQuery } from './modules.ts'
import { partOf } from './person-or-grant.ts'

export type AuditSuggestion = {
  title: string
  finding: CreatePackage
  path: string
  status: number | null
  fresh: boolean
  cluster?: string
  related?: AuditSuggestion[]
}

// A missing element needs the same work across templates. Other repairs
// need the same page type. A shared path pattern never proves a broken target.
const shared = new Set<Rule>([
  'viewport_missing',
  'viewport_fixed',
  'language_missing',
  'description_missing',
  'title_missing',
  'heading_missing',
  'hsts_missing',
  'html_large',
])
const byTemplate = new Set<Rule>([
  'title_multiple',
  'description_multiple',
  'canonical_multiple',
  'heading_multiple',
  'text_encoding',
])

const byValue = new Set<Rule>([
  'title_duplicate',
  'description_duplicate',
  'link_redirect',
  'external_link_broken',
])
const broken = (rule: Rule) => rule === 'link_broken' || rule === 'http_error'

export function repairGroup(rule: Rule, path: string, host?: string, value?: string | null) {
  if (broken(rule)) return value ? digest(JSON.stringify(['link_broken', value])) : undefined
  if (byValue.has(rule)) return value ? digest(JSON.stringify([rule, host, value])) : undefined
  if (rule === 'html_large') return digest(rule)
  if (!shared.has(rule) && !byTemplate.has(rule)) return
  return digest(JSON.stringify([rule, host, shared.has(rule) ? null : templateOf(path)]))
}

export function groupRepairs(items: AuditSuggestion[]) {
  return Array.from(
    Map.groupBy(items, (item) => (item.cluster ? item.finding.auditId + item.cluster : item)),
    ([, rows]) => {
      // The target identifies a broken-link repair, even if the source ranked first.
      const target = rows.findIndex(({ finding }) => finding.rule === 'http_error')
      if (target > 0) rows.unshift(...rows.splice(target, 1))
      const [first, ...related] = rows
      if (!first) throw new Error('Empty repair group')
      return related.length ? { ...first, related } : first
    },
  )
}

type RepairPage = FindingPages['items'][number]

async function repairPages(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  audit: AuditId,
  rule: Rule,
) {
  const targets = byValue.has(rule) || rule === 'link_broken' ? new Map<UrlId, string>() : undefined
  const pages: RepairPage[] = []
  const windows = allWindows((range) =>
    auditFindingPages(db, actor, site, { audit, rule, ...range }, targets),
  )
  for await (const window of windows) pages.push(...window)
  const unique = new Map<string, RepairPage & { cluster: string | undefined }>()
  for (const page of pages) {
    const value = rule === 'http_error' ? page.urlId : targets?.get(page.urlId)
    const cluster = repairGroup(rule, page.path, page.host, value)
    const alias =
      page.path === '/index.html' && !['link_redirect', 'external_link_broken'].includes(rule)
    const key = JSON.stringify([cluster, page.host, alias ? '/' : page.path])
    const previous = unique.get(key)
    if (!previous || previous.path.endsWith('/index.html')) unique.set(key, { ...page, cluster })
  }
  const result = [...unique.values()]
  if (rule === 'html_large') result.sort((a, b) => b.count - a.count)
  return result
}

// What the newest audit found and nobody made a task of yet: what got worse, then what to fix
// first. Notices and accepted findings are no work. reader names who may read the audit.
export async function auditSuggestions(
  db: Database,
  actor: Principal,
  reader: Principal | undefined,
  site: WorkspaceId,
  grouped = false,
): Promise<
  | { missing: Missing['reason'] }
  | { checkedAt: number; items: AuditSuggestion[]; held: z.infer<typeof ReviewHold>[] }
> {
  const locale = await siteLocale(db, actor, site)
  const held: z.infer<typeof ReviewHold>[] = []
  const found = await partOf(reader, (as) =>
    auditOverview(db, as, site, { examples: true, locale }, async ({ tx, run }, rows) => {
      const version = run.normalization === 1 ? run.ruleVersion : null
      const blocked = await auditReader.unsupported(
        tx,
        version,
        rows.map(({ rule }) => rule),
      )
      const now = Date.now()
      return rows.filter(({ rule, severity, pages, excepted }) => {
        const issue =
          severity === 'info'
            ? 'wrong_action'
            : excepted === pages
              ? 'excepted'
              : auditIssue(rule, run.summary.checkedAt, blocked.has(rule), now)
        if (issue) held.push(issue)
        return !issue
      })
    }).catch((error: unknown) => {
      if (error instanceof Fault && error.code === 'not_found') return null
      throw error
    }),
  )
  if (!found) return { missing: 'not_measured' }
  if ('missing' in found) return found
  const { packages } = await moduleQuery('agents', db, actor, site, WorkList, async (tx, s) => {
    const list = await evidence.list(tx, s)
    const changed = new Set(await taskWork.changedFindings(tx, s, found.run.auditId))
    return { ...list, packages: list.packages.filter((row) => !changed.has(row.packageId)) }
  })
  const known = new Set(
    packages.flatMap(({ state, before }) =>
      state !== 'fixed' && state !== 'expired' && before.state === 'retained' && before.snapshot
        ? [before.snapshot.rule + ' ' + before.snapshot.urlId]
        : [],
    ),
  )
  const worse = new Set(found.worse.map(({ rule }) => rule))
  const rows = [...found.worse, ...found.fixFirst.filter(({ rule }) => !worse.has(rule))]
  const { auditId, checkedAt } = found.run
  const candidates: AuditSuggestion[] = []
  for (const { rule, examples } of rows) {
    const expand =
      grouped &&
      examples?.length &&
      (shared.has(rule) || byTemplate.has(rule) || byValue.has(rule) || broken(rule))
    const more = expand
      ? await partOf(reader, (as) => repairPages(db, as, site, auditId, rule))
      : undefined
    const pages = more ? (Array.isArray(more) ? more : []) : (examples ?? [])
    for (const page of pages) {
      const { urlId, path, status, excepted } = page
      const host = 'host' in page && typeof page.host === 'string' ? page.host : undefined
      const cluster = 'cluster' in page && typeof page.cluster === 'string' ? page.cluster : undefined
      const reason = excepted ? 'excepted' : known.has(rule + ' ' + urlId) ? 'known' : null
      if (reason) held.push(reason)
      else
        candidates.push({
          title: findingTitle({ rule, path, status }, locale),
          finding: { auditId, urlId, rule },
          path: pageAddress({ host, path }),
          ...(cluster && { cluster }),
          status,
          fresh: worse.has(rule),
        })
    }
  }
  const blocked = await moduleQuery(
    'agents',
    db,
    actor,
    site,
    z.record(z.string(), ReviewReason.or(z.literal('known'))),
    (tx, s) =>
      taskWork.reviewHolds(
        tx,
        s,
        candidates.map(({ finding, cluster }, i) => ({ ref: String(i), finding, cluster })),
      ),
  )
  held.push(...Object.values(blocked))
  const items = candidates.filter((_, i) => !blocked[String(i)])
  return { checkedAt, held, items: grouped ? groupRepairs(items) : items }
}
