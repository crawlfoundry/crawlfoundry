import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { Change, UrlRow, type UrlQuery } from '@crawlfoundry/contracts/reader'
import { PackageId, Revision, UrlId, type AuditId } from '@crawlfoundry/contracts/access'
import { SearchValue } from '@crawlfoundry/contracts/analytics'
import { GoogleReport, SearchResult } from '@crawlfoundry/contracts/monitoring'
import {
  WorkAssignment,
  SearchWorkPackage,
  WorkTeam,
  Evidence,
  type ActionList,
  type ActionPackage,
  DataSource,
  DataWorkPackage,
  type ChangeDataWork,
  type DataWorkList,
  type CreateSearchWork,
  type ManageWork,
  type Rule,
  Finding,
  ProofValue,
  type ChangeExample,
  type CreatePackage,
  type DecidePackage,
  type WorkList,
  type WorkPackage,
  workListLimit,
} from '@crawlfoundry/contracts/evidence'
import { pages, urls, packages, workspaces, results } from './schema.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Keep every open package visible. Decided packages fill the remaining room,
// newest first. The result keeps the usual order by creation time.
function visible<T extends { createdAt: number; decision: string | null; packageId: string }>(
  items: T[],
) {
  const newest = (a: T, b: T) => b.createdAt - a.createdAt || a.packageId.localeCompare(b.packageId)
  return items
    .toSorted((a, b) => Number(b.decision === null) - Number(a.decision === null) || newest(a, b))
    .slice(0, workListLimit)
    .sort(newest)
}

function exposeObservation(proof: ProofValue): ProofValue {
  return proof.source === 'export' ? { ...proof, status: null } : proof
}
const observation = ProofValue.transform(exposeObservation)
export async function origin(tx: Tx, s: Scope) {
  const [row] = await tx
    .select({
      origin: workspaces.origin,
      canAddSite: sql<boolean>`(app.preferences(${s.site})->>'owner')::boolean`,
      offline: workspaces.offline,
      displayName: workspaces.displayName,
      pageLimit: workspaces.pageLimit,
      httpReady: sql<boolean>`case when ${workspaces.origin} is null then false else app.http_ready(${s.site}) end`,
    })
    .from(workspaces)
    .where(eq(workspaces.id, s.site))
  if (!row) throw new Error('Missing active workspace')
  const { offline, displayName, pageLimit, canAddSite, ...source } = row
  return {
    ...source,
    ...(canAddSite ? { canAddSite: true as const } : {}),
    ...(offline ? { offline: true as const } : {}),
    ...(displayName ? { displayName } : {}),
    ...(pageLimit !== 25 ? { pageLimit } : {}),
  }
}

export async function urlWindow(tx: Tx, s: Scope, id: AuditId, query: UrlQuery) {
  const result =
    await tx.execute(sql`SELECT url_id AS "urlId",path,status,incoming,outgoing,findings,total
    FROM data.url_window(${s.site},${id},${query.kind ?? 'all'},${query.order ?? 'path'},${query.direction === 'desc'},${Number(query.page ?? 1)})`)
  const total = z
    .int()
    .nonnegative()
    .parse(result.rows[0]?.total ?? 0)
  return {
    total,
    rows: result.rows.map(({ urlId, path, status, incoming, outgoing, findings }) =>
      UrlRow.parse({ urlId, path, status, incoming, outgoing, findings }),
    ),
  }
}

// One URL, or the first pages in crawl order up to a limit. The primary key on
// (workspace, audit, ordinal) serves the bounded read, and findings are read
// per selected URL through the unique (workspace, audit, url) key, so a large
// run never loads or projects pages beyond the window.
export async function detail(
  tx: Tx,
  s: Scope,
  id: AuditId,
  selection: { urlId: UrlId } | { limit: number },
) {
  const selectedUrl = 'urlId' in selection ? selection.urlId : undefined
  const window = tx
    .select({
      urlId: pages.urlId,
      hasIssues: sql<boolean>`cardinality(${pages.issues}) > 0`,
      status: sql<
        number | null
      >`case when ${results.source}='export' then null else ${pages.status} end`,
      incoming: pages.incoming,
      outgoing: pages.outgoing,
      expiresAt: sql<number>`data.expiry(${results.checkedAt})`.mapWith(Number),
      ruleVersion: results.ruleVersion,
      normalization: results.normalization,
    })
    .from(pages)
    .innerJoin(results, and(eq(results.workspaceId, pages.workspaceId), eq(results.id, pages.auditId)))
    .where(
      and(
        eq(pages.workspaceId, s.site),
        eq(pages.auditId, id),
        selectedUrl ? eq(pages.urlId, selectedUrl) : undefined,
      ),
    )
    .orderBy(pages.ordinal)
    .$dynamic()
  const collected = await ('limit' in selection ? window.limit(selection.limit) : window)
  const first = collected[0]
  if (!first || !first.normalization || !first.ruleVersion) return undefined
  const findings = new Map<string, Finding[]>()
  const affected = collected.filter((row) => row.hasIssues)
  const observed = !affected.length
    ? { rows: [] }
    : await tx.execute(
        selectedUrl
          ? sql`SELECT item FROM data.url_findings(${s.site},${id},${selectedUrl})`
          : sql`SELECT f.item FROM unnest(ARRAY[${sql.join(
              affected.map((row) => sql`${row.urlId}`),
              sql`,`,
            )}]::uuid[]) WITH ORDINALITY AS u(id,n)
        CROSS JOIN LATERAL data.url_findings(${s.site},${id},u.id) f ORDER BY u.n,f.item->>'rule'`,
      )
  for (const row of observed.rows) {
    const {
      urlId,
      path,
      status,
      rule,
      severity,
      count,
      from,
      fromUrlId,
      requested,
      placement,
      excerpt,
    } = observation.parse(row.item)
    const list = findings.get(urlId) ?? []
    list.push(
      Finding.parse({
        urlId,
        path,
        status,
        rule,
        severity,
        count,
        from,
        fromUrlId,
        requested,
        placement,
        excerpt,
      }),
    )
    findings.set(urlId, list)
  }
  // A verified finding already includes the path for its URL. Only look up
  // paths for the remaining pages, in the same read snapshot and workspace.
  const missing = collected.filter((p) => !findings.has(p.urlId)).map((p) => p.urlId)
  const addresses = missing.length
    ? await tx
        .select({ id: urls.id, path: urls.path })
        .from(urls)
        .where(and(eq(urls.workspaceId, s.site), inArray(urls.id, missing)))
    : []
  const paths = new Map(addresses.map(({ id, path }) => [id, path]))
  return {
    expiresAt: first.expiresAt,
    ruleVersion: first.ruleVersion,
    normalization: first.normalization,
    pages: collected.map(({ urlId, status, incoming, outgoing }) => {
      const list = findings.get(urlId) ?? []
      const path = list[0]?.path ?? paths.get(urlId)
      if (path === undefined) throw new Error('Missing audit page address')
      return { urlId: UrlId.parse(urlId), path, status, incoming, outgoing, findings: list }
    }),
  }
}

const row = z.strictObject({
  total: z.int().positive(),
  affected: z.int().positive(),
  verdict: Change.shape.state.nullable(),
  earlier: observation.nullable(),
  later: observation.nullable(),
})
export async function slice(
  tx: Tx,
  s: Scope,
  current: AuditId,
  previous: AuditId | null,
  rule: Rule | undefined,
  start: number,
  limit: number,
) {
  const result = await tx.execute(
    sql`SELECT total,affected,verdict,earlier,later FROM data.read_slice(${s.site},${current},${previous},${rule ?? null},${start},${limit})`,
  )
  return z.array(row).parse(result.rows)
}
// One finding of the given pages, in their order.
export async function observed(tx: Tx, s: Scope, id: AuditId, ids: UrlId[], rule: Rule) {
  if (!ids.length) return []
  const list = sql.join(
    ids.map((urlId) => sql`${urlId}`),
    sql`,`,
  )
  const { rows } = await tx.execute(
    sql`SELECT f.item FROM unnest(ARRAY[${list}]::uuid[]) WITH ORDINALITY AS u(id,n)
      CROSS JOIN LATERAL data.url_findings(${s.site},${id},u.id) f
      WHERE f.item->>'rule'=${rule} ORDER BY u.n`,
  )
  return rows.map((row) => observation.parse(row.item))
}
const selected = z.union([
  PackageId,
  z.enum(['not_found', 'conflict', 'detail_expired', 'limit_reached']),
])
export async function create(tx: Tx, s: Scope, input: CreatePackage) {
  const rows = await tx.execute(
    sql`SELECT data.create_package(${s.site},${input.auditId},${input.urlId},${input.rule}) AS id`,
  )
  return selected.parse(rows.rows[0]?.id)
}
export async function eligible(tx: Tx, s: Scope, task: PackageId) {
  return selected.parse(
    (await tx.execute(sql`SELECT data.check_recheck(${s.site},${task}) AS id`)).rows[0]?.id,
  )
}
export async function edit(tx: Tx, s: Scope, cmd: ChangeExample) {
  const saved = await tx.execute(
    sql`SELECT data.sample_edit(${s.site},${cmd.field},${cmd.value}) AS revision`,
  )
  return { workspaceId: s.site, revision: Revision.parse(saved.rows[0]?.revision) }
}

export async function list(tx: Tx, s: Scope, task?: PackageId): Promise<WorkList> {
  const [site] = await tx
    .select({ revision: workspaces.revision })
    .from(workspaces)
    .where(eq(workspaces.id, s.site))
  if (!site) throw new Error('Inactive workspace')
  const all = await tx
    .select({
      packageId: packages.id,
      createdAt: packages.createdAt,
      decision: packages.decision,
      decidedAt: packages.decidedAt,
    })
    .from(packages)
    .where(and(eq(packages.workspaceId, s.site), task ? eq(packages.id, task) : undefined))
    .orderBy(sql`${packages.decision} IS NULL DESC`, desc(packages.createdAt), packages.id)
    .limit(task ? 1 : workListLimit)
  const original = new Map<PackageId, Evidence>()
  const latest = new Map<PackageId, Evidence>()
  const unsupported = new Set<PackageId>()
  if (all.length) {
    const evidence = await tx.execute(
      sql`SELECT package_id,baseline,proof-'missingSelection' AS proof,
      baseline AND proof->>'state'='retained' AND (proof ? 'missingSelection' OR NOT data.baseline_supported(proof->'snapshot')) AS unsupported
      FROM data.read_proofs(${s.site},${task ?? null}::uuid)`,
    )
    for (const record of evidence.rows) {
      const store = z.boolean().parse(record.baseline) ? original : latest
      const value = Evidence.parse(record.proof)
      if (value.state === 'retained' && value.snapshot)
        value.snapshot = exposeObservation(value.snapshot)
      const id = PackageId.parse(record.package_id)
      store.set(id, value)
      if (record.unsupported === true) unsupported.add(id)
    }
  }
  const workspaceId = s.site,
    revision = site.revision
  const items = all.map((row): WorkPackage => {
    const before = original.get(row.packageId)
    if (!before) throw new Error('Missing original observation')
    const after = latest.get(row.packageId) ?? null
    const state =
      before.state === 'expired' || after?.state === 'expired'
        ? 'expired'
        : row.decision === null
          ? 'open'
          : row.decision === 'declined'
            ? 'declined'
            : !after || after.outcome === 'baseline'
              ? 'waiting'
              : after.outcome
    return {
      ...row,
      workspaceId,
      revision,
      before,
      after,
      state,
      ...(unsupported.has(row.packageId) ? { requiresNewBaseline: true as const } : {}),
    }
  })
  return { workspaceId, revision, packages: visible(items) }
}

const searchRecord = SearchWorkPackage.pick({
  createdAt: true,
  decision: true,
  decidedAt: true,
  before: true,
  after: true,
})
export async function actions(tx: Tx, s: Scope, task?: PackageId): Promise<ActionList> {
  const audits = await list(tx, s, task)
  const context = await tx.execute(
    sql`SELECT package_id, assignment, search FROM data.work_context(${s.site},${task ?? null}::uuid)`,
  )
  const items = new Map<PackageId, ActionPackage>(audits.packages.map((p) => [p.packageId, p]))
  for (const record of context.rows) {
    const packageId = PackageId.parse(record.package_id)
    const assignment = WorkAssignment.parse(record.assignment)
    const audit = items.get(packageId)
    if (audit) {
      items.set(packageId, { ...audit, assignment })
      continue
    }
    const row = searchRecord.parse(record.search)
    const { before, after, decision } = row
    const state =
      before.state === 'expired' || after?.state === 'expired'
        ? 'expired'
        : decision === null
          ? 'open'
          : decision === 'declined'
            ? 'declined'
            : !after || after.outcome === 'baseline'
              ? 'waiting'
              : after.outcome
    items.set(packageId, {
      ...row,
      kind: 'search',
      assignment,
      packageId,
      workspaceId: s.site,
      revision: audits.revision,
      state,
    })
  }
  return { ...audits, packages: visible([...items.values()]) }
}
const dataRecord = DataWorkPackage.pick({
  review: true,
  createdAt: true,
  decision: true,
  decidedAt: true,
  before: true,
  after: true,
}).extend({ targetPage: DataWorkPackage.shape.targetPage.nullable() })
// Rows that no longer satisfy the public contract stay hidden instead of
// failing the whole list.
export async function dataWork(tx: Tx, s: Scope, task?: PackageId): Promise<DataWorkList> {
  const [site] = await tx
    .select({ revision: workspaces.revision })
    .from(workspaces)
    .where(eq(workspaces.id, s.site))
  if (!site) throw new Error('Inactive workspace')
  const result = await tx.execute(
    sql`SELECT package_id,source,item FROM data.read_data_work(${s.site},${task ?? null}::uuid)`,
  )
  const items: DataWorkPackage[] = []
  for (const record of result.rows) {
    const row = dataRecord.safeParse(record.item)
    const source = DataSource.safeParse(record.source)
    if (!row.success || !source.success) continue
    const { targetPage, ...data } = row.data
    const { before, after, decision } = data
    if (
      (before.state === 'retained' && before.snapshot.source !== source.data) ||
      (after?.state === 'retained' && after.snapshot.source !== source.data)
    )
      continue
    const state =
      before.state === 'expired' || after?.state === 'expired'
        ? 'expired'
        : decision === null
          ? 'open'
          : decision === 'declined'
            ? 'declined'
            : !after || after.state === 'withheld' || after.outcome === 'baseline'
              ? 'waiting'
              : after.outcome
    items.push({
      ...data,
      ...(targetPage && { targetPage }),
      kind: 'data',
      source: source.data,
      packageId: PackageId.parse(record.package_id),
      workspaceId: s.site,
      revision: site.revision,
      state,
    })
  }
  return { workspaceId: s.site, revision: site.revision, packages: items }
}
// The caller rechecks the selection under the workspace lock.
export async function deriveData(tx: Tx, s: Scope, refs: readonly string[]) {
  const chosen = sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(refs)}::jsonb))`
  const result = await tx.execute(sql`SELECT data.derive_data_work(${s.site},${chosen}) AS created`)
  return z.int().nonnegative().parse(result.rows[0]?.created)
}
export async function changeData(tx: Tx, s: Scope, task: PackageId, input: ChangeDataWork) {
  const result = await tx.execute(
    sql`SELECT data.change_data_work(${s.site},${task},${input.action},${input.revision}) AS id`,
  )
  return selected.parse(result.rows[0]?.id)
}
export async function team(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT data.work_team(${s.site}) AS team`)
  return WorkTeam.parse(result.rows[0]?.team)
}
export async function createSearch(tx: Tx, s: Scope, input: CreateSearchWork) {
  const result = await tx.execute(
    sql`SELECT data.save_search_work(${s.site},NULL,${JSON.stringify(input)}::jsonb,NULL) AS id`,
  )
  return selected.parse(result.rows[0]?.id)
}

// A stored report may carry more than this version knows. Only what it knows decides.
const Row = SearchResult.strip().safeExtend({ previous: SearchValue.strip().nullable() })
const Coverage = GoogleReport.strip().extend({
  groups: z.object({ page: z.array(Row).optional() }),
  queryPages: z.array(Row.safeExtend({ page: z.string() })).optional(),
})
// The selected source remains locked until the command commits.
export async function searchCoverage(tx: Tx, s: Scope, input: CreateSearchWork) {
  const { saved, snapshotAt } = input.selection
  const source = saved
    ? sql`data.read_period(${s.site},'googleSearch',${input.key},${saved.span},'{}'::jsonb)`
    : sql`data.source_status(${s.site},'googleSearch')`
  const result = await tx.execute(sql`
    WITH source AS MATERIALIZED (SELECT ${source} AS value),
    report AS (
      SELECT coalesce(value->'series',value->'snapshot') AS data FROM source
      WHERE value->>'fetchedAt'=${String(saved?.at ?? snapshotAt)}
    )
    SELECT jsonb_build_object('kind','search','current',data->'current','previous',data->'previous')
      || (coalesce(data->'breakdown',data)-ARRAY['kind','current','previous']) AS reading
    FROM report`)
  return Coverage.safeParse(result.rows[0]?.reading).data
}

export async function changeWork(tx: Tx, s: Scope, task: PackageId, input: ManageWork | DecidePackage) {
  const action = 'decision' in input ? input.decision : input.action
  const member = 'member' in input ? input.member : null
  const result = await tx.execute(
    action === 'measure'
      ? sql`SELECT data.save_search_work(${s.site},${task},NULL,${input.revision}) AS id`
      : sql`SELECT data.change_work(${s.site},${task},${action},${member},${input.revision ?? null}) AS id`,
  )
  return selected.parse(result.rows[0]?.id)
}
