import { searchPosition } from './search-position.ts'
import {
  promptLimit,
  observationLimit,
  Observation,
  Question,
  type VisibilityQuery,
} from '@crawlfoundry/contracts/visibility'
import { and, desc, eq, sql, inArray, ne, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  Stored,
  measuredPlace,
  SnapshotInfo,
  Index,
  LinkList,
  KnowledgePage,
  type KnowledgeSelection,
  documentPage,
  DocumentId,
  type Browse,
  type Kind,
  type Answer,
  type SaveDocument,
  type DeleteDocument,
} from '@crawlfoundry/contracts/documents'
import { DocumentReportType } from '@crawlfoundry/contracts/market-reports'
import { marketNames } from '@crawlfoundry/contracts/market-domain'
import { documents as d } from './schema.ts'
import { areaProjection, areaTrends, mapsProjection } from './area-measurements.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { supported as visibilityRuns } from './visibility-runs.ts'
import { document as profileFind } from './domain-profile.ts'
export { duplicateArea } from './area-measurements.ts'

export const info = {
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
  'globalLinks',${d.body}->'globalLinks','delivery',${d.body}->'delivery','partial',${d.body}->'partial','total',${d.body}->'total','depth',${d.body}->'depth','order',${d.body}->'order'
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

export const chamber = sql`CASE WHEN ${d.kind}='profile' THEN 'client' ELSE coalesce(${d.body}->>'chamber','unknown') END`
export const origin = sql`${d.body}->>'origin'`
const today = sql`to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD')`
export const ready = sql`(${d.kind}='profile' OR (${d.kind}='note' AND ${d.body}->'reviewed'='true'::jsonb
  AND coalesce(${d.body}->>'validFrom' <= ${today},true)
  AND coalesce(${d.body}->>'validUntil' >= ${today},true)))`

// Check every reference before returning a body. The caller never receives a
// partial page, a replacement version or documents outside this website.
export async function briefing(tx: Tx, s: Scope, selection: KnowledgeSelection) {
  if (
    selection.workspaceId !== s.site ||
    (selection.revision !== undefined && selection.revision !== s.revision)
  )
    return
  const entries = await tx
    .select({ ...info, body: d.body })
    .from(d)
    .innerJoin(
      sql`jsonb_array_elements(${JSON.stringify(selection.entries)}::jsonb) WITH ORDINALITY AS chosen(item, position)`,
      sql`${d.id}=(chosen.item->>'id')::uuid AND ${d.kind}=chosen.item->>'kind'
        AND ${d.version}=(chosen.item->>'version')::bigint AND ${chamber}=chosen.item->>'chamber'`,
    )
    .where(and(eq(d.workspaceId, s.site), ready))
    .orderBy(sql`chosen.position`)
  if (entries.length !== selection.entries.length) return
  return KnowledgePage.parse({ workspaceId: s.site, revision: s.revision, entries })
}

export function knowledgeFilter(q: NonNullable<Browse['knowledge']>) {
  const states = {
    ready,
    open: sql`${d.kind}='note' AND ${d.body}->'reviewed'='false'::jsonb`,
    missing: sql`${d.kind}='note' AND ${origin} IS NULL`,
    upcoming: sql`${d.body}->>'validFrom' > ${today}`,
    expired: sql`${d.body}->>'validUntil' < ${today}`,
  }
  const category = sql`CASE WHEN ${d.kind}='profile' THEN 'brand' ELSE coalesce(${d.body}->>'category','unknown') END`
  const contains = (value: SQL) =>
    sql`${searchPosition(sql`normalize(${value})`, q.meta?.normalize())}>0`
  return and(
    q.state && states[q.state],
    q.category && eq(category, q.category),
    q.chamber && eq(chamber, q.chamber),
    q.origin === undefined ? undefined : sql`${origin} IS NOT DISTINCT FROM ${q.origin}::text`,
    q.meta
      ? sql`(${contains(origin)} OR EXISTS (
      SELECT FROM jsonb_array_elements_text(${d.body}->'tags') AS tag WHERE ${contains(sql`tag`)}
    ))`
      : undefined,
  )
}

async function sourceGroups(tx: Tx, s: Scope, where: SQL | undefined, page: number, noteTotal: number) {
  const groups = tx
    .select({
      kind: d.kind,
      chamber: chamber.as('chamber'),
      origin: origin.as('origin'),
      total: sql`count(*)::int`.as('total'),
      ready: sql`(count(*) FILTER (WHERE ${ready}))::int`.as('ready'),
      updatedAt: sql`max(${d.updatedAt})`.mapWith(Number).as('updated_at'),
    })
    .from(d)
    .where(where)
    .groupBy(d.kind, chamber, origin)
    .as('sources')
  const sources = await tx
    .select()
    .from(groups)
    .orderBy(desc(groups.updatedAt), desc(groups.kind), groups.chamber, groups.origin)
    .limit(documentPage)
    .offset((page - 1) * documentPage)
  const [count] = await tx.select({ n: sql`count(*)::int` }).from(groups)
  return Index.parse({
    workspaceId: s.site,
    revision: s.revision,
    items: [],
    sources,
    total: count?.n,
    noteTotal,
  })
}

function catalogScope(s: Scope, q: Browse) {
  const search = q.latestPerArea ? sql`(${d.body}->>'phrase')` : d.title
  const title = q.text ? sql`${searchPosition(search, q.text)}>0` : undefined
  const site = and(eq(d.workspaceId, s.site), title)
  const all = and(site, eq(d.kind, q.kind))
  if (!q.knowledge) return { all, matching: all }
  const kinds = q.knowledge.grouped ? and(site, inArray(d.kind, ['note', 'profile'])) : all
  return { all, matching: and(kinds, knowledgeFilter(q.knowledge)) }
}

// Both kinds of local measurements are listed alike, each with its own series.
const areaView = (kind: Kind) =>
  kind === 'mapsMeasurement'
    ? {
        kind,
        key: 'maps',
        projection: mapsProjection,
        scope: (body: SQL) => sql`data.maps_scope(${body})`,
      }
    : {
        kind: 'areaMeasurement',
        key: 'area',
        projection: areaProjection,
        scope: (body: SQL) => sql`data.area_scope(${body})`,
      }

const reportKinds: readonly Kind[] = ['domainReport', 'linkReport', 'targetReport', 'targetLinkReport']
export async function list(tx: Tx, s: Scope, q: Browse) {
  const report = reportKinds.includes(q.kind)
  const marketData = q.kind === 'domainSnapshot' || q.kind === 'marketLinks' || report
  const view = areaView(q.kind)
  const area = q.kind === view.kind
  const at = sql`(${d.body}->>'observedAt')::bigint`
  const date = sql`${d.body}->>'date'`
  const scope = view.scope(sql`${d.body}`)
  const catalog = catalogScope(s, q)
  const filters = and(
    catalog.matching,
    q.domain
      ? inArray(sql`${d.body}->>'domain'`, marketData ? marketNames(q.domain) : [q.domain])
      : undefined,
    // The link index is global. Any market selects a link module.
    q.market
      ? sql`(${d.body}->'market'=${JSON.stringify(q.market)}::jsonb OR (${d.kind}='marketLinks' AND ${d.body}->'globalLinks'='true'::jsonb) OR ${d.kind} IN ('linkReport','targetLinkReport'))`
      : undefined,
    q.reportType ? sql`${d.body}#>>'{report,type}'=${q.reportType}` : undefined,
    q.from ? (area ? sql`${at}>=${Date.parse(q.from)}` : sql`${date}>=${q.from}`) : undefined,
    q.to ? (area ? sql`${at}<${Date.parse(q.to) + 86400000}` : sql`${date}<=${q.to}`) : undefined,
    q.areaSeries
      ? sql`${scope}=(SELECT ${view.scope(sql`seed.body`)} FROM data.document seed
        WHERE seed.workspace_id=${s.site} AND seed.kind=${q.kind} AND seed.id=${q.areaSeries})`
      : undefined,
    q.comparable
      ? sql`${d.body}->>'partial'='false'
      AND ${d.body}->>'delivery' IS NOT DISTINCT FROM ${q.comparable.delivery ?? null}
      AND ${d.body}->>'origin'=${q.comparable.origin}
      AND ${d.body}->>'source'=${q.comparable.source}
      AND ${d.body}->>'sourceVersion' IS NOT DISTINCT FROM ${q.comparable.sourceVersion ?? null}
      AND ${d.body}->>'depth' IS NOT DISTINCT FROM ${q.comparable.depth?.toString() ?? null}
      AND ${d.body}->>'order' IS NOT DISTINCT FROM ${q.comparable.order ?? null}`
      : undefined,
    q.reportStatus && q.reportStatus !== 'all'
      ? sql`coalesce(${d.body}->>'draft','false')=${q.reportStatus === 'draft' ? 'true' : 'false'}`
      : undefined,
  )
  let noteTotal: number | undefined
  if (q.knowledge) {
    const [all] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(d)
      .where(catalog.all)
    noteTotal = all?.n ?? 0
    if (q.knowledge.grouped) return sourceGroups(tx, s, filters, q.page, noteTotal)
  }
  // Select a representative per comparable series before pagination. Keep
  // the existing projection and use areaSeries on its id for the full history.
  const where = q.latestPerArea
    ? and(
        eq(d.workspaceId, s.site),
        eq(d.kind, q.kind),
        inArray(
          d.id,
          tx
            .selectDistinctOn([scope], { id: d.id })
            .from(d)
            .where(filters)
            .orderBy(scope, desc(at), desc(d.updatedAt), d.id),
        ),
      )
    : filters
  const records = await tx
    .select({
      ...info,
      style: sql<{
        draft?: boolean
        layout?: string
        theme?: string
      } | null>`CASE WHEN ${d.kind}='report' THEN jsonb_strip_nulls(jsonb_build_object('draft',${d.body}->'draft','layout',${d.body}->'layout','theme',${d.body}->'theme')) END`,
      metadata: area
        ? view.projection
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
  const trends =
    q.areaTrend && records.length
      ? await areaTrends(
          tx,
          s,
          records.map((r) => r.id),
          filters,
          scope,
          at,
        )
      : undefined
  const items = records.map(({ metadata, style, ...item }) =>
    area
      ? { ...item, [view.key]: metadata, ...(trends && { areaTrend: trends.get(item.id) }) }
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
  return Index.parse({
    workspaceId: s.site,
    items,
    total: count?.n,
    ...(q.knowledge && { revision: s.revision, noteTotal }),
  })
}
export async function find(tx: Tx, s: Scope, kind: Kind, id: DocumentId) {
  const [row] = await tx
    .select({ ...info, body: d.body })
    .from(d)
    .where(and(eq(d.workspaceId, s.site), eq(d.kind, kind), eq(d.id, id)))
    .limit(1)
  const found = row ?? (await profileDocument(tx, s, kind, id))
  return found && described(Stored.parse(found))
}
// The link lists somebody imported for one day.
export async function linkLists(tx: Tx, s: Scope, date: string) {
  const rows = await tx
    .select({ body: d.body })
    .from(d)
    .where(
      and(
        eq(d.workspaceId, s.site),
        eq(d.kind, 'links'),
        sql`${d.body}->>'domain'=${s.domain} AND ${d.body}->>'date'=${date}`,
      ),
    )
    .limit(10)
  return rows.map(({ body }) => LinkList.parse(body))
}
// The whole report behind a change or a copy (reports_opening.sql). A connection never gets it
// as an answer, it reads reportLibrary.view.
export async function reportSource(tx: Tx, s: Scope, id: DocumentId) {
  const result = await tx.execute(sql`SELECT app.report_source(${s.site},${id}) AS value`)
  const value = z
    .record(z.string(), z.unknown())
    .nullable()
    .parse(result.rows[0]?.value ?? null)
  return value ? described(Stored.parse({ ...value, workspaceId: s.site, kind: 'report' })) : undefined
}
function described(stored: Stored) {
  if (stored.body.kind === 'mapsMeasurement') stored.body.places = stored.body.places.map(measuredPlace)
  if (stored.body.kind === 'domainSnapshot' || stored.body.kind === 'marketLinks')
    stored.snapshot = snapshotFields.parse(stored.body)
  if (
    stored.body.kind === 'domainReport' ||
    stored.body.kind === 'linkReport' ||
    stored.body.kind === 'targetReport' ||
    stored.body.kind === 'targetLinkReport'
  ) {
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
const marketKinds: readonly Kind[] = ['domainSnapshot', 'marketLinks', ...reportKinds]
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
  return z
    .enum(['saved', 'same', 'conflict', 'not_found', 'prompt_answered'])
    .parse(data.rows[0]?.result)
}
const Receipt = z.union([z.enum(['not_found', 'conflict']), z.string().regex(/^[a-f0-9]{64}$/)])
export async function remove(tx: Tx, s: Scope, input: DeleteDocument) {
  const data = await tx.execute(
    sql`SELECT data.erase_document(${s.site},${input.id},${input.kind},${input.version}) AS result`,
  )
  return Receipt.parse(data.rows[0]?.result)
}
// A person deletes a note: it waits in the trash for 30 days.
export async function trashNote(tx: Tx, s: Scope, { id, version }: DeleteDocument) {
  const data = await tx.execute(sql`SELECT data.trash_note(${s.site},${id},${version}) AS result`)
  return Receipt.parse(data.rows[0]?.result)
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
      ? sql`${searchPosition(sql`${d.body}->>'text'||' '||(${d.body}->>'brand')`, q.text)}>0`
      : undefined,
    q.topic
      ? sql`EXISTS(SELECT FROM data.visibility_topic t WHERE t.workspace_id=${s.site} AND t.prompt=${d.id} AND lower(t.topic)=lower(${q.topic}))`
      : q.topic === null
        ? sql`NOT EXISTS(SELECT FROM data.visibility_topic t WHERE t.workspace_id=${s.site} AND t.prompt=${d.id})`
        : undefined,
  )
  const count = { n: sql<number>`count(*)::int` }
  const [stats] = await tx.select(count).from(d).where(where)
  const questions = (
    await tx
      .select({
        ...info,
        body: d.body,
        topic: sql<string | null>`(SELECT t.topic FROM data.visibility_topic t
          WHERE t.workspace_id=${s.site} AND t.prompt=${d.id})`,
      })
      .from(d)
      .where(where)
      .orderBy(desc(d.updatedAt), d.id)
      .limit(promptLimit)
      .offset(promptLimit * (q.page - 1))
  ).map(({ topic, ...row }) => Question.parse({ ...row, ...(topic !== null && { topic }) }))
  if (!questions.length) return { questions, total: stats?.n ?? 0, observationsTotal: 0, answers: [] }
  const filter = and(
    eq(d.workspaceId, s.site),
    eq(d.kind, 'answer'),
    sql`NOT EXISTS(SELECT FROM data.visibility_answer a WHERE a.workspace_id=${s.site}
      AND a.answer=${d.id} AND a.counted_at IS NOT NULL AND a.mentioned IS NULL)`,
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
        cut: sql<boolean>`data.visibility_answer_cut(${s.site},${d.id})`,
        origin: visibilityRuns
          ? sql<string | null>`data.visibility_origin(${s.site},${d.id})`
          : sql<null>`null`,
        source: sql<string | null>`(SELECT a.origin FROM data.visibility_answer a
          WHERE a.workspace_id=${s.site} AND a.answer=${d.id})`,
      })
      .from(d)
      .where(filter)
      .orderBy(desc(sql`(${d.body}->>'observedAt')::bigint`), d.id)
      .limit(observationLimit)
      .offset(((q.historyPage ?? 1) - 1) * observationLimit)
  ).map(({ origin, source, cut, ...row }) => ({
    cut,
    ...Stored.parse(row),
    source: Observation.shape.origin.catch('unknown').parse(source),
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
