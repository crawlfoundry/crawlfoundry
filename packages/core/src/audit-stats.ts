import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { Rule } from '@crawlfoundry/contracts/evidence'
import {
  comparison,
  AuditStats,
  AuditStatsQuery,
  OrganizationAudits,
} from '@crawlfoundry/contracts/audit-stats'
import { auditStats, bind, listScopes, type Database, type Principal } from '@crawlfoundry/database'
import { workspaceQuery, Fault } from './access.ts'

// Trends, run comparison and page lists for one site. Every read is bound to
// the authenticated website scope. Older runs answer from their stored counts.
export async function getAuditStats(
  db: Database,
  actor: Principal,
  target: { workspaceId: string },
  params: AuditStatsQuery,
) {
  if (actor.kind !== 'session' || !actor.expectedAccess) throw new Fault('forbidden')
  const workspaceId = WorkspaceId.parse(target.workspaceId)
  const query = AuditStatsQuery.parse(params)
  return workspaceQuery(db, actor, workspaceId, AuditStats, async (tx, s) => {
    if (query.part === 'series')
      return { part: query.part, workspaceId, runs: await auditStats.series(tx, s) }
    if (query.part === 'run') {
      const [run] = await auditStats.points(tx, s, [query.auditId])
      return run && { part: query.part, workspaceId, run }
    }
    if (query.part === 'repeated') {
      const [run] = await auditStats.points(tx, s, [query.auditId])
      if (!run) return undefined
      if (!run.details) throw new Fault('detail_expired')
      const links = await auditStats.repeated(tx, s, query.auditId)
      return links && { part: query.part, workspaceId, auditId: query.auditId, links }
    }
    if (query.before === query.after) throw new Fault('invalid_request')
    const runs = await auditStats.points(tx, s, [query.before, query.after])
    const before = runs.find((run) => run.auditId === query.before)
    const after = runs.find((run) => run.auditId === query.after)
    if (!before || !after) return undefined
    if (before.checkedAt >= after.checkedAt) throw new Fault('invalid_request')
    const detailed = before.details && after.details
    const { keep } = comparison([before, after], after)
    if (query.part === 'compare')
      return {
        part: query.part,
        workspaceId,
        before,
        after,
        pages: detailed ? await auditStats.ruleChanges(tx, s, query.before, query.after) : null,
        common: detailed ? await auditStats.commonPages(tx, s, query.before, query.after, keep) : null,
      }
    const rule = Rule.safeParse(query.rule)
    if (rule.success && !keep(rule.data)) throw new Fault('invalid_request')
    if (!detailed) throw new Fault('detail_expired')
    const page = Number(query.page ?? 1)
    const listed = await auditStats.rulePages(tx, s, {
      before: query.before,
      after: query.after,
      rule: query.rule,
      state: query.state,
      page,
    })
    if (!listed || (!listed.rows.length && page > 1)) return undefined
    return { part: query.part, workspaceId, ...listed }
  })
}

// Latest audit state of every website the session may read in one
// organization. Each statement runs under that website's own row policies.
export async function organizationAudits(db: Database, actor: Principal, organizationId: string) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const org = OrganizationId.parse(organizationId)
  return db.read(actor, async (tx) => {
    const scopes = (await listScopes(tx)).filter((s) => s.org === org)
    if (!scopes.length) throw new Fault('not_found')
    const rows = []
    for (const s of scopes) {
      await bind(tx, s, 'read')
      const [latest, previous] = await auditStats.latestRuns(tx, s)
      rows.push({
        workspaceId: s.site,
        domain: s.domain,
        latest: latest ?? null,
        previous: previous ?? null,
      })
    }
    return OrganizationAudits.parse({ organizationId: org, rows })
  })
}
