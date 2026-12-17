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
  TagName,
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
  return sql`LEFT JOIN (
 SELECT keyword_id,${readingProjection} AS metrics FROM data.keyword_metrics(${s.site},${sql.param(id ? [id] : null)}::uuid[])
 ) m ON m.keyword_id=k.id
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
const volume = sql`(m.metrics#>>'{value,volume}')::bigint`
const difficulty = sql`(m.metrics#>>'{value,difficulty}')::int`
const intentCol = sql`m.metrics#>>'{value,intent}'`
const priorityScore = sql`CASE k.priority WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 END`
// Board order: the stage a keyword has reached.
const statusScore = sql`array_position(ARRAY['backlog','researched','in_progress','published','archived'],k.status)`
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
  const filter = await buildFilter(tx, s, q)
  const joins = recent(s, q)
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
    cpc: sql`(m.metrics#>>'{value,cpc,minor}')::bigint`,
    competition: sql`(m.metrics#>>'{value,competition}')::int`,
    intent: intentCol,
    status: statusScore,
    topic: sql`lower(k.topic)`,
    created: sql`k.created_at`,
  }[q.order]
  const size = q.size ?? pageSize
  const meta =
    await tx.execute(sql`SELECT count(*)::int AS total,count(*) FILTER(WHERE k.tracked)::int AS tracked,
   CASE WHEN count(*)=0 THEN jsonb_array_length(jobs.keyword_history(${s.site},NULL))>0
     OR jobs.has_rank_campaign(${s.site}) ELSE false END AS "hasOrders",
   count(*) FILTER(WHERE m.metrics#>>'{value,volume}' IS NOT NULL)::int AS "withMetrics",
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
   ARRAY(SELECT DISTINCT unnest(tags) AS tag FROM data.keyword WHERE workspace_id=${s.site} ORDER BY tag LIMIT 500) AS tags
 FROM data.keyword k ${joins} WHERE ${filter}`)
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
    })
    .parse(meta.rows[0])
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
  const rows = await tx.execute(sql`SELECT ${projection}${history}${tracking}
    FROM data.keyword k ${joins} WHERE ${filter}
 ORDER BY ${order} ${q.desc ? sql`DESC` : sql`ASC`} NULLS LAST,k.id LIMIT ${size} OFFSET ${(q.page - 1) * size}`)
  return {
    workspaceId: s.site,
    revision: s.revision,
    ...data,
    ...(positionPeriod ? { positionPeriod } : {}),
    ...(hasOrders ? { hasOrders: true } : {}),
    page: q.page,
    items: rows.rows.map(parseRow),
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
  createdAt: z.coerce.number(),
  updatedAt: z.coerce.number(),
})
async function countSmartLists(tx: Tx, s: Scope, smarts: z.infer<typeof listRow>[]) {
  const counts = new Map<ListId, number>()
  for (let i = 0; i < smarts.length; i += 50) {
    const batch = smarts.slice(i, i + 50)
    const selects = batch.map((item, idx) =>
      item.rules
        ? sql`count(*) FILTER (WHERE ${rulesClause(item.rules)})::int AS ${sql.raw(`c${idx}`)}`
        : sql`0::int AS ${sql.raw(`c${idx}`)}`,
    )
    const result = await tx.execute(
      sql`SELECT ${sql.join(selects, sql`, `)} FROM data.keyword k ${recent(s, {})} WHERE k.workspace_id=${s.site}`,
    )
    const row = z.record(z.string(), z.coerce.number().int().nonnegative()).parse(result.rows[0] ?? {})
    batch.forEach((item, idx) => {
      counts.set(item.id, row[`c${idx}`] ?? 0)
    })
  }
  return counts
}
async function manualCounts(tx: Tx, s: Scope) {
  const result = await tx.execute(
    sql`SELECT l.name, count(*)::int AS cnt FROM data.keyword k CROSS JOIN LATERAL unnest(k.lists) AS l(name) WHERE k.workspace_id=${s.site} GROUP BY l.name`,
  )
  const counts = new Map<string, number>()
  for (const row of result.rows) {
    const parsed = z.strictObject({ name: ListName, cnt: z.int().nonnegative() }).parse(row)
    counts.set(parsed.name, parsed.cnt)
  }
  return counts
}
async function projectLists(tx: Tx, s: Scope, items: z.infer<typeof listRow>[]) {
  const smarts = items.filter((item) => item.mode === 'smart')
  const [manual, smart] = await Promise.all([
    items.some((item) => item.mode === 'manual')
      ? manualCounts(tx, s)
      : Promise.resolve(new Map<string, number>()),
    countSmartLists(tx, s, smarts),
  ])
  return items.map((item) =>
    KeywordList.parse({
      ...item,
      count: item.mode === 'smart' ? (smart.get(item.id) ?? 0) : (manual.get(item.name) ?? 0),
    }),
  )
}
export async function lists(tx: Tx, s: Scope) {
  const res = await tx.execute(
    sql`SELECT id,name,mode,rules,created_at AS "createdAt",updated_at AS "updatedAt" FROM data.keyword_list WHERE workspace_id=${s.site} ORDER BY lower(name),name LIMIT ${listLimit}`,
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
    sql`INSERT INTO data.keyword_list(workspace_id,name,mode,rules,created_at,updated_at)
      VALUES(${s.site},${input.name},${input.mode},${rulesJson}::jsonb,${now},${now})
      ON CONFLICT (workspace_id,name) DO NOTHING
      RETURNING id,name,mode,rules,created_at AS "createdAt",updated_at AS "updatedAt"`,
  )
  if (inserted.rows.length === 0) return { status: 'conflict' as const }
  const [list] = await projectLists(tx, s, [listRow.parse(inserted.rows[0])])
  return { status: 'ok' as const, list: list! }
}
export async function updateList(tx: Tx, s: Scope, id: ListId, input: UpdateListInput, now: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'kw-org:' + s.site}, 0))`)
  const found = await tx.execute(
    sql`SELECT id,name,mode,rules,created_at AS "createdAt",updated_at AS "updatedAt"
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
          updated_at=greatest(created_at,${now})
      WHERE workspace_id=${s.site} AND id=${id}
      RETURNING id,name,mode,rules,created_at AS "createdAt",updated_at AS "updatedAt"`,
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
  selection: { kind: 'ids'; ids: KeywordId[] } | { kind: 'filter'; filter: BulkFilter },
) {
  if (selection.kind === 'ids') {
    const res = await tx.execute(
      sql`SELECT ${keywordProjection} FROM data.keyword k WHERE k.workspace_id=${s.site} AND k.id=ANY(${sql.param(selection.ids)}::uuid[])`,
    )
    return { status: 'ok' as const, rows: res.rows.map(parseKeyword) }
  }
  const filter = await buildFilter(tx, s, selection.filter)
  const joins = recent(s, selection.filter)
  const res = await tx.execute(
    sql`SELECT ${keywordProjection} FROM data.keyword k ${joins} WHERE ${filter} ORDER BY k.id LIMIT ${bulkLimit + 1}`,
  )
  if (res.rows.length > bulkLimit) return { status: 'limit_reached' as const }
  return { status: 'ok' as const, rows: res.rows.map(parseKeyword) }
}
export async function matrix(tx: Tx, s: Scope, query: KeywordMatrixQuery) {
  const columns =
    query.axis === 'intent'
      ? ['informational', 'navigational', 'commercial', 'transactional', 'unknown']
      : query.axis === 'status'
        ? [...KeywordStatus.options]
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
  const totalRes = await tx.execute(
    sql`SELECT count(*)::int AS total,coalesce(sum(${volume}),0)::bigint AS volume FROM data.keyword k ${joins} WHERE ${filter}`,
  )
  const totals = z
    .strictObject({ total: z.int().nonnegative(), volume: z.coerce.number().int().nonnegative() })
    .parse(totalRes.rows[0])
  const grouped = await tx.execute(sql`
    WITH base AS (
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
      jsonb_agg(jsonb_build_object('column',bucket,'count',cnt,'volume',vol)) AS cells
    FROM agg
    GROUP BY topic
    ORDER BY topic IS NULL ASC,lower(topic) ASC
    LIMIT 200
  `)
  const rawRow = z.strictObject({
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
    total: totals.total,
    volume: totals.volume,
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
