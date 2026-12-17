import type { AuditId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  WebsiteContext,
  RunInfo,
  FindingsInput,
  FindingPage,
  CompareInput,
  Comparison,
  UrlWindowInput,
  UrlWindow,
  UrlInput,
  UrlEvidence,
} from '@crawlfoundry/contracts/reader'
import { ListTarget, type Rule } from '@crawlfoundry/contracts/evidence'
import {
  addresses,
  auditQueries,
  evidence,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { workspaceQuery, Fault, digest } from './access.ts'
import { appPaths } from './addresses.ts'

type RunRow = Awaited<ReturnType<typeof auditQueries.runIndex>>[number]
// Readable run addresses (ADR 0010). The UUIDs stay in the summary for agents.
async function runViews(tx: Tx, s: Scope) {
  const names = await addresses.slugs(tx)
  const table = new Map((await addresses.numbers(tx, s)).runs)
  const org = names.organizations[s.org]
  const ws = names.sites[s.site]
  return (row: RunRow) => {
    const { summary, normalization, ruleVersion, expiresAt, available } = row
    const run = table.get(summary.auditId)
    if (!org || !ws || !run) throw new Fault('internal_error')
    return RunInfo.parse({
      summary,
      normalization,
      ruleVersion,
      expiresAt: available && ruleVersion ? expiresAt : null,
      rendering: summary.source === 'rendered',
      details: available ? 'available' : 'expired',
      view: appPaths.run(org, ws, run),
    })
  }
}
async function load(tx: Tx, s: Scope, id: AuditId) {
  const [row] = await auditQueries.runIndex(tx, s, id)
  if (!row) throw new Fault('not_found')
  return (await runViews(tx, s))(row)
}
function canCompare(recent: RunInfo[], latest: RunInfo) {
  return recent.some(
    (r) =>
      r.details === 'available' &&
      r.summary.checkedAt < latest.summary.checkedAt &&
      r.summary.domain === latest.summary.domain &&
      r.summary.source === latest.summary.source &&
      r.summary.pageLimit === latest.summary.pageLimit &&
      r.summary.coverage === latest.summary.coverage &&
      !r.summary.crawlLimits &&
      !latest.summary.crawlLimits &&
      r.normalization === latest.normalization &&
      r.ruleVersion === latest.ruleVersion,
  )
}
export function websiteContext(db: Database, actor: Principal, workspaceId: WorkspaceId) {
  const site = ListTarget.parse({ workspaceId })
  return workspaceQuery(db, actor, site.workspaceId, WebsiteContext, async (tx, s) => {
    const runInfo = await runViews(tx, s)
    const recent = (await auditQueries.runIndex(tx, s)).map(runInfo)
    const { origin, offline } = await evidence.origin(tx, s)
    const latest = recent[0]
    return WebsiteContext.parse({
      workspaceId: s.site,
      domain: s.domain,
      revision: s.revision,
      source: offline ? 'export' : origin ? 'http' : 'sample',
      // Automatic workspace captures never execute JavaScript. Individual run metadata records opt-in.
      rendering: false,
      recent,
      nextAction:
        !latest || latest.details === 'expired'
          ? 'run_audit'
          : latest.summary.coverage === 'partial'
            ? 'review_coverage'
            : latest.summary.findingCount
              ? 'read_findings'
              : canCompare(recent, latest)
                ? 'review_changes'
                : 'repeat_audit',
    })
  })
}
export function auditUrls(db: Database, actor: Principal, input: UrlWindowInput) {
  const { workspaceId, auditId, ...query } = UrlWindowInput.parse(input)
  return workspaceQuery(db, actor, workspaceId, UrlWindow, async (tx, s) => {
    const run = await load(tx, s, auditId)
    if (run.details === 'expired') throw new Fault('detail_expired')
    const window = await evidence.urlWindow(tx, s, auditId, query)
    if (!window.rows.length && Number(query.page ?? 1) > 1) throw new Fault('not_found')
    if (run.summary.source === 'export') for (const row of window.rows) row.status = null
    return { run, ...window }
  })
}
export function urlEvidence(db: Database, actor: Principal, input: UrlInput) {
  const { workspaceId, auditId, urlId } = UrlInput.parse(input)
  return workspaceQuery(db, actor, workspaceId, UrlEvidence, async (tx, s) => {
    const run = await load(tx, s, auditId)
    if (run.details === 'expired') throw new Fault('detail_expired')
    const page = (await evidence.detail(tx, s, auditId, { urlId }))?.pages[0]
    return page ? { run, page } : undefined
  })
}

// Cursors detect mixed runs or filters. Every page still checks the current
// principal and the workspace independently in the same read transaction.
async function slice(
  tx: Tx,
  s: Scope,
  current: AuditId,
  previous: AuditId | null,
  rule: Rule | undefined,
  limit = 10,
  cursor?: string,
) {
  const token = (offset: number) =>
    offset + '.' + digest(JSON.stringify([s.site, current, previous, rule ?? null, offset]))
  const offset = cursor ? Number.parseInt(cursor, 10) : 0
  if (cursor && (offset > 2200 || cursor !== token(offset))) throw new Fault('invalid_request')
  const rows = await evidence.slice(tx, s, current, previous, rule, offset, limit)
  const total = rows[0]?.total ?? 0
  if (offset && !total) throw new Fault('invalid_request')
  const end = offset + rows.length
  return { rows, total, nextCursor: end < total ? token(end) : null }
}
export function auditFindings(db: Database, actor: Principal, input: FindingsInput) {
  const { workspaceId, auditId, rule, limit, cursor } = FindingsInput.parse(input)
  return workspaceQuery(db, actor, workspaceId, FindingPage, async (tx, s) => {
    const run = await load(tx, s, auditId)
    if (run.details === 'expired') throw new Fault('detail_expired')
    const { rows, total, nextCursor } = await slice(tx, s, auditId, null, rule, limit, cursor)
    const findings = rows.map(({ affected, later }) => {
      if (!later) throw new Fault('internal_error')
      return { observation: later, affectedPages: affected, nextAction: 'review_finding' as const }
    })
    return { run, total, nextCursor, findings }
  })
}
export function compareAudits(db: Database, actor: Principal, input: CompareInput) {
  const { workspaceId, beforeAuditId, afterAuditId, rule, limit, cursor } = CompareInput.parse(input)
  return workspaceQuery(db, actor, workspaceId, Comparison, async (tx, s) => {
    const before = await load(tx, s, beforeAuditId)
    const after = await load(tx, s, afterAuditId)
    if (before.summary.checkedAt >= after.summary.checkedAt) throw new Fault('invalid_request')
    if (before.details === 'expired' || after.details === 'expired') throw new Fault('detail_expired')
    const { rows, total, nextCursor } = await slice(
      tx,
      s,
      afterAuditId,
      beforeAuditId,
      rule,
      limit,
      cursor,
    )
    const changes = rows.map(({ earlier, later, verdict }) => {
      if (!verdict || (!earlier && !later)) throw new Fault('internal_error')
      return { before: earlier, after: later, state: verdict }
    })
    return { before, after, total, nextCursor, changes }
  })
}
