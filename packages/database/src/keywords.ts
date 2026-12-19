import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  type BulkFilter,
  bulkLimit,
  comparisonLimit,
  ComparisonRow,
  type ComparisonQuery,
  type CreateListInput,
  historyLimit,
  KeywordId,
  Keyword,
  KeywordList,
  type KeywordMatrixQuery,
  Library,
  KeywordRow,
  type KeywordResultsQuery,
  type ListCondition,
  ListId,
  listLimit,
  ListName,
  ListRules,
  Position,
  type Priority,
  Reading,
  type ReadingInput,
  SavedView,
  SavedViewId,
  savedViewLimit,
  type SaveViewInput,
  type UpdateListInput,
  Description,
  KeywordStatus,
  type SaveStagesInput,
  StageName,
  defaultStages,
  stageLimit,
  type DefaultStage,
  TagName,
  Intent,
  staleAfter,
  ListFigures,
  ListIcon,
  LookColor,
  KeywordTag,
  TagId,
  tagCatalogLimit,
  type CreateTagInput,
  type UpdateTagInput,
  type KeywordScatterQuery,
  scatterColumns,
  scatterRows,
  pageSize,
  normalize,
  type Market,
  type Filter,
  type ImportKeywords,
  type Result,
} from '@crawlfoundry/contracts/keywords'
import { keywords as k, readings as r } from './schema.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

const columns = {
  id: k.id,
  phrase: k.phrase,
  market: k.market,
  language: k.language,
  device: k.device,
  engine: k.engine,
  location: sql<string | null>`nullif(${k.location},'')`,
  topic: k.topic,
  targetPage: sql<string | null>`target_page`,
  priority: sql<Priority | null>`priority`,
  lists: k.lists,
  status: sql<KeywordStatus>`status`,
  tags: sql<string[]>`tags`,
  source: k.source,
  adoptedAt: k.adoptedAt,
  tracked: k.tracked,
  createdAt: k.createdAt,
  updatedAt: k.updatedAt,
  version: k.version,
}
export async function selected(tx: Tx, s: Scope, ids: KeywordId[]) {
  const rows = await tx
    .select(columns)
    .from(k)
    .where(and(eq(k.workspaceId, s.site), inArray(k.id, ids)))
  return z.array(Keyword).parse(rows)
}
export async function existing(tx: Tx, s: Scope, market: Market, phrases: string[]) {
  const rows = await tx
    .select(columns)
    .from(k)
    .where(
      and(
        eq(k.workspaceId, s.site),
        eq(k.market, market.market),
        eq(k.language, market.language),
        eq(k.device, market.device),
        eq(k.location, market.location ?? ''),
        eq(k.engine, market.engine),
        inArray(k.normalized, phrases.map(normalize)),
      ),
    )
  return z.array(Keyword).parse(rows)
}
export async function add(
  tx: Tx,
  s: Scope,
  request: ImportKeywords,
  entry: ImportKeywords['entries'][number],
  now: number,
) {
  const { market, language, engine, device, location, source, tracked, list, status, tags } = request
  // Keep id and version server-generated. Drizzle's multi-column insert
  // would explicitly name these protected columns even for DEFAULT.
  const result =
    await tx.execute(sql`INSERT INTO data.keyword(workspace_id,phrase,normalized,topic,market,language,device,engine,location,source,tracked,lists,status,tags,created_at,updated_at,adopted_at)
  VALUES(${s.site},${entry.phrase},${normalize(entry.phrase)},${entry.topic},${market},${language},${device},${engine},${location ?? ''},${source},${tracked},
  ${list ? sql`ARRAY[${list}]::text[]` : sql`'{}'::text[]`},${status ?? 'backlog'},${sql.param(tags ?? [])}::text[],${now},${now},${now}) RETURNING id`)
  return KeywordId.parse(result.rows[0]?.id)
}

export async function replace(tx: Tx, s: Scope, entry: Keyword, now: number) {
  const rows = await tx.execute(sql`UPDATE data.keyword
    SET lists=${sql.param(entry.lists)}::text[],
      tracked=${entry.tracked},
      topic=${entry.topic},
      target_page=${entry.targetPage ?? null},
      priority=${entry.priority ?? null},
      status=coalesce(${entry.status ?? null},status),
      tags=coalesce(${entry.tags ? sql`${sql.param(entry.tags)}::text[]` : null},tags),
      updated_at=greatest(created_at,${now}),
      version=version+1
    WHERE workspace_id=${s.site} AND id=${entry.id} AND version=${entry.version}
    RETURNING id`)
  return rows.rows.length === 1
}
export async function replaceBatch(tx: Tx, s: Scope, entries: Keyword[], now: number) {
  let updated = 0
  for (let i = 0; i < entries.length; i += 500) {
    const chunk = entries.slice(i, i + 500).map((entry) => ({
      id: entry.id,
      version: entry.version,
      lists: entry.lists,
      tracked: entry.tracked,
      topic: entry.topic,
      target_page: entry.targetPage ?? null,
      priority: entry.priority ?? null,
      status: entry.status ?? null,
      tags: entry.tags ?? null,
    }))
    const res = await tx.execute(sql`UPDATE data.keyword k
      SET lists=ARRAY(SELECT jsonb_array_elements_text(v.lists)),
        tracked=v.tracked,
        topic=v.topic,
        target_page=v.target_page,
        priority=v.priority,
        status=coalesce(v.status,k.status),
        tags=CASE WHEN v.tags IS NULL THEN k.tags ELSE ARRAY(SELECT jsonb_array_elements_text(v.tags)) END,
        updated_at=greatest(k.created_at,${now}),
        version=k.version+1
      FROM jsonb_to_recordset(${JSON.stringify(chunk)}::jsonb)
        AS v(id uuid,version integer,lists jsonb,tracked boolean,topic text,target_page text,priority text,status text,tags jsonb)
      WHERE k.workspace_id=${s.site} AND k.id=v.id AND k.version=v.version
      RETURNING k.id`)
    if (res.rows.length !== chunk.length) return -1
    updated += res.rows.length
  }
  return updated
}
export async function remove(tx: Tx, s: Scope, ids: KeywordId[]) {
  if (ids.length === 0) return false
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100)
    const result = await tx.execute(
      sql`SELECT data.erase_keywords(${s.site},${sql.param(batch)}::uuid[]) AS erased`,
    )
    if (result.rows[0]?.erased !== true) return false
  }
  return true
}

export async function record(
  tx: Tx,
  s: Scope,
  id: KeywordId,
  reading: ReadingInput,
  best: Result | undefined,
) {
  const { kind, source, observedAt, value } = reading
  const where = and(eq(r.workspaceId, s.site), eq(r.keywordId, id), eq(r.kind, kind), eq(r.profile, ''))
  const [previous] = await tx
    .select({ same: sql<boolean>`${r.source}=${source} and ${r.value}=${JSON.stringify(value)}::jsonb` })
    .from(r)
    .where(and(where, eq(r.observedAt, observedAt)))
  if (previous) return previous.same ? 'same' : 'conflict'
  const limit = kind === 'metrics' ? 24 : 365
  const [boundary] = await tx
    .select({ at: r.observedAt })
    .from(r)
    .where(where)
    .orderBy(desc(r.observedAt))
    .offset(limit - 1)
    .limit(1)
  if (boundary && boundary.at > observedAt) return 'conflict'
  await tx.insert(r).values({
    workspaceId: s.site,
    keywordId: id,
    kind,
    source,
    observedAt,
    value,
    depth: reading.kind === 'serp' ? reading.value.depth : null,
    position: best?.organic ?? null,
    absolute: best?.absolute ?? null,
    landing: best?.url ?? null,
  })
  return 'stored'
}

// A manual import and a purchased observation can share a timestamp.
const newest = sql`observed_at DESC,(source='provider') DESC`
const readingProjection = sql`jsonb_build_object('kind',kind,'observedAt',observed_at,'source',source,
 'costCents',CASE WHEN source='provider' THEN NULL ELSE 0 END,'value',value)`
const positionProjection = sql`jsonb_build_object('observedAt',observed_at,'source',source,'organic',position,'absolute',absolute,'url',landing,'depth',depth)
 || CASE WHEN value ? 'features' THEN jsonb_build_object('features',value->'features') ELSE '{}'::jsonb END`
const compactProjection = sql`jsonb_build_object('observedAt',observed_at,'source',source,'organic',position,'absolute',absolute,'url',nullif(landing,''),'depth',depth,'compact',true)`
const keywordProjection = sql`k.id,k.phrase,k.topic,k.target_page AS "targetPage",k.priority,k.source,k.adopted_at AS "adoptedAt",k.market,k.language,k.device,nullif(k.location,'') AS location,k.engine,k.lists,
 k.status,k.tags,k.tracked,k.created_at AS "createdAt",k.updated_at AS "updatedAt",k.version`
const projection = sql`${keywordProjection},m.metrics,p.latest AS position,p.prior AS previous`
function rankReadings(s: Scope, since?: number, depth?: number) {
  const period = since === undefined ? sql`` : sql`AND observed_at >= ${since}`
  const exact = depth === undefined ? sql`` : sql`AND depth = ${depth}`
  return sql`FROM data.keyword_reading WHERE workspace_id=${s.site} AND keyword_id=k.id AND kind='serp' ${period} ${exact}`
}
function positionSeries(
  s: Scope,
  keywordId: KeywordId | SQL,
  since?: number,
  depth?: number,
  limit?: number,
) {
  const period = since === undefined ? sql`` : sql`AND observed_at >= ${since}`
  const exact = depth === undefined ? sql`` : sql`AND depth = ${depth}`
  const cap = limit === undefined ? sql`` : sql`ORDER BY ${newest} LIMIT ${limit}`
  const sinceParam = since === undefined ? sql`NULL::bigint` : sql`${since}::bigint`
  const depthParam = depth === undefined ? sql`NULL::integer` : sql`${depth}::integer`
  const limitParam = limit === undefined ? sql`NULL::integer` : sql`${limit}::integer`
  return sql`(
    SELECT observed_at,source,depth,${positionProjection} AS obs
    FROM data.keyword_reading
    WHERE workspace_id=${s.site} AND keyword_id=${keywordId} AND kind='serp' ${period} ${exact}
    ${cap}
  ) UNION ALL (
    SELECT observed_at,source,depth,${compactProjection} AS obs
    FROM data.keyword_positions(${s.site},ARRAY[${keywordId}]::uuid[],${sinceParam},${depthParam},${limitParam})
  )`
}
// Filter before selecting the last observation per UTC day. The table,
// totals, movement filters and matrix all use the same pairs of days.
function dailyReadings(source: ReturnType<typeof rankReadings>, limit: 2 | 12) {
  return sql`SELECT DISTINCT ON (observed_at / 86400000) kind,observed_at,source,position,absolute,landing,depth,value
    ${source} ORDER BY observed_at / 86400000 DESC,${newest} LIMIT ${limit}`
}
function dailyPositions(source: SQL, limit: 2 | 12) {
  return sql`SELECT DISTINCT ON (observed_at / 86400000) observed_at,source,depth,obs
    FROM (${source}) combined ORDER BY observed_at / 86400000 DESC,${newest} LIMIT ${limit}`
}
// The newest metrics per keyword: own readings first, gaps filled from keyword
// research of the website in the same market and language (free, already paid
// for there), remaining gaps from the domain profile of the customer: volume,
// difficulty, intent and result page types of a ranked or gap keyword. Matches
// by the folded phrase like rankings do. Measured values are never replaced.
function knownMetrics(s: Scope, ids: SQL) {
  return sql`SELECT coalesce(x.keyword_id,mk.keyword_id) AS keyword_id,'metrics'::text AS kind,
   coalesce(x.observed_at,mk.observed_at) AS observed_at,coalesce(x.source,'provider') AS source,
   CASE WHEN mk.keyword_id IS NULL THEN x.value WHEN x.keyword_id IS NULL THEN mk.value
     ELSE mk.value || jsonb_strip_nulls(x.value - 'trend') || jsonb_build_object('trend',
       CASE WHEN jsonb_array_length(coalesce(x.value->'trend','[]'::jsonb))>0 THEN x.value->'trend'
         ELSE coalesce(mk.value->'trend','[]'::jsonb) END)
   END AS value
  FROM (${measuredMetrics(s, ids)}) x
  FULL JOIN (
   SELECT keyword_id::uuid AS keyword_id,observed_at,
     jsonb_build_object('volume',value->'volume','difficulty',value->'difficulty','competition',value->'competition',
       'cpc',value->'cpc','intent',value->'intent','trend',coalesce(value->'trend','[]'::jsonb))
     || CASE WHEN jsonb_typeof(value->'serpTypes')='array' THEN jsonb_build_object('serpTypes',value->'serpTypes') ELSE '{}'::jsonb END AS value
   FROM data.domain_keyword_stats(${s.site},${ids})
  ) mk ON mk.keyword_id=x.keyword_id`
}
function measuredMetrics(s: Scope, ids: SQL) {
  return sql`SELECT coalesce(o.keyword_id,r.keyword_id) AS keyword_id,'metrics'::text AS kind,
   CASE WHEN r.keyword_id IS NULL THEN o.observed_at WHEN o.keyword_id IS NULL THEN r.observed_at
     ELSE greatest(o.observed_at,r.observed_at) END AS observed_at,
   coalesce(o.source,'file') AS source,
   CASE WHEN r.keyword_id IS NULL THEN o.value WHEN o.keyword_id IS NULL THEN r.value
     ELSE r.value || jsonb_strip_nulls(o.value - 'trend') || jsonb_build_object('trend',
       CASE WHEN jsonb_array_length(coalesce(o.value->'trend','[]'::jsonb))>0 THEN o.value->'trend' ELSE r.value->'trend' END)
   END AS value
  FROM (SELECT keyword_id,observed_at,source,value FROM data.keyword_metrics(${s.site},${ids})) o
  FULL JOIN (
   SELECT DISTINCT ON (k.id) k.id AS keyword_id,d.measured_at AS observed_at,jsonb_build_object(
     'volume',d.volume,'difficulty',d.difficulty,'competition',d.competition,
     'cpc',CASE WHEN d.cpc_minor IS NULL THEN NULL ELSE jsonb_build_object('minor',d.cpc_minor,'currency',d.cpc_currency) END,
     'intent',d.intent,'trend',d.trend) AS value
   FROM data.keyword k JOIN data.discovery_metric d ON d.workspace_id=k.workspace_id AND d.market=k.market
     AND d.language=k.language AND d.key=data.rank_fold(k.normalized)
   WHERE k.workspace_id=${s.site} AND (${ids} IS NULL OR k.id=ANY(${ids}))
     AND (d.volume IS NOT NULL OR d.difficulty IS NOT NULL OR d.competition IS NOT NULL
       OR d.cpc_minor IS NOT NULL OR d.intent IS NOT NULL OR jsonb_array_length(d.trend)>0)
   ORDER BY k.id,d.measured_at DESC
  ) r ON r.keyword_id=o.keyword_id`
}
// Whole workspace: metrics and the two newest positions of every keyword are
// resolved once per statement (cf_metrics, cf_positions) instead of per row,
// so tables, sums, lists and the matrix scale to many keywords.
function wholeSet(q: {
  addresses?: string[] | undefined
  daily?: boolean | undefined
  id?: KeywordId | undefined
}) {
  return !q.addresses && !q.daily && !q.id
}
function recentCtes(
  s: Scope,
  q: Pick<Filter, 'since' | 'daily' | 'rankDepth'> & { addresses?: string[]; id?: KeywordId },
): SQL[] {
  if (!wholeSet(q)) return []
  const { since, rankDepth } = q
  const period = since === undefined ? sql`` : sql`AND observed_at >= ${since}`
  const exact = rankDepth === undefined ? sql`` : sql`AND depth = ${rankDepth}`
  return [
    sql`cf_metrics AS MATERIALIZED (
 ${knownMetrics(s, sql`NULL::uuid[]`)})`,
    sql`cf_positions AS MATERIALIZED (
 SELECT keyword_id,(array_agg(obs ORDER BY rn))[1] AS latest,(array_agg(obs ORDER BY rn))[2] AS prior
 FROM (
   SELECT keyword_id,obs,row_number() OVER (PARTITION BY keyword_id ORDER BY ${newest}) AS rn
   FROM (
     SELECT keyword_id,observed_at,source,${positionProjection} AS obs
     FROM data.keyword_reading WHERE workspace_id=${s.site} AND kind='serp' ${period} ${exact}
     UNION ALL
     SELECT keyword_id,observed_at,source,${compactProjection} AS obs
     FROM data.keyword_positions(${s.site},NULL::uuid[],${since === undefined ? sql`NULL::bigint` : sql`${since}::bigint`},${rankDepth === undefined ? sql`NULL::integer` : sql`${rankDepth}::integer`},NULL::integer)
   ) every
 ) ranked WHERE rn<=2 GROUP BY keyword_id)`,
  ]
}
// Prefix for statements that use recent() without CTEs of their own.
function withRecent(ctes: SQL[]) {
  return ctes.length ? sql`WITH ${sql.join(ctes, sql`,`)} ` : sql``
}
// Whole-set reads keep tens of thousands of metric rows in memory instead of
// temporary files and can hash them against the selection.
async function roomy(tx: Tx) {
  await tx.execute(sql`SET LOCAL work_mem='64MB'`)
}
function recent(
  s: Scope,
  {
    addresses,
    since,
    id,
    daily,
    rankDepth,
  }: Pick<Filter, 'since' | 'daily' | 'rankDepth'> & { addresses?: string[]; id?: KeywordId },
) {
  // Select the two measurements before inspecting their URLs. A missing
  // result in the latest run must not fall back to a better, older position.
  // A domain's best rank may belong to a different landing page.
  const readings = rankReadings(s, since, rankDepth)
  const source = daily
    ? sql`FROM (${dailyReadings(readings, 2)}) daily`
    : sql`${readings} ORDER BY ${newest} LIMIT 2`
  const positions = addresses
    ? sql`SELECT observed_at,source,${positionProjection} AS obs
 FROM (SELECT observed_at,source,depth,value ${source}) measurements
 LEFT JOIN LATERAL (
    SELECT (hit->>'organic')::int AS position,(hit->>'absolute')::int AS absolute,hit->>'url' AS landing
    FROM jsonb_array_elements(measurements.value->'results') hit
    WHERE hit->>'organic' IS NOT NULL AND hit->>'url'=ANY(${sql.param(addresses)}::text[])
    ORDER BY position LIMIT 1
 ) page ON true`
    : daily
      ? sql`SELECT observed_at,source,obs FROM (${dailyPositions(positionSeries(s, sql`k.id`, since, rankDepth), 2)}) daily`
      : sql`SELECT observed_at,source,obs FROM (${positionSeries(s, sql`k.id`, since, rankDepth, 2)}) combined ORDER BY ${newest} LIMIT 2`
  const metrics = sql`LEFT JOIN (
 SELECT keyword_id,kind,source,value,observed_at,${readingProjection} AS metrics FROM (${knownMetrics(s, sql`${sql.param(id ? [id] : null)}::uuid[]`)}) known
 ) m ON m.keyword_id=k.id`
  if (wholeSet({ addresses, daily, id }))
    return sql`LEFT JOIN (SELECT keyword_id,kind,source,value,observed_at,${readingProjection} AS metrics FROM cf_metrics) m ON m.keyword_id=k.id
 LEFT JOIN cf_positions p ON p.keyword_id=k.id`
  return sql`${metrics}
 LEFT JOIN LATERAL (
 SELECT (array_agg(obs ORDER BY ${newest}))[1] AS latest,(array_agg(obs ORDER BY ${newest}))[2] AS prior
 FROM (${positions}) snapshots
 ) p ON true`
}
function parseRow(row: unknown) {
  const times = z
    .object({
      createdAt: z.coerce.number(),
      updatedAt: z.coerce.number(),
      adoptedAt: z.coerce.number().nullable().default(null),
    })
    .parse(row)
  if (!row || typeof row !== 'object') throw new Error('Missing keyword row')
  return KeywordRow.parse({ ...row, ...times })
}
const latestOrganic = sql`(p.latest->>'organic')::int`
const priorOrganic = sql`(p.prior->>'organic')::int`
const volume = sql`(m.value->>'volume')::bigint`
const difficulty = sql`(m.value->>'difficulty')::int`
const intentCol = sql`m.value->>'intent'`
const cpcCol = sql`(m.value#>>'{cpc,minor}')::bigint`
const measuredAt = sql`m.observed_at`
const staleBefore = sql`((extract(epoch FROM now())*1000)::bigint-${staleAfter})`
// Newest month against the month before, only for adjacent months with demand.
const lastMonth = sql`(m.value#>>'{trend,-1,volume}')::numeric`
const priorMonth = sql`(m.value#>>'{trend,-2,volume}')::numeric`
const momentum = sql`CASE WHEN ${priorMonth}>0
  AND (m.value#>>'{trend,-2,month}')::date=((m.value#>>'{trend,-1,month}')::date-interval '1 month')::date
  THEN round((${lastMonth}-${priorMonth})*100/${priorMonth}) END`
const priorityScore = sql`CASE k.priority WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 END`
// Board order: the stage a keyword has reached.
const statusScore = sql`coalesce((SELECT st.position FROM data.keyword_stage st WHERE st.workspace_id=k.workspace_id AND st.key=k.status),array_position(ARRAY['backlog','researched','in_progress','published','archived'],k.status) - 1,99)`
const comparable = sql`p.latest->>'source'=p.prior->>'source' AND p.latest->>'depth'=p.prior->>'depth'`
const focuses = {
  tracked: sql`k.tracked`,
  untracked: sql`NOT k.tracked`,
  missing: sql`${volume} IS NULL`,
  easy: sql`${difficulty}<=40`,
  top3: sql`${latestOrganic}<=3`,
  top10: sql`${latestOrganic}<=10`,
  up: sql`${comparable} AND ${latestOrganic}<${priorOrganic}`,
  down: sql`${comparable} AND ${latestOrganic}>${priorOrganic}`,
  new: sql`${comparable} AND ${priorOrganic} IS NULL AND ${latestOrganic} IS NOT NULL`,
}
function numericSql(
  expr: SQL,
  c: { operator: 'gte' | 'lte' | 'eq'; value: number } | { operator: 'missing' | 'present' },
): SQL {
  switch (c.operator) {
    case 'missing':
      return sql`${expr} IS NULL`
    case 'present':
      return sql`${expr} IS NOT NULL`
    case 'gte':
      return sql`${expr}>=${c.value}`
    case 'lte':
      return sql`${expr}<=${c.value}`
    case 'eq':
      return sql`${expr}=${c.value}`
  }
}
function conditionSql(c: ListCondition): SQL {
  switch (c.field) {
    case 'phrase':
      if (c.operator === 'contains') return sql`strpos(k.normalized,${normalize(c.value)})>0`
      if (c.operator === 'not_contains') return sql`strpos(k.normalized,${normalize(c.value)})=0`
      return sql`k.normalized=${normalize(c.value)}`
    case 'volume':
      return numericSql(volume, c)
    case 'difficulty':
      return numericSql(difficulty, c)
    case 'position':
      return numericSql(latestOrganic, c)
    case 'intent':
      if (c.operator === 'missing') return sql`${intentCol} IS NULL`
      if (c.operator === 'in') return sql`${intentCol}=ANY(${sql.param(c.values)}::text[])`
      return sql`(${intentCol} IS NULL OR NOT (${intentCol}=ANY(${sql.param(c.values)}::text[])))`
    case 'origin':
      if (c.operator === 'in') return sql`k.source=ANY(${sql.param(c.values)}::text[])`
      return sql`NOT (k.source=ANY(${sql.param(c.values)}::text[]))`
    case 'status':
      if (c.operator === 'in') return sql`k.status=ANY(${sql.param(c.values)}::text[])`
      return sql`NOT (k.status=ANY(${sql.param(c.values)}::text[]))`
    case 'tag':
      if (c.operator === 'in') return sql`k.tags && ${sql.param(c.values)}::text[]`
      return sql`NOT (k.tags && ${sql.param(c.values)}::text[])`
    case 'cpc':
      return numericSql(cpcCol, c)
    case 'topic':
      if (c.operator === 'missing') return sql`k.topic IS NULL`
      if (c.operator === 'present') return sql`k.topic IS NOT NULL`
      if (c.operator === 'equals') return sql`lower(k.topic)=lower(${c.value})`
      if (c.operator === 'contains') return sql`strpos(lower(k.topic),lower(${c.value}))>0`
      return sql`FALSE`
    case 'data':
      if (c.operator === 'missing') return sql`${volume} IS NULL`
      if (c.operator === 'stale') return sql`(${volume} IS NOT NULL AND ${measuredAt}<${staleBefore})`
      return sql`(${volume} IS NOT NULL AND ${measuredAt}>=${staleBefore})`
  }
}
function rulesClause(rules: ListRules): SQL {
  const sep = rules.match === 'all' ? sql` AND ` : sql` OR `
  return sql`(${sql.join(rules.conditions.map(conditionSql), sep)})`
}
const bandClauses = {
  top3: sql`${latestOrganic}<=3`,
  pos4_10: sql`${latestOrganic} BETWEEN 4 AND 10`,
  pos11_20: sql`${latestOrganic} BETWEEN 11 AND 20`,
  pos21_plus: sql`${latestOrganic}>20`,
  unranked: sql`${latestOrganic} IS NULL`,
}
async function listFilterClause(tx: Tx, s: Scope, q: Pick<BulkFilter, 'list' | 'listId'>) {
  if (q.listId) {
    const found = await tx.execute(
      sql`SELECT name,mode,rules FROM data.keyword_list WHERE workspace_id=${s.site} AND id=${q.listId}`,
    )
    const row = found.rows[0]
    if (!row) return sql`FALSE`
    const parsed = z
      .strictObject({ name: ListName, mode: z.enum(['manual', 'smart']), rules: ListRules.nullable() })
      .parse(row)
    return parsed.mode === 'smart' && parsed.rules
      ? rulesClause(parsed.rules)
      : sql`${parsed.name}=ANY(k.lists)`
  }
  if (q.list) {
    const found = await tx.execute(
      sql`SELECT mode,rules FROM data.keyword_list WHERE workspace_id=${s.site} AND name=${q.list}`,
    )
    const row = found.rows[0]
    if (row) {
      const parsed = z
        .strictObject({ mode: z.enum(['manual', 'smart']), rules: ListRules.nullable() })
        .parse(row)
      if (parsed.mode === 'smart' && parsed.rules) return rulesClause(parsed.rules)
    }
    return sql`${q.list}=ANY(k.lists)`
  }
  return undefined
}
async function buildFilter(tx: Tx, s: Scope, q: BulkFilter) {
  const clauses = [sql`k.workspace_id=${s.site}`]
  if (q.text) clauses.push(sql`strpos(k.normalized,${normalize(q.text)})>0`)
  if (q.url) clauses.push(sql`strpos(lower(p.latest->>'url'),lower(${q.url}))>0`)
  if (q.focus) clauses.push(focuses[q.focus])
  if (q.origin) clauses.push(sql`k.source=${q.origin}`)
  const listClause = await listFilterClause(tx, s, q)
  if (listClause) clauses.push(listClause)
  if (q.topic) clauses.push(sql`k.topic=${q.topic}`)
  if (q.topicState === 'assigned') clauses.push(sql`k.topic IS NOT NULL`)
  if (q.topicState === 'unassigned') clauses.push(sql`k.topic IS NULL`)
  if (q.intent === 'unknown') clauses.push(sql`${intentCol} IS NULL`)
  else if (q.intent) clauses.push(sql`${intentCol}=${q.intent}`)
  if (q.priority === 'none') clauses.push(sql`k.priority IS NULL`)
  else if (q.priority) clauses.push(sql`k.priority=${q.priority}`)
  if (q.positionBand) clauses.push(bandClauses[q.positionBand])
  if (q.market) clauses.push(sql`k.market=${q.market}`)
  if (q.device) clauses.push(sql`k.device=${q.device}`)
  if (q.language) clauses.push(sql`k.language=${q.language}`)
  if (q.tracked !== undefined) clauses.push(sql`k.tracked=${q.tracked}`)
  if (q.status) clauses.push(sql`k.status=${q.status}`)
  if (q.tag) clauses.push(sql`${q.tag}=ANY(k.tags)`)
  if (q.volumeMin !== undefined) clauses.push(sql`${volume}>=${q.volumeMin}`)
  if (q.volumeMax !== undefined) clauses.push(sql`${volume}<=${q.volumeMax}`)
  if (q.difficultyMin !== undefined) clauses.push(sql`${difficulty}>=${q.difficultyMin}`)
  if (q.difficultyMax !== undefined) clauses.push(sql`${difficulty}<=${q.difficultyMax}`)
  return sql.join(clauses, sql` AND `)
}
export async function library(tx: Tx, s: Scope, q: Filter) {
  await roomy(tx)
  const filter = await buildFilter(tx, s, q)
  const joins = recent(s, q)
  const selected = sql`CROSS JOIN LATERAL (SELECT k.cf_value AS value,k.cf_observed AS observed_at,
      CASE WHEN k.cf_value IS NOT NULL THEN jsonb_build_object('kind',k.cf_kind,'observedAt',k.cf_observed,'source',k.cf_source,
        'costCents',CASE WHEN k.cf_source='provider' THEN NULL ELSE 0 END,'value',k.cf_value) END AS metrics) m
    CROSS JOIN LATERAL (SELECT k.cf_latest AS latest,k.cf_prior AS prior) p`
  const dates =
    q.since === undefined
      ? sql``
      : sql`
   CASE WHEN count(p.latest)>0 THEN jsonb_build_object(
     'from',min((p.latest->>'observedAt')::bigint),
     'to',max((p.latest->>'observedAt')::bigint)) END AS "positionPeriod",`
  const order = {
    phrase: sql`k.normalized`,
    volume,
    difficulty,
    position: latestOrganic,
    priority: priorityScore,
    changed: sql`k.updated_at`,
    cpc: cpcCol,
    momentum,
    competition: sql`(m.value->>'competition')::int`,
    intent: intentCol,
    status: statusScore,
    topic: sql`lower(k.topic)`,
    created: sql`k.created_at`,
  }[q.order]
  const size = q.size ?? pageSize
  const metaSql = sql`SELECT count(*)::int AS total,count(*) FILTER(WHERE k.tracked)::int AS tracked,
   CASE WHEN count(*)=0 THEN jsonb_array_length(jobs.keyword_history(${s.site},NULL))>0
     OR jobs.has_rank_campaign(${s.site}) ELSE false END AS "hasOrders",
   count(*) FILTER(WHERE m.value->>'volume' IS NOT NULL)::int AS "withMetrics",
   count(p.latest)::int AS "withSerp",
   ${dates}
   count(*) FILTER(WHERE ${focuses.top10})::int AS "topTen",
   jsonb_build_object(
     'volume',sum(${volume}),'volumeCount',count(${volume}),
     'difficulty',round(avg(${difficulty}),1),'difficultyCount',count(${difficulty}),
     'topThree',count(*) FILTER(WHERE ${focuses.top3}),
     'up',count(*) FILTER(WHERE ${focuses.up}),
     'down',count(*) FILTER(WHERE ${focuses.down}),
     'new',count(*) FILTER(WHERE ${focuses.new})) AS summary,
   ARRAY(
     SELECT name FROM (
       SELECT name FROM data.keyword_list WHERE workspace_id=${s.site}
       UNION
       SELECT DISTINCT unnest(lists) AS name FROM data.keyword WHERE workspace_id=${s.site}
     ) all_lists ORDER BY name LIMIT ${listLimit}
   ) AS lists,
   ARRAY(SELECT DISTINCT topic FROM data.keyword WHERE workspace_id=${s.site} AND topic IS NOT NULL ORDER BY topic LIMIT 500) AS topics,
   ARRAY(SELECT DISTINCT unnest(tags) AS tag FROM data.keyword WHERE workspace_id=${s.site} ORDER BY tag LIMIT 500) AS tags,
   (SELECT coalesce(jsonb_object_agg(st,n),'{}'::jsonb) FROM (
     SELECT k.status AS st,count(*)::int AS n FROM sel k ${selected} GROUP BY k.status
   ) g) AS stages,
   jsonb_build_object(${sql.join(
     Intent.options.map((v) => sql`${v}::text,count(*) FILTER(WHERE ${intentCol}=${v})`),
     sql`,`,
   )},'unknown',count(*) FILTER(WHERE ${intentCol} IS NULL)) AS intents
 FROM sel k ${selected}`
  const readings = rankReadings(s, q.since, q.rankDepth)
  const positions = positionSeries(s, sql`k.id`, q.since, q.rankDepth)
  // Group before limiting so repeated measurements never displace a previous UTC day.
  // Full SERPs are kept for 365 readings / 400 days; older positions come from keyword_position.
  const tracking = q.tracked
    ? sql`,coalesce((SELECT jsonb_agg(obs ORDER BY observed_at DESC)
      FROM (${dailyPositions(positions, 12)}) daily),'[]') AS "dailyHistory",
      ARRAY(SELECT jsonb_build_object('url',hit->'url','organic',hit->'organic')
        FROM jsonb_array_elements((SELECT value->'results' ${readings}
          AND observed_at=(p.latest->>'observedAt')::bigint AND source=p.latest->>'source')) hit
        WHERE hit->>'organic' IS NOT NULL ORDER BY (hit->>'organic')::int) AS "organicResults"`
    : sql``
  const history = q.daily
    ? sql`,ARRAY(SELECT DISTINCT depth FROM (${positionSeries(s, sql`k.id`)}) depths ORDER BY depth) AS "rankDepths",
      ARRAY(SELECT jsonb_build_object('observedAt',observed_at,'volume',value->'volume')
        FROM data.keyword_metrics(${s.site},ARRAY[k.id],true) ORDER BY ${newest} LIMIT 24) AS "rankVolumes"`
    : sql`,coalesce((SELECT jsonb_agg(obs ORDER BY ${newest})
      FROM (SELECT observed_at,source,obs FROM (${positionSeries(s, sql`k.id`, q.since, q.rankDepth, 12)}) combined ORDER BY ${newest} LIMIT 12) latest),'[]') AS history`
  // One statement: the selection, its metrics and positions are resolved once
  // for figures, demand and the page.
  const direction = q.desc ? sql`DESC` : sql`ASC`
  const statement =
    await tx.execute(sql`WITH ${sql.join([...recentCtes(s, q), sql`sel AS MATERIALIZED (`], sql`,`)}
    SELECT k.*,m.value AS cf_value,m.observed_at AS cf_observed,m.kind AS cf_kind,m.source AS cf_source,
      p.latest AS cf_latest,p.prior AS cf_prior
    FROM data.keyword k ${joins} WHERE ${filter})
  SELECT (SELECT to_jsonb(x) FROM (${metaSql}) x) AS meta,
    (SELECT coalesce(jsonb_agg(d ORDER BY d.month),'[]') FROM (
      SELECT t->>'month' AS month,sum((t->>'volume')::bigint)::bigint AS volume,count(*)::int AS counted
      FROM sel k ${selected} CROSS JOIN LATERAL jsonb_array_elements(coalesce(m.value->'trend','[]')) t
      GROUP BY 1 ORDER BY 1 DESC LIMIT 12) d) AS demand,
    (SELECT coalesce(jsonb_agg(r ORDER BY r.cf_rank),'[]') FROM (
      SELECT ${projection}${history}${tracking},k.cf_rank FROM (
        SELECT k.*,row_number() OVER () AS cf_rank FROM (
          SELECT k.* FROM sel k ${selected}
          ORDER BY ${order} ${direction} NULLS LAST,k.id LIMIT ${size} OFFSET ${(q.page - 1) * size}) k
      ) k ${selected}) r) AS items`)
  const result = z
    .object({
      meta: z.unknown(),
      demand: z.array(z.unknown()),
      items: z.array(z.record(z.string(), z.unknown())),
    })
    .parse(statement.rows[0])
  const { hasOrders, positionPeriod, ...data } = z
    .strictObject({
      hasOrders: z.boolean(),
      total: z.int(),
      tracked: z.int(),
      withMetrics: z.int(),
      withSerp: z.int(),
      positionPeriod: Library.shape.positionPeriod.nullable(),
      topTen: z.int(),
      summary: Library.shape.summary.unwrap(),
      lists: z.array(ListName),
      topics: z.array(Description),
      tags: z.array(TagName),
      stages: Library.shape.stages.unwrap(),
      intents: Library.shape.intents.unwrap(),
    })
    .parse(result.meta)
  // Twelve newest months that keywords of the selection report.
  const demand = z
    .array(z.strictObject({ month: z.string(), volume: z.coerce.number(), counted: z.int() }))
    .parse(result.demand)
  return {
    workspaceId: s.site,
    revision: s.revision,
    ...data,
    ...(positionPeriod ? { positionPeriod } : {}),
    ...(hasOrders ? { hasOrders: true } : {}),
    demand,
    page: q.page,
    items: result.items.map((row) => {
      const rest: Record<string, unknown> = { ...row }
      delete rest.cf_rank
      return parseRow(rest)
    }),
    costCents: 0 as const,
  }
}

export async function rankingsForPage(tx: Tx, s: Scope, url: string) {
  const addresses = url.endsWith('/') && new URL(url).pathname === '/' ? [url, url.slice(0, -1)] : [url]
  const rows = await tx.execute(sql`SELECT ${projection},count(*) OVER()::int AS total
   FROM data.keyword k ${recent(s, { addresses })} WHERE k.workspace_id=${s.site}
   AND ${latestOrganic} IS NOT NULL
   ORDER BY ${latestOrganic},k.id LIMIT 100`)
  return {
    total: z
      .int()
      .nonnegative()
      .parse(rows.rows[0]?.total ?? 0),
    items: rows.rows.map(({ total, ...row }) => {
      if (total !== rows.rows[0]?.total) throw new Error('Inconsistent keyword total')
      return parseRow(row)
    }),
  }
}
export async function detail(tx: Tx, s: Scope, id: KeywordId) {
  const result = await tx.execute(
    sql`SELECT ${projection} FROM data.keyword k ${recent(s, { id })} WHERE k.workspace_id=${s.site} AND k.id=${id}`,
  )
  if (!result.rows.length) return undefined
  const entry = parseRow(result.rows[0])
  const positions = await tx.execute(
    sql`SELECT obs FROM (${positionSeries(s, id, undefined, undefined, historyLimit + 1)}) combined ORDER BY ${newest} LIMIT ${historyLimit + 1}`,
  )
  const historyMore = positions.rows.length > historyLimit
  const metrics = await tx.execute(
    sql`SELECT ${readingProjection} AS obs FROM data.keyword_metrics(${s.site},ARRAY[${id}]::uuid[],true) ORDER BY ${newest} LIMIT 24`,
  )
  const last = await tx.execute(
    sql`SELECT ${readingProjection} AS obs FROM data.keyword_reading WHERE workspace_id=${s.site} AND keyword_id=${id} AND kind='serp' ORDER BY ${newest} LIMIT 1`,
  )
  return {
    workspaceId: s.site,
    revision: s.revision,
    entry,
    history: positions.rows.slice(0, historyLimit).map((v) => Position.parse(v.obs)),
    ...(historyMore ? { historyMore: true as const } : {}),
    metricsHistory: metrics.rows.map((v) => Reading.options[0].parse(v.obs)),
    results: last.rows.length ? Reading.options[1].parse(last.rows[0]?.obs) : null,
    costCents: 0 as const,
  }
}

export async function results(tx: Tx, s: Scope, q: KeywordResultsQuery) {
  const { rows } = await tx.execute(sql`
    SELECT ${positionProjection} AS position, ${readingProjection} AS results
    FROM data.keyword_reading
    WHERE workspace_id=${s.site} AND keyword_id=${q.id} AND kind='serp'
      AND observed_at=${q.observedAt} AND source=${q.source} AND depth>=${q.minimumDepth}
      AND EXISTS (SELECT FROM data.keyword WHERE workspace_id=${s.site}
                  AND id=${q.id} AND version=${q.version})
    LIMIT 2`)
  if (rows.length !== 1) return undefined
  return {
    workspaceId: s.site,
    revision: s.revision,
    id: q.id,
    version: q.version,
    position: Position.parse(rows[0]?.position),
    results: Reading.options[1].parse(rows[0]?.results),
    costCents: 0 as const,
  }
}

export async function snapshots(tx: Tx, s: Scope, q: ComparisonQuery) {
  const source = rankReadings(s, q.since, q.tracking?.depth)
  const readings = q.tracking ? sql`FROM (${dailyReadings(source, 2)}) daily` : source
  const tracked = q.tracking ? sql`AND k.tracked` : sql``
  const where = sql`k.workspace_id=${s.site} AND k.market=${q.market} AND k.language=${q.language}
   AND k.device=${q.device} AND k.location=${q.location ?? ''} ${tracked}
   AND EXISTS(SELECT ${source})`
  const result = await tx.execute(sql`
 WITH sample AS (
   SELECT id,phrase,tracked,version,normalized FROM data.keyword k WHERE ${where}
   ORDER BY k.normalized,k.id LIMIT ${comparisonLimit} OFFSET ${(q.page - 1) * comparisonLimit}
 )
 SELECT k.id,k.phrase,k.tracked,k.version,m.volume,m.stats,
  ARRAY(SELECT ${readingProjection} ${readings} ORDER BY ${newest} LIMIT 2) AS readings
 FROM sample k LEFT JOIN (
   SELECT keyword_id,value->'volume' AS volume, jsonb_build_object('intent',value->'intent','cpc',value->'cpc',
     'difficulty',value->'difficulty','observedAt',observed_at) AS stats
   FROM data.keyword_metrics(${s.site},ARRAY(SELECT id FROM sample))
 ) m ON m.keyword_id=k.id ORDER BY k.normalized,k.id`)
  const count = await tx.execute(sql`SELECT count(*)::int AS n FROM data.keyword k WHERE ${where}`)
  const rows = z
    .array(
      z.strictObject({
        id: KeywordId,
        phrase: z.string(),
        tracked: z.boolean(),
        version: z.int(),
        volume: ComparisonRow.shape.volume,
        stats: ComparisonRow.shape.stats.unwrap().nullable(),
        readings: z.array(Reading.options[1]).min(1).max(2),
      }),
    )
    .parse(result.rows)
  return { rows, total: z.int().parse(count.rows[0]?.n) }
}

const listRow = z.strictObject({
  id: ListId,
  name: ListName,
  mode: z.enum(['manual', 'smart']),
  rules: ListRules.nullable(),
  color: LookColor,
  icon: ListIcon,
  createdAt: z.coerce.number(),
  updatedAt: z.coerce.number(),
})
// Count, coverage and sums of the keywords matching one condition.
function figureColumns(condition: SQL, n: number) {
  const c = (name: string) => sql.raw(name + n)
  return sql`count(*) FILTER (WHERE ${condition})::int AS ${c('n')},
    count(${volume}) FILTER (WHERE ${condition})::int AS ${c('w')},
    coalesce(sum(${volume}) FILTER (WHERE ${condition}),0)::bigint AS ${c('v')},
    round(avg(${difficulty}) FILTER (WHERE ${condition}),1)::float8 AS ${c('d')},
    count(*) FILTER (WHERE ${condition} AND ${focuses.top10})::int AS ${c('t')}`
}
const figureRow = z.record(z.string(), z.coerce.number().nullable())
function readFigures(row: z.infer<typeof figureRow>, n: number) {
  return {
    count: row['n' + n] ?? 0,
    figures: ListFigures.parse({
      withVolume: row['w' + n] ?? 0,
      volume: row['v' + n] ?? 0,
      difficulty: row['d' + n] ?? null,
      topTen: row['t' + n] ?? 0,
    }),
  }
}
// Figures of up to 50 conditions in one pass over the workspace.
async function figuresOf(tx: Tx, s: Scope, conditions: SQL[]) {
  const out: ReturnType<typeof readFigures>[] = []
  for (let i = 0; i < conditions.length; i += 50) {
    const batch = conditions.slice(i, i + 50)
    const result = await tx.execute(
      sql`${withRecent(recentCtes(s, {}))}SELECT ${sql.join(
        batch.map((condition, n) => figureColumns(condition, n)),
        sql`, `,
      )} FROM data.keyword k ${recent(s, {})} WHERE k.workspace_id=${s.site}`,
    )
    const row = figureRow.parse(result.rows[0] ?? {})
    batch.forEach((_, n) => out.push(readFigures(row, n)))
  }
  return out
}
async function projectLists(tx: Tx, s: Scope, items: z.infer<typeof listRow>[]) {
  const figures = await figuresOf(
    tx,
    s,
    items.map((item) =>
      item.mode === 'smart' && item.rules ? rulesClause(item.rules) : sql`${item.name}=ANY(k.lists)`,
    ),
  )
  return items.map((item, i) => KeywordList.parse({ ...item, ...figures[i] }))
}
// Count, figures and the ten largest matches of rules not yet saved.
export async function previewList(tx: Tx, s: Scope, rules: ListRules) {
  await roomy(tx)
  const condition = rulesClause(rules)
  const joins = recent(s, {})
  const result =
    await tx.execute(sql`${withRecent(recentCtes(s, {}))}SELECT ${figureColumns(condition, 0)},
    (SELECT coalesce(jsonb_agg(top),'[]') FROM (
      SELECT k.id,k.phrase,${volume} AS volume,${difficulty} AS difficulty
      FROM data.keyword k ${joins} WHERE k.workspace_id=${s.site} AND ${condition}
      ORDER BY ${volume} DESC NULLS LAST,k.normalized LIMIT 10) top) AS items
    FROM data.keyword k ${joins} WHERE k.workspace_id=${s.site}`)
  const { items, ...figureValues } = z
    .object({ items: z.array(z.unknown()) })
    .catchall(z.coerce.number().nullable())
    .parse(result.rows[0])
  const { count, figures } = readFigures(figureValues, 0)
  return {
    workspaceId: s.site,
    count,
    figures,
    items: z
      .array(
        z.strictObject({
          id: KeywordId,
          phrase: z.string(),
          volume: z.coerce.number().nullable(),
          difficulty: z.coerce.number().nullable(),
        }),
      )
      .parse(items),
  }
}
export async function lists(tx: Tx, s: Scope) {
  await roomy(tx)
  const res = await tx.execute(
    sql`SELECT id,name,mode,rules,color,icon,created_at AS "createdAt",updated_at AS "updatedAt" FROM data.keyword_list WHERE workspace_id=${s.site} ORDER BY lower(name),name LIMIT ${listLimit}`,
  )
  return projectLists(
    tx,
    s,
    res.rows.map((r) => listRow.parse(r)),
  )
}
export async function ensureManualList(tx: Tx, s: Scope, name: string, now: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const found = await tx.execute(
    sql`SELECT mode FROM data.keyword_list WHERE workspace_id=${s.site} AND name=${name}`,
  )
  const existingRow = found.rows[0]
  if (existingRow) return existingRow.mode === 'smart' ? ('smart_conflict' as const) : ('ok' as const)
  const totalRes = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword_list WHERE workspace_id=${s.site}`,
  )
  if (z.int().parse(totalRes.rows[0]?.n) >= listLimit) return 'limit_reached' as const
  await tx.execute(
    sql`INSERT INTO data.keyword_list(workspace_id,name,mode,rules,created_at,updated_at)
      VALUES(${s.site},${name},'manual',NULL,${now},${now}) ON CONFLICT (workspace_id,name) DO NOTHING`,
  )
  return 'ok' as const
}
export async function createList(tx: Tx, s: Scope, input: CreateListInput, now: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const totalRes = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword_list WHERE workspace_id=${s.site}`,
  )
  if (z.int().parse(totalRes.rows[0]?.n) >= listLimit) return { status: 'limit_reached' as const }
  const rulesJson = input.mode === 'smart' ? JSON.stringify(input.rules) : null
  const inserted = await tx.execute(
    sql`INSERT INTO data.keyword_list(workspace_id,name,mode,rules,color,icon,created_at,updated_at)
      VALUES(${s.site},${input.name},${input.mode},${rulesJson}::jsonb,${input.color ?? 'teal'},${input.icon ?? 'list'},${now},${now})
      ON CONFLICT (workspace_id,name) DO NOTHING
      RETURNING id,name,mode,rules,color,icon,created_at AS "createdAt",updated_at AS "updatedAt"`,
  )
  if (inserted.rows.length === 0) return { status: 'conflict' as const }
  const [list] = await projectLists(tx, s, [listRow.parse(inserted.rows[0])])
  return { status: 'ok' as const, list: list! }
}
export async function updateList(tx: Tx, s: Scope, id: ListId, input: UpdateListInput, now: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const found = await tx.execute(
    sql`SELECT id,name,mode,rules,color,icon,created_at AS "createdAt",updated_at AS "updatedAt"
      FROM data.keyword_list WHERE workspace_id=${s.site} AND id=${id} FOR UPDATE`,
  )
  const raw = found.rows[0]
  if (!raw) return { status: 'not_found' as const }
  const existingRow = listRow.parse(raw)
  if (existingRow.mode === 'manual' && input.rules !== undefined) return { status: 'invalid' as const }
  const nextName = input.name ?? existingRow.name
  if (nextName !== existingRow.name) {
    const clash = await tx.execute(
      sql`SELECT id FROM data.keyword_list WHERE workspace_id=${s.site} AND name=${nextName} AND id<>${id}`,
    )
    if (clash.rows.length > 0) return { status: 'conflict' as const }
  }
  const nextRules = existingRow.mode === 'smart' ? (input.rules ?? existingRow.rules) : null
  const updated = await tx.execute(
    sql`UPDATE data.keyword_list
      SET name=${nextName},rules=${nextRules ? JSON.stringify(nextRules) : null}::jsonb,
          color=${input.color ?? existingRow.color},icon=${input.icon ?? existingRow.icon},
          updated_at=greatest(created_at,${now})
      WHERE workspace_id=${s.site} AND id=${id}
      RETURNING id,name,mode,rules,color,icon,created_at AS "createdAt",updated_at AS "updatedAt"`,
  )
  if (existingRow.mode === 'manual' && nextName !== existingRow.name) {
    await tx.execute(
      sql`UPDATE data.keyword
        SET lists=ARRAY(
          SELECT x FROM unnest(array_replace(lists,${existingRow.name},${nextName})) WITH ORDINALITY AS t(x,ord)
          GROUP BY x ORDER BY min(ord)
        ),
        updated_at=greatest(updated_at,${now}),
        version=version+1
        WHERE workspace_id=${s.site} AND ${existingRow.name}=ANY(lists)`,
    )
  }
  const [list] = await projectLists(tx, s, [listRow.parse(updated.rows[0])])
  return { status: 'ok' as const, list: list! }
}
export async function deleteList(tx: Tx, s: Scope, id: ListId, now: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const found = await tx.execute(
    sql`SELECT name,mode FROM data.keyword_list WHERE workspace_id=${s.site} AND id=${id} FOR UPDATE`,
  )
  const row = found.rows[0]
  if (!row) return false
  const parsed = z.strictObject({ name: ListName, mode: z.enum(['manual', 'smart']) }).parse(row)
  if (parsed.mode === 'manual') {
    await tx.execute(
      sql`UPDATE data.keyword
        SET lists=array_remove(lists,${parsed.name}),
            updated_at=greatest(updated_at,${now}),
            version=version+1
        WHERE workspace_id=${s.site} AND ${parsed.name}=ANY(lists)`,
    )
  }
  const deleted = await tx.execute(
    sql`DELETE FROM data.keyword_list WHERE workspace_id=${s.site} AND id=${id} RETURNING id`,
  )
  return deleted.rows.length === 1
}
function parseKeyword(row: unknown) {
  const times = z
    .object({
      createdAt: z.coerce.number(),
      updatedAt: z.coerce.number(),
      adoptedAt: z.coerce.number().nullable().default(null),
    })
    .parse(row)
  if (!row || typeof row !== 'object') throw new Error('Missing keyword row')
  return Keyword.parse({ ...row, ...times })
}
export async function bulkSelect(
  tx: Tx,
  s: Scope,
  selection:
    | { kind: 'ids'; ids: KeywordId[] }
    | { kind: 'filter'; filter: BulkFilter; except?: KeywordId[] | undefined },
) {
  if (selection.kind === 'ids') {
    const res = await tx.execute(
      sql`SELECT ${keywordProjection} FROM data.keyword k WHERE k.workspace_id=${s.site} AND k.id=ANY(${sql.param(selection.ids)}::uuid[])`,
    )
    return { status: 'ok' as const, rows: res.rows.map(parseKeyword) }
  }
  const filter = await buildFilter(tx, s, selection.filter)
  const joins = recent(s, selection.filter)
  const except = selection.except?.length
    ? sql` AND NOT (k.id=ANY(${sql.param(selection.except)}::uuid[]))`
    : sql``
  const res = await tx.execute(
    sql`${withRecent(recentCtes(s, selection.filter))}SELECT ${keywordProjection} FROM data.keyword k ${joins} WHERE ${filter}${except} ORDER BY k.id LIMIT ${bulkLimit + 1}`,
  )
  if (res.rows.length > bulkLimit) return { status: 'limit_reached' as const }
  return { status: 'ok' as const, rows: res.rows.map(parseKeyword) }
}
export async function matrix(tx: Tx, s: Scope, query: KeywordMatrixQuery) {
  await roomy(tx)
  const columns =
    query.axis === 'intent'
      ? ['informational', 'navigational', 'commercial', 'transactional', 'unknown']
      : query.axis === 'status'
        ? (await stages(tx, s)).map((stage) => stage.key)
        : ['top3', 'pos4_10', 'pos11_20', 'pos21_plus', 'unranked']
  const bucket =
    query.axis === 'intent'
      ? sql`coalesce(${intentCol},'unknown')`
      : query.axis === 'status'
        ? sql`k.status`
        : sql`CASE
          WHEN ${latestOrganic}<=3 THEN 'top3'
          WHEN ${latestOrganic}<=10 THEN 'pos4_10'
          WHEN ${latestOrganic}<=20 THEN 'pos11_20'
          WHEN ${latestOrganic}>20 THEN 'pos21_plus'
          ELSE 'unranked'
        END`
  const filter = await buildFilter(tx, s, query.filter)
  const joins = recent(s, query.filter)
  const grouped = await tx.execute(sql`
    WITH ${sql.join([...recentCtes(s, query.filter), sql`base AS MATERIALIZED (`], sql`,`)}
      SELECT k.topic,(${bucket}) AS bucket,coalesce(${volume},0)::bigint AS vol
      FROM data.keyword k ${joins} WHERE ${filter}
    ),
    agg AS (
      SELECT topic,bucket,count(*)::int AS cnt,coalesce(sum(vol),0)::bigint AS vol
      FROM base GROUP BY topic,bucket
    )
    SELECT topic,
      sum(cnt)::int AS total,
      sum(vol)::bigint AS volume,
      jsonb_agg(jsonb_build_object('column',bucket,'count',cnt,'volume',vol)) AS cells,
      (SELECT count(*) FROM base)::int AS all_total,(SELECT coalesce(sum(vol),0) FROM base)::bigint AS all_volume
    FROM agg
    GROUP BY topic
    ORDER BY topic IS NULL ASC,lower(topic) ASC
    LIMIT 200
  `)
  const rawRow = z.strictObject({
    all_total: z.int(),
    all_volume: z.coerce.number(),
    topic: Description.nullable(),
    total: z.int().nonnegative(),
    volume: z.coerce.number().int().nonnegative(),
    cells: z.array(
      z.strictObject({
        column: z.string(),
        count: z.int().nonnegative(),
        volume: z.coerce.number().int().nonnegative(),
      }),
    ),
  })
  const rows = grouped.rows.map((item) => {
    const parsed = rawRow.parse(item)
    const byCol = new Map(parsed.cells.map((cell) => [cell.column, cell]))
    return {
      topic: parsed.topic,
      total: parsed.total,
      volume: parsed.volume,
      cells: columns.map((column) => byCol.get(column) ?? { column, count: 0, volume: 0 }),
    }
  })
  return {
    workspaceId: s.site,
    axis: query.axis,
    columns,
    total: grouped.rows.length ? rawRow.parse(grouped.rows[0]).all_total : 0,
    volume: grouped.rows.length ? rawRow.parse(grouped.rows[0]).all_volume : 0,
    rows,
  }
}
const savedViewRow = z.strictObject({
  id: SavedViewId,
  name: SavedView.shape.name,
  state: SavedView.shape.state,
  createdAt: z.coerce.number(),
  updatedAt: z.coerce.number(),
})
export async function savedViews(tx: Tx, s: Scope) {
  const res = await tx.execute(
    sql`SELECT id,name,state,created_at AS "createdAt",updated_at AS "updatedAt"
      FROM data.keyword_saved_view WHERE workspace_id=${s.site} ORDER BY lower(name),name LIMIT ${savedViewLimit}`,
  )
  return res.rows.map((r) => SavedView.parse(savedViewRow.parse(r)))
}
export async function createSavedView(tx: Tx, s: Scope, input: SaveViewInput, now: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const totalRes = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword_saved_view WHERE workspace_id=${s.site}`,
  )
  if (z.int().parse(totalRes.rows[0]?.n) >= savedViewLimit) return { status: 'limit_reached' as const }
  const inserted = await tx.execute(
    sql`INSERT INTO data.keyword_saved_view(workspace_id,name,state,created_at,updated_at)
      VALUES(${s.site},${input.name},${JSON.stringify(input.state)}::jsonb,${now},${now})
      ON CONFLICT (workspace_id,name) DO NOTHING
      RETURNING id,name,state,created_at AS "createdAt",updated_at AS "updatedAt"`,
  )
  if (inserted.rows.length === 0) return { status: 'conflict' as const }
  return { status: 'ok' as const, view: SavedView.parse(savedViewRow.parse(inserted.rows[0])) }
}
export async function updateSavedView(
  tx: Tx,
  s: Scope,
  id: SavedViewId,
  input: SaveViewInput,
  now: number,
) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const clash = await tx.execute(
    sql`SELECT id FROM data.keyword_saved_view WHERE workspace_id=${s.site} AND name=${input.name} AND id<>${id}`,
  )
  if (clash.rows.length > 0) return { status: 'conflict' as const }
  const updated = await tx.execute(
    sql`UPDATE data.keyword_saved_view
      SET name=${input.name},state=${JSON.stringify(input.state)}::jsonb,updated_at=greatest(created_at,${now})
      WHERE workspace_id=${s.site} AND id=${id}
      RETURNING id,name,state,created_at AS "createdAt",updated_at AS "updatedAt"`,
  )
  if (updated.rows.length === 0) return { status: 'not_found' as const }
  return { status: 'ok' as const, view: SavedView.parse(savedViewRow.parse(updated.rows[0])) }
}
export async function deleteSavedView(tx: Tx, s: Scope, id: SavedViewId) {
  const deleted = await tx.execute(
    sql`DELETE FROM data.keyword_saved_view WHERE workspace_id=${s.site} AND id=${id} RETURNING id`,
  )
  return deleted.rows.length === 1
}

const tagRow = z.strictObject({
  id: TagId,
  name: TagName,
  color: LookColor,
  count: z.coerce.number().int().nonnegative(),
})
const tagSelect = sql`t.id,t.name,t.color`
async function tagCounts(tx: Tx, s: Scope, names: string[] | null) {
  const res =
    await tx.execute(sql`SELECT tag,count(*)::int AS n FROM data.keyword k CROSS JOIN LATERAL unnest(k.tags) tag
    WHERE k.workspace_id=${s.site} AND k.tags<>'{}' ${names ? sql`AND tag=ANY(${sql.param(names)}::text[])` : sql``}
    GROUP BY tag`)
  return new Map(res.rows.map((row) => [String(row.tag), Number(row.n)]))
}
export async function tags(tx: Tx, s: Scope) {
  const res = await tx.execute(
    sql`SELECT ${tagSelect} FROM data.keyword_tag t WHERE t.workspace_id=${s.site} ORDER BY lower(t.name),t.name LIMIT ${tagCatalogLimit}`,
  )
  const counts = await tagCounts(tx, s, null)
  return res.rows.map((row) =>
    KeywordTag.parse(tagRow.parse({ ...row, count: counts.get(String(row.name)) ?? 0 })),
  )
}
async function tagLock(tx: Tx, s: Scope) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-tag:' + s.site}, 0))`)
}
// Tags given to keywords join the catalog with the neutral color.
export async function ensureTags(tx: Tx, s: Scope, names: string[], now: number) {
  if (!names.length) return 'ok' as const
  await tagLock(tx, s)
  await tx.execute(sql`INSERT INTO data.keyword_tag(workspace_id,name,color,created_at,updated_at)
    SELECT ${s.site},n,'slate',${now},${now} FROM unnest(${sql.param(names)}::text[]) n
    ON CONFLICT (workspace_id,name) DO NOTHING`)
  const total = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword_tag WHERE workspace_id=${s.site}`,
  )
  return z.int().parse(total.rows[0]?.n) > tagCatalogLimit ? ('limit_reached' as const) : ('ok' as const)
}
async function readTag(tx: Tx, s: Scope, id: TagId) {
  const res = await tx.execute(
    sql`SELECT ${tagSelect} FROM data.keyword_tag t WHERE t.workspace_id=${s.site} AND t.id=${id}`,
  )
  const row = res.rows[0]
  if (!row) return undefined
  const counts = await tagCounts(tx, s, [String(row.name)])
  return KeywordTag.parse(tagRow.parse({ ...row, count: counts.get(String(row.name)) ?? 0 }))
}
export async function createTag(tx: Tx, s: Scope, input: CreateTagInput, now: number) {
  await tagLock(tx, s)
  const total = await tx.execute(
    sql`SELECT count(*)::int AS n FROM data.keyword_tag WHERE workspace_id=${s.site}`,
  )
  if (z.int().parse(total.rows[0]?.n) >= tagCatalogLimit) return { status: 'limit_reached' as const }
  const inserted =
    await tx.execute(sql`INSERT INTO data.keyword_tag(workspace_id,name,color,created_at,updated_at)
    VALUES(${s.site},${input.name},${input.color},${now},${now})
    ON CONFLICT (workspace_id,name) DO NOTHING RETURNING id`)
  const id = inserted.rows[0]?.id
  if (!id) return { status: 'conflict' as const }
  return { status: 'ok' as const, tag: (await readTag(tx, s, TagId.parse(id)))! }
}
export async function updateTag(tx: Tx, s: Scope, id: TagId, input: UpdateTagInput, now: number) {
  await tagLock(tx, s)
  const current = await readTag(tx, s, id)
  if (!current) return { status: 'not_found' as const }
  const name = input.name ?? current.name
  if (name !== current.name) {
    const clash = await tx.execute(
      sql`SELECT 1 FROM data.keyword_tag WHERE workspace_id=${s.site} AND name=${name} AND id<>${id}`,
    )
    if (clash.rows.length) return { status: 'conflict' as const }
    // A keyword that already carries the new name keeps it once.
    await tx.execute(sql`UPDATE data.keyword
      SET tags=ARRAY(SELECT x FROM unnest(array_replace(tags,${current.name},${name})) WITH ORDINALITY AS t(x,ord)
        GROUP BY x ORDER BY min(ord)),
        updated_at=greatest(updated_at,${now}),version=version+1
      WHERE workspace_id=${s.site} AND tags @> ARRAY[${current.name}]::text[]`)
  }
  await tx.execute(sql`UPDATE data.keyword_tag SET name=${name},color=${input.color ?? current.color},
    updated_at=greatest(created_at,${now}) WHERE workspace_id=${s.site} AND id=${id}`)
  return { status: 'ok' as const, tag: (await readTag(tx, s, id))! }
}
export async function deleteTag(tx: Tx, s: Scope, id: TagId, now: number) {
  await tagLock(tx, s)
  const current = await readTag(tx, s, id)
  if (!current) return false
  await tx.execute(sql`UPDATE data.keyword SET tags=array_remove(tags,${current.name}),
    updated_at=greatest(updated_at,${now}),version=version+1
    WHERE workspace_id=${s.site} AND tags @> ARRAY[${current.name}]::text[]`)
  const deleted = await tx.execute(
    sql`DELETE FROM data.keyword_tag WHERE workspace_id=${s.site} AND id=${id} RETURNING id`,
  )
  return deleted.rows.length === 1
}

// Keywords with volume and difficulty folded into a grid. Difficulty columns
// cover the used range, volume rows a log scale between smallest and largest.
export async function scatter(tx: Tx, s: Scope, q: KeywordScatterQuery) {
  await roomy(tx)
  const filter = await buildFilter(tx, s, q.filter)
  const joins = recent(s, q.filter)
  const lead = q.color === 'intent' ? sql`coalesce(${intentCol},'unknown')` : sql`k.status`
  // One statement: the selection, its range and medians, the grid and the quadrants.
  const statement = await tx.execute(sql`WITH ${sql.join(
    [
      ...recentCtes(s, q.filter),
      sql`b AS MATERIALIZED (SELECT k.phrase,${volume} AS v,${difficulty} AS d,${lead} AS c
        FROM data.keyword k ${joins} WHERE ${filter})`,
    ],
    sql`,`,
  )},
  raw AS (SELECT count(*)::int AS total,count(v) FILTER (WHERE d IS NOT NULL)::int AS plotted,
    count(v) FILTER (WHERE d IS NULL)::int AS pending,
    min(v)::float8 AS vmin,max(v)::float8 AS vmax,
    round(percentile_cont(0.5) WITHIN GROUP (ORDER BY v) FILTER (WHERE d IS NOT NULL))::bigint AS mv,
    round(percentile_cont(0.5) WITHIN GROUP (ORDER BY d) FILTER (WHERE v IS NOT NULL))::int AS md FROM b),
  st AS (SELECT raw.*,power(10,floor(log(greatest(1,vmin))))::float8 AS vlow,
    greatest(power(10,floor(log(greatest(1,vmin)))+1),power(10,ceil(log(greatest(1,vmax)+1))))::float8 AS vhigh FROM raw),
  g AS (SELECT b.*,
      CASE WHEN d IS NULL THEN NULL ELSE least(${scatterColumns - 1},greatest(0,floor(d*${scatterColumns}/100.0)))::int END AS x,
      least(${scatterRows - 1},greatest(0,floor((ln(greatest(v,1))-ln(st.vlow))/(ln(st.vhigh)-ln(st.vlow))*${scatterRows})))::int AS y,
      v>=st.mv AS large,d<st.md AS easy
    FROM b,st WHERE v IS NOT NULL)
  SELECT (SELECT to_jsonb(raw) FROM raw) AS stats,
    (SELECT coalesce(jsonb_agg(cell ORDER BY cell.y,cell.x),'[]') FROM (
      SELECT x,y,count(*)::int AS count,mode() WITHIN GROUP (ORDER BY c) AS lead,
        (array_agg(phrase ORDER BY v DESC,phrase))[1:3] AS samples FROM g WHERE x IS NOT NULL GROUP BY x,y) cell) AS cells,
    (SELECT coalesce(jsonb_agg(cell ORDER BY cell.y),'[]') FROM (
      SELECT y,count(*)::int AS count,(array_agg(phrase ORDER BY v DESC,phrase))[1:3] AS samples
      FROM g WHERE x IS NULL GROUP BY y) cell) AS pending,
    (SELECT jsonb_build_object('quick',count(*) FILTER (WHERE large AND easy),'big',count(*) FILTER (WHERE large AND NOT easy),
      'niche',count(*) FILTER (WHERE NOT large AND easy),'hold',count(*) FILTER (WHERE NOT large AND NOT easy)) FROM g WHERE x IS NOT NULL) AS quadrants`)
  const result = z
    .object({ stats: z.unknown(), cells: z.unknown(), pending: z.unknown(), quadrants: z.unknown() })
    .parse(statement.rows[0])
  const stats = z
    .strictObject({
      total: z.int(),
      plotted: z.int(),
      pending: z.int(),
      vmin: z.number().nullable(),
      vmax: z.number().nullable(),
      mv: z.coerce.number().nullable(),
      md: z.int().nullable(),
    })
    .parse(result.stats)
  const empty = { quick: 0, big: 0, niche: 0, hold: 0 }
  // Difficulty always spans 0 to 100. Volume spans whole decades on a log scale.
  const difficultyEdges = Array.from(
    { length: scatterColumns + 1 },
    (_, i) => (i * 100) / scatterColumns,
  )
  if (stats.vmin === null || stats.vmax === null)
    return {
      workspaceId: s.site,
      color: q.color,
      total: stats.total,
      plotted: 0,
      unmeasured: stats.total,
      median: null,
      difficulty: difficultyEdges,
      volume: [],
      cells: [],
      pending: [],
      quadrants: empty,
    }
  const low = 10 ** Math.floor(Math.log10(Math.max(1, stats.vmin)))
  const high = Math.max(low * 10, 10 ** Math.ceil(Math.log10(Math.max(1, stats.vmax) + 1)))
  const span = Math.log(high) - Math.log(low)
  const phrases = z.array(z.string())
  return {
    workspaceId: s.site,
    color: q.color,
    total: stats.total,
    plotted: stats.plotted,
    unmeasured: stats.total - stats.plotted - stats.pending,
    median:
      stats.plotted && stats.mv !== null && stats.md !== null
        ? { volume: stats.mv, difficulty: stats.md }
        : null,
    difficulty: difficultyEdges,
    volume: Array.from({ length: scatterRows + 1 }, (_, i) =>
      Math.round(Math.exp(Math.log(low) + (span * i) / scatterRows)),
    ),
    cells: z
      .array(
        z.strictObject({
          x: z.int(),
          y: z.int(),
          count: z.int(),
          lead: z.string(),
          samples: phrases,
        }),
      )
      .parse(result.cells),
    pending: z
      .array(z.strictObject({ y: z.int(), count: z.int(), samples: phrases }))
      .parse(result.pending),
    quadrants: z
      .strictObject({ quick: z.int(), big: z.int(), niche: z.int(), hold: z.int() })
      .parse(result.quadrants),
  }
}

// Page-1 movement per URL against the measurement before, and how often each
// host of that page ranks for the workspace's keywords in the last 30 days.
export async function serpMoves(tx: Tx, s: Scope, id: KeywordId) {
  const points = await tx.execute(sql`SELECT day,profile,observed_at FROM data.rank_point
    WHERE workspace_id=${s.site} AND keyword_id=${id} ORDER BY day DESC,observed_at DESC LIMIT 1`)
  const latest = z
    .object({ day: z.int(), profile: z.string(), observed_at: z.coerce.number() })
    .optional()
    .parse(points.rows[0])
  if (!latest) return { measuredAt: null, previousAt: null, urls: [], hosts: [] }
  const before = await tx.execute(sql`SELECT day,observed_at FROM data.rank_point
    WHERE workspace_id=${s.site} AND keyword_id=${id} AND profile=${latest.profile} AND day<${latest.day}
    ORDER BY day DESC LIMIT 1`)
  const prior = z
    .object({ day: z.int(), observed_at: z.coerce.number() })
    .optional()
    .parse(before.rows[0])
  const urls = prior
    ? await tx.execute(sql`SELECT url,min(organic)::int AS previous FROM data.rank_hit
        WHERE workspace_id=${s.site} AND keyword_id=${id} AND profile=${latest.profile} AND day=${prior.day}
          AND organic IS NOT NULL GROUP BY url LIMIT 100`)
    : { rows: [] }
  const hosts = await tx.execute(sql`WITH page AS (
      SELECT DISTINCT host FROM data.rank_hit
      WHERE workspace_id=${s.site} AND keyword_id=${id} AND profile=${latest.profile} AND day=${latest.day}
        AND organic IS NOT NULL AND organic<=10
    ), newest AS (
      SELECT DISTINCT ON (keyword_id) keyword_id,day,profile FROM data.rank_point
      WHERE workspace_id=${s.site} AND day>=${latest.day - 30} ORDER BY keyword_id,day DESC
    )
    SELECT h.host,count(DISTINCT h.keyword_id)::int AS keywords,
      count(DISTINCT h.keyword_id) FILTER (WHERE h.organic<=10)::int AS "topTen",
      round(avg(h.organic),1)::float8 AS average
    FROM page JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.host=page.host AND h.organic IS NOT NULL
    JOIN newest n ON n.keyword_id=h.keyword_id AND n.day=h.day AND n.profile=h.profile
    GROUP BY h.host LIMIT 100`)
  return {
    measuredAt: latest.observed_at,
    previousAt: prior?.observed_at ?? null,
    urls: z.array(z.object({ url: z.string(), previous: z.int().nullable() })).parse(urls.rows),
    hosts: z
      .array(
        z.object({
          host: z.string(),
          keywords: z.int(),
          topTen: z.int(),
          average: z.number().nullable(),
        }),
      )
      .parse(hosts.rows),
  }
}

// Board columns of a website. Without stored rows the five standard columns apply.
const defaultLook = {
  backlog: 'slate',
  researched: 'blue',
  in_progress: 'amber',
  published: 'teal',
  archived: 'red',
} as const satisfies Record<DefaultStage, LookColor>
const stageRow = z.strictObject({ key: KeywordStatus, name: StageName.nullable(), color: LookColor })
export async function stages(tx: Tx, s: Scope) {
  const res = await tx.execute(
    sql`SELECT key,name,color FROM data.keyword_stage WHERE workspace_id=${s.site} ORDER BY position,key LIMIT ${stageLimit}`,
  )
  const rows = res.rows.map((row) => stageRow.parse(row))
  return rows.length ? rows : defaultStages.map((key) => ({ key, name: null, color: defaultLook[key] }))
}
export async function stageCounts(tx: Tx, s: Scope) {
  const res = await tx.execute(
    sql`SELECT status,count(*)::int AS n FROM data.keyword WHERE workspace_id=${s.site} GROUP BY status`,
  )
  return new Map(res.rows.map((row) => [String(row.status), Number(row.n)]))
}
async function stageLock(tx: Tx, s: Scope) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-stage:' + s.site}, 0))`)
}
// Saves the whole column list: new columns get a fresh key, removed columns hand
// their keywords to the chosen target. Keywords never keep a missing column.
export async function saveStages(
  tx: Tx,
  s: Scope,
  input: z.output<typeof SaveStagesInput>,
  now: number,
) {
  await stageLock(tx, s)
  const before = await stages(tx, s)
  const known = new Set(before.map((stage) => stage.key))
  if (input.stages.some((stage) => stage.key && !known.has(stage.key)))
    return { status: 'not_found' as const }
  const next = input.stages.map((stage) => ({
    ...stage,
    key: stage.key ?? 's' + randomUUID().replaceAll('-', '').slice(0, 10),
  }))
  const kept = new Set(next.map((stage) => stage.key))
  const moves = new Map(input.moves.map((move) => [move.from, move.to]))
  for (const [from, to] of moves)
    if (kept.has(from) || !kept.has(to)) return { status: 'invalid' as const }
  for (const stage of before)
    if (!kept.has(stage.key))
      await tx.execute(sql`UPDATE data.keyword SET status=${moves.get(stage.key) ?? 'backlog'},
        updated_at=greatest(updated_at,${now}),version=version+1
        WHERE workspace_id=${s.site} AND status=${stage.key}`)
  // Keywords of a column that no longer exists anywhere join the backlog.
  await tx.execute(sql`UPDATE data.keyword SET status='backlog',updated_at=greatest(updated_at,${now}),version=version+1
    WHERE workspace_id=${s.site} AND NOT (status=ANY(${sql.param([...kept])}::text[]))`)
  await tx.execute(sql`DELETE FROM data.keyword_stage WHERE workspace_id=${s.site}`)
  for (const [position, stage] of next.entries())
    await tx.execute(sql`INSERT INTO data.keyword_stage(workspace_id,key,name,color,position,created_at,updated_at)
      VALUES(${s.site},${stage.key},${stage.name},${stage.color},${position},${now},${now})`)
  return { status: 'ok' as const }
}
export async function stageExists(tx: Tx, s: Scope, key: string) {
  return (await stages(tx, s)).some((stage) => stage.key === key)
}
