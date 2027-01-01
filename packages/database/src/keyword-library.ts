import { keywordDemand, demandColumns } from './question-demand.ts'
import { questionMarks, questionPatterns } from '@crawlfoundry/contracts/question-text'
import { searchPosition } from './search-position.ts'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  type BulkFilter,
  bulkLimit,
  comparisonLimit,
  ComparisonRow,
  type ComparisonQuery,
  historyLimit,
  KeywordId,
  Keyword,
  type KeywordMatrixQuery,
  Library,
  KeywordRow,
  type KeywordResultsQuery,
  type ListCondition,
  listLimit,
  ListName,
  ListRules,
  Position,
  SerpType,
  Reading,
  Description,
  TagName,
  Intent,
  rangeFields,
  type RangeField,
  rangeSteps,
  staleAfter,
  topClickRate,
  type KeywordScatterQuery,
  type KeywordSpreadQuery,
  scatterColumns,
  scatterRows,
  pageSize,
  normalize,
  type Filter,
} from '@crawlfoundry/contracts/keywords'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import {
  comparedMetrics,
  knownMetrics,
  secondMetrics,
  secondName,
  supplied,
  suppliedSeries,
} from './supplied-metrics.ts'
import * as town from './keyword-local.ts'
import { doubted, doubts } from './keyword-doubt.ts'
import { stages } from './keyword-catalog.ts'

// A manual import and a purchased observation can share a timestamp.
export const newest = sql`observed_at DESC,(source='provider') DESC`
const readingProjection = sql`jsonb_build_object('kind',kind,'observedAt',observed_at,'source',source,
 'costCents',CASE WHEN source='provider' THEN NULL ELSE 0 END,'value',value)`
const metricsProjection = sql`${readingProjection}||${secondName}`
// A paid page can answer other questions without proving absence. The few such readings have an
// index of their own (keyword_reading_unknown), so nobody unpacks every stored page to find them.
const measured = (site: string) => sql`(position IS NOT NULL OR (keyword_id,observed_at,profile) NOT IN (
  SELECT u.keyword_id,u.observed_at,u.profile FROM data.keyword_reading u
  WHERE u.workspace_id=${site} AND u.kind='serp' AND u.value ? 'unknown'))`
const positionExtras = sql`CASE WHEN value ? 'features' THEN jsonb_build_object('features',value->'features') ELSE '{}'::jsonb END`
const positionProjection = sql`jsonb_build_object('observedAt',observed_at,'source',source,'organic',position,'absolute',absolute,'url',landing,'depth',depth)
 || ${positionExtras}`
const compactProjection = sql`jsonb_build_object('observedAt',observed_at,'source',source,'organic',position,'absolute',absolute,'url',nullif(landing,''),'depth',depth,'compact',true)`
const keywordProjection = sql`k.id,k.phrase,k.topic,k.target_page AS "targetPage",k.priority,k.note,k.source,k.adopted_at AS "adoptedAt",k.market,k.language,k.device,nullif(k.location,'') AS location,k.engine,k.lists,
 k.status,k.tags,k.tracked,k.created_at AS "createdAt",k.updated_at AS "updatedAt",k.version`
const projection = sql`${keywordProjection},${demandColumns},qdm.searches::double precision AS volume,m.metrics,p.latest AS position,p.prior AS previous`
// Held rankings still supply the paid page under the same reading rights.
export const resultReadings = (s: Scope) => sql`(
  SELECT keyword_id,observed_at,profile,source,kind,position,absolute,landing,depth,value
  FROM data.keyword_reading WHERE workspace_id=${s.site} AND kind='serp'
  UNION ALL
  SELECT keyword_id,observed_at,profile,'provider','serp',NULL,NULL,NULL,depth,value
  FROM data.rank_doubt WHERE workspace_id=${s.site} AND value ? 'unknown'
)`
function rankReadings(s: Scope, since?: number, depth?: number) {
  const period = since === undefined ? sql`` : sql`AND observed_at >= ${since}`
  const exact = depth === undefined ? sql`` : sql`AND depth = ${depth}`
  return sql`FROM ${resultReadings(s)} r WHERE keyword_id=k.id ${period} ${exact}`
}
export function positionSeries(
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
    WHERE workspace_id=${s.site} AND keyword_id=${keywordId} AND kind='serp' AND ${measured(s.site)} ${period} ${exact}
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
// Whole workspace: metrics and the two newest positions of every keyword are resolved once per
// statement (cf_metrics, cf_positions), so tables, sums, lists and the matrix scale.
function wholeSet(q: { addresses?: string[] | undefined; id?: KeywordId | undefined }) {
  return !q.addresses && !q.id
}
export function rankingSeries(site: string, since?: number, rankDepth?: number, selection?: SQL) {
  const period = since === undefined ? sql`` : sql`AND observed_at >= ${since}`
  const exact = rankDepth === undefined ? sql`` : sql`AND depth = ${rankDepth}`
  const chosen = selection ? sql`WITH chosen AS MATERIALIZED (${selection})` : sql``
  const selected = selection ? sql`AND keyword_id IN (SELECT id FROM chosen)` : sql``
  const ids = selection ? sql`ARRAY(SELECT id FROM chosen)` : sql`NULL::uuid[]`
  return sql`${chosen} SELECT keyword_id,observed_at,source,position,absolute,landing,depth,
       ${positionExtras} AS extras
     FROM data.keyword_reading WHERE workspace_id=${site} AND kind='serp' AND ${measured(site)} ${selected} ${period} ${exact}
     UNION ALL
     SELECT keyword_id,observed_at,source,position,absolute,nullif(landing,''),depth,'{"compact":true}'::jsonb
     FROM data.keyword_positions(${site},${ids},${since === undefined ? sql`NULL::bigint` : sql`${since}::bigint`},${rankDepth === undefined ? sql`NULL::integer` : sql`${rankDepth}::integer`},NULL::integer)`
}

export function recentCtes(
  s: Scope,
  q: Pick<Filter, 'since' | 'daily' | 'rankDepth' | 'supplier'> & {
    addresses?: string[]
    id?: KeywordId
  },
): SQL[] {
  if (!wholeSet(q)) return []
  const { since, rankDepth } = q
  const positions = rankingSeries(s.site, since, rankDepth)
  // Daily comparisons need two different UTC days, even after compaction.
  const observations = q.daily
    ? sql`SELECT DISTINCT ON (keyword_id,observed_at / 86400000) *
    FROM (${positions}) series ORDER BY keyword_id,observed_at / 86400000 DESC,${newest}`
    : positions
  // The dashboard needs scalar positions and comparisons. Keep the two matching
  // rows together and defer JSON until the page is known. Leaving cf_positions
  // inline lets PostgreSQL drop the join when the view doesn't use positions.
  // A keyword whose loss is not decided keeps its place but has no change.
  const order = sql`series.observed_at DESC,(series.source='provider') DESC`
  return [
    sql`cf_metrics AS MATERIALIZED (
 ${knownMetrics(s, sql`NULL::uuid[]`, q.supplier)})`,
    sql`cf_positions AS (
 SELECT DISTINCT ON (keyword_id) keyword_id,point AS latest,extras,lead(point) OVER observations AS prior,
   lead(extras) OVER observations AS prior_extras,lead(position) OVER observations AS previous_position,
   series.source=lead(series.source) OVER observations AND series.depth=lead(series.depth) OVER observations
     AND series.keyword_id NOT IN (SELECT d.keyword_id FROM data.rank_doubt d
       WHERE d.workspace_id=${s.site} AND d.state IN ('checking','open')) AS comparable
 FROM (${observations}) series
 CROSS JOIN LATERAL (SELECT observed_at AS "observedAt",series.source,position AS organic,series.absolute,
   landing AS url,series.depth) point
 WINDOW observations AS (PARTITION BY keyword_id ORDER BY ${order})
 ORDER BY keyword_id,${order})`,
  ]
}
// Prefix for statements that use recent() without CTEs of their own.
export function withRecent(ctes: SQL[]) {
  return ctes.length ? sql`WITH ${sql.join(ctes, sql`,`)} ` : sql``
}
// Whole-set reads hash tens of thousands of rows in memory. While a site grows, the statistics
// promise a handful, and a nested loop would end at the statement timeout.
export async function roomy(tx: Tx) {
  await tx.execute(sql`SET LOCAL work_mem='64MB'`)
  await tx.execute(sql`SET LOCAL enable_nestloop=off`)
}
export function recent(
  s: Scope,
  {
    addresses,
    since,
    id,
    daily,
    rankDepth,
    place,
    supplier,
  }: Pick<Filter, 'since' | 'daily' | 'rankDepth' | 'place' | 'supplier'> & {
    addresses?: string[]
    id?: KeywordId
  },
) {
  if (wholeSet({ addresses, id }))
    return sql`LEFT JOIN cf_metrics m ON m.keyword_id=k.id LEFT JOIN cf_positions p ON p.keyword_id=k.id${town.localJoin(s, { place })}`
  const known = knownMetrics(s, sql`${sql.param(id ? [id] : null)}::uuid[]`, supplier)
  const metrics = sql`LEFT JOIN (
    SELECT keyword_id,${metricsProjection} AS metrics FROM (${known}) available
  ) m ON m.keyword_id=k.id`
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
    WHERE hit->>'organic' IS NOT NULL AND hit->'cut' IS NULL AND hit->>'url'=ANY(${sql.param(addresses)}::text[])
    ORDER BY position LIMIT 1
 ) page ON true WHERE page.position IS NOT NULL OR NOT measurements.value ? 'unknown'`
    : daily
      ? sql`SELECT observed_at,source,obs FROM (${dailyPositions(positionSeries(s, sql`k.id`, since, rankDepth), 2)}) daily`
      : sql`SELECT observed_at,source,obs FROM (${positionSeries(s, sql`k.id`, since, rankDepth, 2)}) combined ORDER BY ${newest} LIMIT 2`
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
  const parsed = KeywordRow.parse({ ...row, ...times })
  return { ...parsed, volume: parsed.metrics?.value.volume ?? parsed.volume ?? null }
}
export const latestOrganic = sql`(p.latest).organic`
export const priorOrganic = sql`p.previous_position`
export const volume = sql`(m.value->>'volume')::bigint`
const anyDifficulty = sql`(m.value->>'difficulty')::int`
// Two suppliers measure it on different scales. Only the leading one counts in sums and filters.
export const difficulty = sql`CASE WHEN NOT m.other_scale THEN ${anyDifficulty} END`
export const intentCol = sql`m.value->>'intent'`
const cpcCurrency = sql`m.value#>>'{cpc,currency}'`
const cpcCol = sql`(m.value#>>'{cpc,minor}')::bigint`
export const volumeAt = sql`m.volume_at`
export const staleBefore = sql`((extract(epoch FROM now())*1000)::bigint-${staleAfter})`
// Newest month against the month before, only for adjacent months with demand.
const lastMonth = sql`(m.value->'trend'->-1->>'volume')::numeric`
const priorMonth = sql`(m.value->'trend'->-2->>'volume')::numeric`
export const momentum = sql`CASE WHEN ${priorMonth}>0
  AND (m.value->'trend'->-2->>'month')::date=((m.value->'trend'->-1->>'month')::date-interval '1 month')::date
  THEN round((${lastMonth}-${priorMonth})*100/${priorMonth}) END`
const competition = sql`(m.value->>'competition')::int`
// The same rounding as the shown potential, so a bound matches the visible number.
const ranges: Record<RangeField, SQL> = {
  volume,
  difficulty,
  position: latestOrganic,
  cpc: cpcCol,
  potential: sql`round(${volume}*${topClickRate}::numeric/100)`,
  momentum,
  competition,
  aiRequests: sql`(SELECT max(d.estimate) FROM data.question_demand d WHERE d.workspace_id=k.workspace_id
    AND d.market=k.market AND d.language=k.language AND d.key=data.rank_fold(k.normalized) AND d.engine='chatgpt')`,
  // Joined only with a place, and no filter names it without one.
  local: town.localOrder.localVolume,
}
const priorityScore = sql`CASE k.priority WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 END`
// Board order: the stage a keyword has reached.
const statusScore = sql`coalesce((SELECT st.position FROM data.keyword_stage st WHERE st.workspace_id=k.workspace_id AND st.key=k.status),array_position(ARRAY['backlog','researched','in_progress','published','archived'],k.status) - 1,99)`
const comparable = sql`p.comparable`
export const focuses = {
  tracked: sql`k.tracked`,
  untracked: sql`NOT k.tracked`,
  missing: sql`${volume} IS NULL`,
  buyable: sql`${volume} IS NULL AND k.location=''`,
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
// One anchored expression for the language of the row. No joins or per-row normalization.
export const questionSql = sql`(CASE WHEN strpos(${questionMarks},right(k.normalized,1))>0 AND k.normalized<>'' THEN true
  ELSE CASE k.language ${sql.join(
    Object.entries(questionPatterns).map(
      ([language, pattern]) => sql`WHEN ${language} THEN k.normalized ~ ${pattern}`,
    ),
    sql` `,
  )} ELSE false END END)`

function conditionSql(c: ListCondition): SQL {
  switch (c.field) {
    case 'question':
      return c.operator === 'yes' ? questionSql : sql`NOT ${questionSql}`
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
      return 'value' in c && c.currency
        ? sql`(${cpcCurrency}=${c.currency} AND ${numericSql(cpcCol, c)})`
        : numericSql(cpcCol, c)
    case 'topic':
      if (c.operator === 'missing') return sql`k.topic IS NULL`
      if (c.operator === 'present') return sql`k.topic IS NOT NULL`
      if (c.operator === 'equals') return sql`lower(k.topic)=lower(${c.value})`
      if (c.operator === 'contains') return sql`${searchPosition(sql`k.topic`, c.value)}>0`
      return sql`FALSE`
    case 'data':
      if (c.operator === 'missing') return sql`${volume} IS NULL`
      if (c.operator === 'stale') return sql`${volumeAt}<${staleBefore}`
      return sql`${volumeAt}>=${staleBefore}`
  }
}
export function rulesClause(rules: ListRules): SQL {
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
// Unknown observations match neither side of the filter.
function serpClause(s: Scope, q: BulkFilter, { type, present }: NonNullable<BulkFilter['serp']>) {
  const bit = SerpType.options.indexOf(type)
  const legacy = { ai_overview: 'ai', featured_snippet: 'snippet', local_pack: 'local' }
  const state = Object.hasOwn(legacy, type)
    ? sql.identifier(legacy[type as keyof typeof legacy])
    : sql`NULL::text`
  return sql`(SELECT CASE WHEN r.serp IS NOT NULL THEN (r.serp & (1::bigint << ${bit}))<>0
      WHEN ${state}='absent' THEN false WHEN ${state} IN ('own','other','present') THEN true END
    FROM data.rank_point r WHERE r.workspace_id=${s.site} AND r.keyword_id=k.id
      ${q.since === undefined ? sql`` : sql`AND r.observed_at>=${q.since}`}
      ${q.rankDepth === undefined ? sql`` : sql`AND r.depth=${q.rankDepth}`}
    ORDER BY r.day DESC,r.observed_at DESC,r.profile DESC LIMIT 1)=${present}`
}
export async function buildFilter(tx: Tx, s: Scope, q: BulkFilter) {
  const clauses = [sql`k.workspace_id=${s.site}`]
  if (q.question !== undefined) clauses.push(q.question ? questionSql : sql`NOT ${questionSql}`)
  if (q.text) clauses.push(sql`strpos(k.normalized,${normalize(q.text)})>0`)
  if (q.url) clauses.push(sql`${searchPosition(sql`(p.latest).url`, q.url)}>0`)
  if (q.focus) clauses.push(focuses[q.focus])
  if (q.origin) clauses.push(sql`k.source=${q.origin}`)
  const listClause = await listFilterClause(tx, s, q)
  if (listClause) clauses.push(listClause)
  if (q.topic) clauses.push(sql`k.topic=${q.topic}`)
  if (q.topicState === 'assigned') clauses.push(sql`k.topic IS NOT NULL`)
  if (q.topicState === 'unassigned') clauses.push(sql`k.topic IS NULL`)
  if (q.topics) {
    const names = q.topics.filter((topic) => topic !== null)
    const named = sql`k.topic=ANY(${sql.param(names)}::text[])`
    clauses.push(names.length < q.topics.length ? sql`(k.topic IS NULL OR ${named})` : named)
  }
  if (q.intents) clauses.push(sql`coalesce(${intentCol},'unknown')=ANY(${sql.param(q.intents)}::text[])`)
  if (q.priorities)
    clauses.push(sql`coalesce(k.priority,'none')=ANY(${sql.param(q.priorities)}::text[])`)
  if (q.intent === 'unknown') clauses.push(sql`${intentCol} IS NULL`)
  else if (q.intent) clauses.push(sql`${intentCol}=${q.intent}`)
  if (q.priority === 'none') clauses.push(sql`k.priority IS NULL`)
  else if (q.priority) clauses.push(sql`k.priority=${q.priority}`)
  if (q.serp) clauses.push(serpClause(s, q, q.serp))
  if (q.positionBand) clauses.push(bandClauses[q.positionBand])
  if (q.market) clauses.push(sql`k.market=${q.market}`)
  if (q.device) clauses.push(sql`k.device=${q.device}`)
  if (q.language) clauses.push(sql`k.language=${q.language}`)
  if (q.tracked !== undefined) clauses.push(sql`k.tracked=${q.tracked}`)
  if (q.status) clauses.push(sql`k.status=${q.status}`)
  if (q.tag) clauses.push(sql`${q.tag}=ANY(k.tags)`)
  for (const field of rangeFields) {
    const min = q[`${field}Min`]
    const max = q[`${field}Max`]
    if (min !== undefined) clauses.push(sql`${ranges[field]}>=${min}`)
    if (max !== undefined) clauses.push(sql`${ranges[field]}<=${max}`)
  }
  if (q.cpcCurrency) clauses.push(sql`${cpcCurrency}=${q.cpcCurrency}`)
  clauses.push(...town.localClauses(q))
  return sql.join(clauses, sql` AND `)
}
export async function library(tx: Tx, s: Scope, q: Filter) {
  await roomy(tx)
  const filter = await buildFilter(tx, s, q)
  const joins = recent(s, q)
  const dates =
    q.since === undefined
      ? sql``
      : sql`
   CASE WHEN count(p.latest)>0 THEN jsonb_build_object(
     'from',min((p.latest)."observedAt"),
     'to',max((p.latest)."observedAt")) END AS "positionPeriod",`
  const order = {
    phrase: sql`k.normalized`,
    volume,
    difficulty: anyDifficulty,
    position: latestOrganic,
    priority: priorityScore,
    changed: sql`k.updated_at`,
    cpc: cpcCol,
    momentum,
    competition,
    intent: intentCol,
    status: statusScore,
    topic: sql`lower(k.topic)`,
    created: sql`k.created_at`,
    ...town.localOrder,
  }[q.order]
  const size = q.size ?? pageSize
  const metaSql = sql`SELECT count(*)::int AS total,count(*) FILTER(WHERE p.tracked)::int AS tracked,
   CASE WHEN count(*)=0 THEN jsonb_array_length(jobs.keyword_history(${s.site},NULL))>0
     OR jobs.has_rank_campaign(${s.site}) ELSE false END AS "hasOrders",
   count(p.cf_volume)::int AS "withMetrics",
   count(p.latest)::int AS "withSerp",count(*) FILTER(WHERE p.cf_other)::int AS "otherScale",
   ${dates}
   count(*) FILTER(WHERE ${focuses.top10})::int AS "topTen",
   count(*) FILTER(WHERE ${latestOrganic} IS NOT NULL AND EXISTS(SELECT FROM data.rank_doubt d
     WHERE d.workspace_id=${s.site} AND d.keyword_id=p.id AND d.state IN ('checking','open')
       AND d.observed_at>(p.latest)."observedAt"))::int AS unconfirmed,
   jsonb_build_object(
     'volume',sum(p.cf_volume),'volumeCount',count(p.cf_volume),
     'difficulty',round(avg(p.cf_difficulty),1),'difficultyCount',count(p.cf_difficulty),
     'topThree',count(*) FILTER(WHERE ${focuses.top3}),
     'up',count(*) FILTER(WHERE ${focuses.up}),
     'down',count(*) FILTER(WHERE ${focuses.down}),
     'new',count(*) FILTER(WHERE ${focuses.new})) ||
      CASE WHEN min(p.cf_currency)=max(p.cf_currency)
        THEN jsonb_build_object('cpcCurrency',min(p.cf_currency)) ELSE '{}'::jsonb END AS summary,
   ARRAY(
     SELECT name FROM (
       SELECT name FROM data.keyword_list WHERE workspace_id=${s.site}
       UNION
       SELECT DISTINCT unnest(lists) AS name FROM data.keyword WHERE workspace_id=${s.site} AND cardinality(lists)>0
     ) all_lists ORDER BY name LIMIT ${listLimit}
   ) AS lists,
   ARRAY(SELECT DISTINCT topic FROM data.keyword WHERE workspace_id=${s.site} AND topic IS NOT NULL ORDER BY topic LIMIT 500) AS topics,
   ARRAY(SELECT DISTINCT unnest(tags) AS tag FROM data.keyword WHERE workspace_id=${s.site} AND cardinality(tags)>0 ORDER BY tag LIMIT 500) AS tags,
   (SELECT coalesce(jsonb_object_agg(st,n),'{}'::jsonb) FROM (
     SELECT p.status AS st,count(*)::int AS n FROM sel p GROUP BY p.status
   ) g) AS stages,
   jsonb_build_object(${sql.join(
     Intent.options.map((v) => sql`${v}::text,count(*) FILTER(WHERE p.cf_intent=${v})`),
     sql`,`,
   )},'unknown',count(*) FILTER(WHERE p.cf_intent IS NULL)) AS intents,
   ${town.localSummary(q)} AS local
 FROM sel p`
  const readings = rankReadings(s, q.since, q.rankDepth)
  // Resolve the archive and volume history for just the visible IDs. Depth
  // choices span the full history, daily points use the requested period.
  const ids = sql`ARRAY(SELECT id FROM visible)`
  const histories = q.daily
    ? sql`, page_points AS MATERIALIZED (
      SELECT keyword_id,observed_at,source,depth,${positionProjection} AS obs
      FROM data.keyword_reading WHERE workspace_id=${s.site} AND kind='serp' AND ${measured(s.site)} AND keyword_id=ANY(${ids})
      UNION ALL
      SELECT keyword_id,observed_at,source,depth,${compactProjection} AS obs
      FROM data.keyword_positions(${s.site},${ids})
    ), page_metrics AS MATERIALIZED (
      SELECT keyword_id,observed_at,source,value->'volume' AS volume,NULL::text AS supplier
      FROM data.keyword_metrics(${s.site},${ids},true)
      UNION ALL SELECT keyword_id,observed_at,'provider',value->'volume',supplier FROM (${secondMetrics(s, ids, { history: true })}) second
    )`
    : sql``
  const positions = q.daily
    ? sql`SELECT * FROM page_points WHERE keyword_id=k.id
      ${q.since === undefined ? sql`` : sql`AND observed_at>=${q.since}`}
      ${q.rankDepth === undefined ? sql`` : sql`AND depth=${q.rankDepth}`}`
    : positionSeries(s, sql`k.id`, q.since, q.rankDepth)
  // Group before limiting so repeated measurements never displace a previous UTC day.
  // Full SERPs are kept for 365 readings / 400 days; older positions come from keyword_position.
  const tracking = q.tracked
    ? sql`,coalesce((SELECT jsonb_agg(obs ORDER BY observed_at DESC)
      FROM (${dailyPositions(positions, 12)}) daily),'[]') AS "dailyHistory",
      ARRAY(SELECT jsonb_build_object('url',hit->'url','organic',hit->'organic')
        FROM jsonb_array_elements((SELECT value->'results' ${readings}
          AND observed_at=(p.latest)."observedAt" AND source=(p.latest).source)) hit
        WHERE hit->>'organic' IS NOT NULL AND hit->'cut' IS NULL ORDER BY (hit->>'organic')::int) AS "organicResults"`
    : sql``
  // With zero or one position, the joined row is already the complete history.
  const latest = sql`to_jsonb(p.latest)||p.extras`
  const history = q.daily
    ? sql`,ARRAY(SELECT DISTINCT depth FROM page_points WHERE keyword_id=k.id ORDER BY depth) AS "rankDepths",
      ARRAY(SELECT jsonb_build_object('observedAt',observed_at,'volume',volume)
        FROM page_metrics WHERE keyword_id=k.id AND supplier IS NOT DISTINCT FROM m.supplier ORDER BY ${newest} LIMIT 24) AS "rankVolumes"`
    : sql`,CASE WHEN p.latest IS NULL THEN '[]'::jsonb
      WHEN p.prior IS NULL THEN jsonb_build_array(${latest})
      ELSE (SELECT jsonb_agg(obs ORDER BY ${newest})
      FROM (SELECT observed_at,source,obs FROM (${positionSeries(s, sql`k.id`, q.since, q.rankDepth, 12)}) combined ORDER BY ${newest} LIMIT 12) latest) END AS history`
  // Keep the shared selection narrow. Only the visible IDs need full keywords,
  // metric documents and serialized positions, all in this same snapshot.
  // Values of the other scale follow those of the leading one in both directions.
  const scale =
    q.order === 'difficulty'
      ? sql`CASE WHEN sort_key IS NULL THEN 2 WHEN cf_other THEN 1 ELSE 0 END,`
      : sql``
  const currency = q.order === 'cpc' ? sql`cf_currency ASC NULLS LAST,` : sql``
  const ordering = sql`${currency}${scale}sort_key ${q.desc ? sql`DESC` : sql`ASC`} NULLS LAST,id`
  const statement =
    await tx.execute(sql`WITH ${sql.join([...recentCtes(s, q), sql`sel AS MATERIALIZED (`], sql`,`)}
    SELECT k.id,k.tracked,k.status,${order} AS sort_key,${cpcCurrency} AS cf_currency,
      ${volume} AS cf_volume,${difficulty} AS cf_difficulty,${intentCol} AS cf_intent,m.value->'trend' AS trend,
      coalesce(m.other_scale,false) AS cf_other,
      p.latest,p.prior,p.previous_position,p.comparable,p.extras,p.prior_extras${town.localColumns(q)}
    FROM data.keyword k ${joins} WHERE ${filter}), visible AS (
      SELECT page.*,row_number() OVER (ORDER BY ${ordering}) AS cf_rank FROM (
        SELECT * FROM sel ORDER BY ${ordering} LIMIT ${size} OFFSET ${(q.page - 1) * size}) page
    )${histories}
  SELECT (SELECT to_jsonb(x) FROM (${metaSql}) x) AS meta,
    ${town.monthlyDemand(sql`SELECT trend,1 AS keywords FROM sel`)} AS demand,
    (SELECT coalesce(jsonb_agg(r ORDER BY r.cf_rank),'[]') FROM (
      SELECT ${keywordProjection},${demandColumns},qdm.searches::double precision AS volume,
      CASE WHEN m.value IS NOT NULL THEN (SELECT ${metricsProjection} FROM (SELECT m.*) reading) END AS metrics,
      ${latest} AS position,to_jsonb(p.prior)||p.prior_extras AS previous${history}${tracking}${town.localRow(q)},p.cf_rank
      FROM visible p JOIN data.keyword k ON k.workspace_id=${s.site} AND k.id=p.id
      LEFT JOIN cf_metrics m ON m.keyword_id=p.id${town.localJoin(s, q)}${keywordDemand}) r) AS items`)
  const result = z
    .object({
      meta: z.unknown(),
      demand: z.array(z.unknown()),
      items: z.array(z.record(z.string(), z.unknown())),
    })
    .parse(statement.rows[0])
  const { hasOrders, positionPeriod, local, otherScale, ...data } = z
    .strictObject({
      hasOrders: z.boolean(),
      total: z.int(),
      tracked: z.int(),
      withMetrics: z.int(),
      withSerp: z.int(),
      otherScale: z.int(),
      positionPeriod: Library.shape.positionPeriod.nullable(),
      topTen: z.int(),
      unconfirmed: z.int(),
      summary: Library.shape.summary.unwrap(),
      lists: z.array(ListName),
      topics: z.array(Description),
      tags: z.array(TagName),
      stages: Library.shape.stages.unwrap(),
      intents: Library.shape.intents.unwrap(),
      local: town.LocalSummary.nullable(),
    })
    .parse(result.meta)
  const items = result.items.map((row) => {
    const rest: Record<string, unknown> = { ...row }
    delete rest.cf_rank
    return parseRow(rest)
  })
  const held = await doubts(
    tx,
    s,
    items.map(({ id }) => id),
  )
  const both = await supplied(tx, s, items)
  const demand = z
    .array(z.strictObject({ month: z.string(), volume: z.coerce.number(), counted: z.int() }))
    .parse(result.demand)
  return {
    workspaceId: s.site,
    revision: s.revision,
    ...data,
    ...(positionPeriod ? { positionPeriod } : {}),
    ...(hasOrders ? { hasOrders: true } : {}),
    ...(local ? { local } : {}),
    ...(both ? { suppliers: { leading: both.leading, otherScale } } : {}),
    demand,
    page: q.page,
    items: items.map((row) => {
      const suppliers = both?.rows.get(row.id)
      return doubted(suppliers ? { ...row, suppliers } : row, held)
    }),
    costCents: 0 as const,
  }
}

// The spellings a result list may use for one address.
export const spellings = (url: string) =>
  url.endsWith('/') && new URL(url).pathname === '/' ? [url, url.slice(0, -1)] : [url]
export async function rankingsForPage(tx: Tx, s: Scope, url: string, since?: number) {
  const addresses = spellings(url)
  const position = sql`(p.latest->>'organic')::int`
  const rows = await tx.execute(sql`SELECT ${projection},count(*) OVER()::int AS total
   FROM data.keyword k ${keywordDemand} ${recent(s, { addresses, since })} WHERE k.workspace_id=${s.site}
   AND ${position} IS NOT NULL
   ORDER BY ${position},k.id LIMIT 100`)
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
    sql`SELECT ${projection} FROM data.keyword k ${keywordDemand} ${recent(s, { id })} WHERE k.workspace_id=${s.site} AND k.id=${id}`,
  )
  if (!result.rows.length) return undefined
  const entry = doubted(parseRow(result.rows[0]), await doubts(tx, s, [id]))
  const positions = await tx.execute(
    sql`SELECT obs FROM (${positionSeries(s, id, undefined, undefined, historyLimit + 1)}) combined ORDER BY ${newest} LIMIT ${historyLimit + 1}`,
  )
  const historyMore = positions.rows.length > historyLimit
  const ids = sql`ARRAY[${id}]::uuid[]`
  const own = await tx.execute(
    sql`SELECT ${readingProjection} AS obs FROM data.keyword_metrics(${s.site},${ids},true) ORDER BY ${newest} LIMIT 24`,
  )
  const { history, suppliers } = await suppliedSeries(
    tx,
    s,
    id,
    entry.metrics,
    own.rows.map((v) => Reading.options[0].parse(v.obs)),
  )
  const last = await tx.execute(
    sql`SELECT ${readingProjection} AS obs FROM ${resultReadings(s)} r WHERE keyword_id=${id} ORDER BY ${newest} LIMIT 1`,
  )
  return {
    workspaceId: s.site,
    revision: s.revision,
    entry,
    history: positions.rows.slice(0, historyLimit).map((v) => Position.parse(v.obs)),
    ...(historyMore ? { historyMore: true as const } : {}),
    metricsHistory: history,
    ...(suppliers ? { suppliers } : {}),
    results: last.rows.length ? Reading.options[1].parse(last.rows[0]?.obs) : null,
    costCents: 0 as const,
  }
}

export async function results(tx: Tx, s: Scope, q: KeywordResultsQuery) {
  const { rows } = await tx.execute(sql`
    SELECT ${positionProjection} AS position, ${readingProjection} AS results
    FROM ${resultReadings(s)} r WHERE keyword_id=${q.id}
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
   FROM (${comparedMetrics(s, sql`ARRAY(SELECT id FROM sample)`)}) figures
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
  await roomy(tx)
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
    WITH ${sql.join([...recentCtes(s, query.filter), sql`base AS (`], sql`,`)}
      SELECT k.topic,(${bucket}) AS bucket,${volume} AS vol
      FROM data.keyword k ${joins} WHERE ${filter}
    ),
    agg AS (
      SELECT topic,bucket,count(*)::int AS cnt,sum(vol)::bigint AS vol
      FROM base GROUP BY topic,bucket
    )
    SELECT topic,
      sum(cnt)::int AS total,
      sum(vol)::bigint AS volume,
      jsonb_agg(jsonb_build_object('column',bucket,'count',cnt,'volume',vol)) AS cells,
      (sum(sum(cnt)) OVER ())::int AS all_total,(sum(sum(vol)) OVER ())::bigint AS all_volume
    FROM agg
    GROUP BY topic
    ORDER BY topic IS NULL ASC,lower(topic) ASC
    LIMIT 200
  `)
  const sum = z.coerce.number().int().nonnegative().nullable()
  const rawRow = z.strictObject({
    all_total: z.int(),
    all_volume: sum,
    topic: Description.nullable(),
    total: z.int().nonnegative(),
    volume: sum,
    cells: z.array(
      z.strictObject({
        column: z.string(),
        count: z.int().nonnegative(),
        volume: sum,
      }),
    ),
  })
  const groups = rawRow.array().parse(grouped.rows)
  const rows = groups.map((parsed) => {
    const byCol = new Map(parsed.cells.map((cell) => [cell.column, cell]))
    return {
      topic: parsed.topic,
      total: parsed.total,
      volume: parsed.volume,
      cells: columns.map((column) => byCol.get(column) ?? { column, count: 0, volume: null }),
    }
  })
  return {
    workspaceId: s.site,
    axis: query.axis,
    columns,
    total: groups[0]?.all_total ?? 0,
    volume: groups[0]?.all_volume ?? null,
    rows,
  }
}

// Keywords with volume and difficulty folded into a grid. Difficulty columns
// cover the used range, volume rows a log scale between smallest and largest.
export async function spread(tx: Tx, s: Scope, q: KeywordSpreadQuery) {
  await roomy(tx)
  const filter = await buildFilter(tx, s, q.filter)
  const steps = rangeSteps[q.field]
  const { rows } = await tx.execute(sql`WITH ${sql.join(
    [
      ...recentCtes(s, q.filter),
      sql`b AS (SELECT (${ranges[q.field]})::numeric AS v,coalesce(m.other_scale,false) AS other
        FROM data.keyword k ${recent(s, q.filter)} WHERE ${filter})`,
    ],
    sql`,`,
  )}
    SELECT CASE WHEN v IS NOT NULL THEN greatest(1,width_bucket(v,${sql.param([...steps])}::numeric[])) END AS step,
      count(*)::int AS count,count(*) FILTER(WHERE other)::int AS other FROM b GROUP BY 1`)
  const groups = z
    .array(z.object({ step: z.int().nullable(), count: z.int(), other: z.int() }))
    .parse(rows)
  const found = new Map(groups.map((row) => [row.step, row.count]))
  const otherScale = q.field === 'difficulty' ? groups.reduce((sum, { other }) => sum + other, 0) : 0
  return {
    workspaceId: s.site,
    field: q.field,
    counts: steps.map((_, i) => found.get(i + 1) ?? 0),
    missing: found.get(null) ?? 0,
    ...(otherScale ? { otherScale } : {}),
  }
}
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
      CASE WHEN d IS NULL THEN NULL ELSE least(${scatterColumns - 1},greatest(0,d*${scatterColumns}/100))::int END AS x,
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
      Math.ceil(Number(Math.exp(Math.log(low) + (span * i) / scatterRows).toPrecision(14))),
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
