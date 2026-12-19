import {
  promptLimit,
  observationLimit,
  Observation,
  Question,
  type VisibilityQuery,
} from '@crawlfoundry/contracts/visibility'
import { and, desc, eq, sql, inArray, ne } from 'drizzle-orm'
import { z } from 'zod'
import {
  Stored,
  SnapshotInfo,
  Index,
  documentPage,
  DocumentId,
  type Browse,
  type Kind,
  type Answer,
  type SaveDocument,
  type DeleteDocument,
} from '@crawlfoundry/contracts/documents'
import { DocumentReportType } from '@crawlfoundry/contracts/market-reports'
import { documents as d } from './schema.ts'
import { areaProjection } from './area-measurements.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { supported as visibilityRuns } from './visibility-runs.ts'
import { document as profileFind } from './domain-profile.ts'
export { duplicateArea } from './area-measurements.ts'

const info = {
  id: d.id,
  workspaceId: d.workspaceId,
  kind: d.kind,
  title: d.title,
  version: d.version,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
}

// Project only catalogue fields. The market's location must stay explicitly
// null for country-wide observations, including after JSONB round-tripping.
const snapshot = sql<unknown>`jsonb_strip_nulls(jsonb_build_object(
  'domain',${d.body}->'domain','date',${d.body}->'date','source',${d.body}->'source',
  'sourceVersion',${d.body}->'sourceVersion','origin',${d.body}->'origin',
  'globalLinks',${d.body}->'globalLinks','delivery',${d.body}->'delivery','partial',${d.body}->'partial','total',${d.body}->'total','depth',${d.body}->'depth'
)) || jsonb_build_object('market',${d.body}->'market')`
const snapshotFields = z.object(SnapshotInfo.shape)
// A purchased module is one observation. Its rows stay out of the catalogue.
const reportFields = z
  .object({ ...SnapshotInfo.shape, report: z.object({ type: DocumentReportType }) })
  .transform(({ report, ...info }) => ({ reportType: report.type, snapshot: info }))
const moduleInfo = sql<unknown>`jsonb_strip_nulls(jsonb_build_object(
  'domain',${d.body}->'domain','date',${d.body}->'date','source',${d.body}->'source',
  'delivery',${d.body}->'delivery','partial',${d.body}->'partial','total',${d.body}->'total',
  'origin','snapshot','report',jsonb_build_object('type',${d.body}#>'{report,type}')
)) || jsonb_build_object('market',${d.body}->'market')`

export async function list(tx: Tx, s: Scope, q: Browse) {
  const report = q.kind === 'domainReport' || q.kind === 'linkReport'
  const marketData = q.kind === 'domainSnapshot' || q.kind === 'marketLinks' || report
  const area = q.kind === 'areaMeasurement'
  const at = sql`(${d.body}->>'observedAt')::bigint`
  const date = sql`${d.body}->>'date'`
  const where = and(
    eq(d.workspaceId, s.site),
    eq(d.kind, q.kind),
    q.domain ? sql`${d.body}->>'domain'=${q.domain}` : undefined,
    // The link index is global. Any market selects a link module.
    q.market
      ? sql`(${d.body}->'market'=${JSON.stringify(q.market)}::jsonb OR (${d.kind}='marketLinks' AND ${d.body}->'globalLinks'='true'::jsonb) OR ${d.kind}='linkReport')`
      : undefined,
    q.reportType ? sql`${d.body}#>>'{report,type}'=${q.reportType}` : undefined,
    q.from ? (area ? sql`${at}>=${Date.parse(q.from)}` : sql`${date}>=${q.from}`) : undefined,
    q.to ? (area ? sql`${at}<${Date.parse(q.to) + 86400000}` : sql`${date}<=${q.to}`) : undefined,
    q.areaSeries
      ? sql`data.area_scope(${d.body})=(SELECT data.area_scope(seed.body) FROM data.document seed
        WHERE seed.workspace_id=${s.site} AND seed.kind='areaMeasurement' AND seed.id=${q.areaSeries})`
      : undefined,
    q.comparable
      ? sql`${d.body}->>'partial'='false'
      AND ${d.body}->>'delivery' IS NOT DISTINCT FROM ${q.comparable.delivery ?? null}
      AND ${d.body}->>'origin'=${q.comparable.origin}
      AND ${d.body}->>'source'=${q.comparable.source}
      AND ${d.body}->>'sourceVersion' IS NOT DISTINCT FROM ${q.comparable.sourceVersion ?? null}
      AND ${d.body}->>'depth' IS NOT DISTINCT FROM ${q.comparable.depth?.toString() ?? null}`
      : undefined,
    q.reportStatus && q.reportStatus !== 'all'
      ? sql`coalesce(${d.body}->>'draft','false')=${q.reportStatus === 'draft' ? 'true' : 'false'}`
      : undefined,
    q.text
      ? sql`strpos(lower(${d.title} COLLATE pg_catalog.pg_unicode_fast),lower(${q.text}::text COLLATE pg_catalog.pg_unicode_fast))>0`
      : undefined,
  )
  const records = await tx
    .select({
      ...info,
      style: sql<{
        draft?: boolean
        layout?: string
        theme?: string
      } | null>`CASE WHEN ${d.kind}='report' THEN jsonb_strip_nulls(jsonb_build_object('draft',${d.body}->'draft','layout',${d.body}->'layout','theme',${d.body}->'theme')) END`,
      metadata: area
        ? areaProjection
        : report
          ? moduleInfo
          : marketData
            ? snapshot
            : sql<unknown>`CASE ${d.kind} WHEN 'report' THEN ${d.body}->'period' WHEN 'note' THEN jsonb_build_object('origin',${d.body}->'origin','reviewed',${d.body}->'reviewed','tags',${d.body}->'tags') ||
       jsonb_strip_nulls(jsonb_build_object('chamber',${d.body}->'chamber','category',${d.body}->'category','validFrom',${d.body}->'validFrom','validUntil',${d.body}->'validUntil')) END`,
    })
    .from(d)
    .where(where)
    .orderBy(...(area ? [desc(at)] : marketData ? [desc(date)] : []), desc(d.updatedAt), d.id)
    .limit(documentPage)
    .offset((q.page - 1) * documentPage)
  const [count] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(d)
    .where(where)
  const listing = new Map<string, { author?: string; releasedAt?: number }>()
  if (q.reportStatus && records.length) {
    const ids = sql.join(
      records.map((r) => sql`${r.id}::uuid`),
      sql`,`,
    )
    const authors = await tx
      .select({
        id: sql<string>`id`,
        author: sql<string | null>`author`,
        released: sql`released`.mapWith(Number),
      })
      .from(sql`data.report_listing(${s.site},ARRAY[${ids}])`)
    for (const { id, author, released } of authors) {
      listing.set(id, { ...(author && { author }), ...(released != null && { releasedAt: released }) })
    }
  }
  const items = records.map(({ metadata, style, ...item }) =>
    area
      ? { ...item, area: metadata }
      : report
        ? { ...item, ...reportFields.parse(metadata) }
        : marketData
          ? { ...item, snapshot: metadata }
          : item.kind === 'report'
            ? { ...item, ...style, ...listing.get(item.id), period: metadata }
            : item.kind === 'note'
              ? { ...item, note: metadata }
              : item,
  )
  return Index.parse({ workspaceId: s.site, items, total: count?.n })
}
export async function find(tx: Tx, s: Scope, kind: Kind, id: DocumentId) {
  const [row] = await tx
    .select({ ...info, body: d.body })
    .from(d)
    .where(and(eq(d.workspaceId, s.site), eq(d.kind, kind), eq(d.id, id)))
    .limit(1)
  const shared = row ? undefined : await profileDocument(tx, s, kind, id)
  if (!row && !shared) return undefined
  const stored = Stored.parse(row ?? shared)
  if (stored.body.kind === 'domainSnapshot' || stored.body.kind === 'marketLinks')
    stored.snapshot = snapshotFields.parse(stored.body)
  if (stored.body.kind === 'domainReport' || stored.body.kind === 'linkReport') {
    const { domain, date, market, source, delivery, partial, total, report } = stored.body
    const info = { domain, date, market, source, delivery, partial, total, origin: 'snapshot' }
    Object.assign(stored, reportFields.parse({ ...info, report: { type: report.type } }))
  }
  if (stored.body.kind === 'report') {
    stored.period = stored.body.period
    if (stored.body.draft !== undefined) stored.draft = stored.body.draft
    if (stored.body.layout !== undefined) stored.layout = stored.body.layout
    if (stored.body.theme !== undefined) stored.theme = stored.body.theme
  }
  if (stored.body.kind === 'note') {
    const { origin, reviewed, tags, category, chamber, validFrom, validUntil } = stored.body
    stored.note = { origin, reviewed, tags, category, chamber, validFrom, validUntil }
  }
  return stored
}
// Market documents are shared by every website of the customer through the
// domain profile. A reused purchase of another website opens here as part of
// this website's profile. It stays read-only, changes need its own website.
const marketKinds: readonly Kind[] = ['domainSnapshot', 'domainReport', 'linkReport', 'marketLinks']
async function profileDocument(tx: Tx, s: Scope, kind: Kind, id: DocumentId) {
  if (!marketKinds.includes(kind)) return undefined
  try {
    const row = await tx.transaction((sp) => profileFind(sp, s, id, kind))
    if (!row) return undefined
    return {
      id: row.id,
      workspaceId: s.site,
      kind: row.kind,
      title: row.title,
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      body: row.body,
    }
  } catch {
    return undefined
  }
}
export async function save(tx: Tx, s: Scope, input: SaveDocument, hash: string) {
  const { id, version, body, title } = input
  const data = await tx.execute(
    sql`SELECT data.save_document(${s.site},${id},${body.kind},${title},${JSON.stringify(body)}::jsonb,${version},${hash}) AS result`,
  )
  return z.enum(['saved', 'same', 'conflict', 'not_found']).parse(data.rows[0]?.result)
}
export async function remove(tx: Tx, s: Scope, input: DeleteDocument) {
  const data = await tx.execute(
    sql`SELECT data.erase_document(${s.site},${input.id},${input.kind},${input.version}) AS result`,
  )
  return z
    .union([z.enum(['not_found', 'conflict']), z.string().regex(/^[a-f0-9]{64}$/)])
    .parse(data.rows[0]?.result)
}

export async function duplicateObservation(tx: Tx, s: Scope, id: DocumentId, answer: Answer) {
  const match = await tx
    .select({ id: d.id })
    .from(d)
    .where(
      and(
        eq(d.workspaceId, s.site),
        eq(d.kind, 'answer'),
        ne(d.id, id),
        sql`${d.body}->>'prompt'=${answer.prompt} AND lower(${d.body}->>'model')=lower(${answer.model}) AND ${d.body}->>'observedAt'=${String(answer.observedAt)}`,
      ),
    )
    .limit(1)
  return match.length > 0
}

export async function visibility(tx: Tx, s: Scope, q: VisibilityQuery) {
  const where = and(
    eq(d.workspaceId, s.site),
    eq(d.kind, 'prompt'),
    q.prompt ? eq(d.id, q.prompt) : undefined,
    q.brand ? sql`lower(${d.body}->>'brand')=lower(${q.brand})` : undefined,
    q.tracked === undefined ? undefined : sql`${d.body}->>'tracked'=${String(q.tracked)}`,
    q.text
      ? sql`strpos(lower(${d.body}->>'text'||' '||(${d.body}->>'brand')),lower(${q.text}))>0`
      : undefined,
  )
  const count = { n: sql<number>`count(*)::int` }
  const [stats] = await tx.select(count).from(d).where(where)
  const questions = (
    await tx
      .select({ ...info, body: d.body })
      .from(d)
      .where(where)
      .orderBy(desc(d.updatedAt), d.id)
      .limit(promptLimit)
      .offset(promptLimit * (q.page - 1))
  ).map((row) => Question.parse(row))
  if (!questions.length) return { questions, total: stats?.n ?? 0, observationsTotal: 0, answers: [] }
  const filter = and(
    eq(d.workspaceId, s.site),
    eq(d.kind, 'answer'),
    q.model ? sql`lower(${d.body}->>'model')=lower(${q.model})` : undefined,
    inArray(
      sql`${d.body}->>'prompt'`,
      questions.map((r) => r.id),
    ),
  )
  const [total] = await tx.select(count).from(d).where(filter)
  const answers = (
    await tx
      .select({
        ...info,
        body: d.body,
        origin: visibilityRuns
          ? sql<string | null>`data.visibility_origin(${s.site},${d.id})`
          : sql<null>`null`,
      })
      .from(d)
      .where(filter)
      .orderBy(desc(sql`(${d.body}->>'observedAt')::bigint`), d.id)
      .limit(observationLimit)
      .offset(((q.historyPage ?? 1) - 1) * observationLimit)
  ).map(({ origin, ...row }) => ({
    ...Stored.parse(row),
    ...(origin !== null ? { localRun: Observation.shape.localRun.parse(origin) } : {}),
  }))
  return { questions, total: stats?.n ?? 0, answers, observationsTotal: total?.n ?? 0 }
}

export async function libraryState(
  tx: Tx,
  s: Scope,
  kind: 'domainSnapshot' | 'marketLinks',
  entries: readonly { id: DocumentId; token: string }[],
) {
  const states = new Map<DocumentId, 'removed' | 'saved'>()
  if (!entries.length) return states
  const keys = entries.map(({ id, token }) => ({ id, token }))
  const result = await tx.execute(
    sql`SELECT id,status FROM data.library_state(${s.site},${kind},${JSON.stringify(keys)}::jsonb)`,
  )
  const row = z.strictObject({ id: DocumentId, status: z.enum(['removed', 'saved']) })
  for (const entry of z.array(row).parse(result.rows)) states.set(entry.id, entry.status)
  return states
}
