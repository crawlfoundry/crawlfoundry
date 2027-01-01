import { WorkspaceId, type AuditId } from '@crawlfoundry/contracts/access'
import {
  AuditCrawlLog,
  CrawlLogQuery,
  crawlHistoryPageSize,
} from '@crawlfoundry/contracts/audit-crawl-log'
import { runHealth } from '@crawlfoundry/contracts/audit-stats'
import { Rule, ruleLevel } from '@crawlfoundry/contracts/evidence'
import {
  auditCrawlLog,
  auditStats,
  type Database,
  type Principal,
  type Tx,
  type Scope,
} from '@crawlfoundry/database'
import { workspaceQuery, Fault } from './access.ts'

// Crawl log of one site for signed-in members: the request log and timeline
// of a published run, the live state of a running crawl and every run's
// figures. Each read is bound to the authenticated website scope.
export async function getAuditCrawlLog(
  db: Database,
  actor: Principal,
  target: { workspaceId: string },
  params: CrawlLogQuery,
) {
  if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
  const workspaceId = WorkspaceId.parse(target.workspaceId)
  const query = CrawlLogQuery.parse(params)
  return workspaceQuery(db, actor, workspaceId, AuditCrawlLog, async (tx, s) => {
    switch (query.part) {
      case 'pages': {
        const [key, ordinal] = query.cursor?.split('-').map(Number) ?? []
        const page = await auditCrawlLog.pages(tx, s, query.auditId, {
          newest: query.order === 'desc',
          size: query.size === undefined ? undefined : Number(query.size),
          after: key === undefined || ordinal === undefined ? undefined : { key, ordinal },
        })
        if (!page) return expired(tx, s, query.auditId)
        if (query.cursor && !page.rows.length) return undefined
        return { part: query.part, workspaceId, auditId: query.auditId, ...page }
      }
      case 'timeline': {
        const timeline = await auditCrawlLog.timeline(tx, s, query.auditId)
        if (!timeline) return expired(tx, s, query.auditId)
        return { part: query.part, workspaceId, auditId: query.auditId, ...timeline }
      }
      case 'live':
        return {
          part: query.part,
          workspaceId,
          operationId: query.operationId,
          progress: await auditCrawlLog.live(tx, s, query.operationId),
        }
      case 'history': {
        const [checkedAt, ...id] = query.cursor?.split('-') ?? []
        const rows = await auditCrawlLog.history(
          tx,
          s,
          checkedAt ? { checkedAt: Number(checkedAt), auditId: id.join('-') as AuditId } : undefined,
        )
        if (query.cursor && !rows.length) return undefined
        const shown = rows.slice(0, crawlHistoryPageSize)
        const took = await auditCrawlLog.durations(
          tx,
          s,
          shown.map((row) => row.auditId as AuditId),
        )
        const runs = shown.map((row) => {
          // Hints are the findings of notice rules. Older runs without stored
          // figures count every non-error finding as a warning.
          const hints = row.rules
            ? Object.entries(row.rules).reduce((sum, [rule, n]) => {
                const known = Rule.safeParse(rule)
                return known.success && ruleLevel(known.data) === 'info' ? sum + n : sum
              }, 0)
            : null
          return {
            auditId: row.auditId,
            checkedAt: row.checkedAt,
            source: row.source,
            coverage: row.coverage,
            pagesChecked: row.pagesChecked,
            errors: row.findingCount - row.warningCount,
            warnings: Math.max(0, row.warningCount - (hints ?? 0)),
            hints,
            health:
              row.checked === null || row.errors === null
                ? null
                : runHealth({
                    checked: row.checked,
                    errors: row.errors,
                    affected: row.affected,
                    levels: row.levels,
                  }),
            duration: took.get(row.auditId) ?? null,
          }
        })
        const last = runs.at(-1)
        const next =
          rows.length > crawlHistoryPageSize && last ? `${last.checkedAt}-${last.auditId}` : null
        return { part: query.part, workspaceId, runs, next }
      }
    }
  })
}

// A known run whose page details were removed answers detail_expired.
async function expired(tx: Tx, s: Scope, auditId: AuditId): Promise<undefined> {
  const [run] = await auditStats.points(tx, s, [auditId])
  if (run && !run.details) throw new Fault('detail_expired')
  return undefined
}
