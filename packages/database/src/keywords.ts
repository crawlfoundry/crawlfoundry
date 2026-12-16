import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { OrderId } from '@crawlfoundry/contracts/keyword-orders'
import { type CampaignWindow, historyKeywords } from '@crawlfoundry/contracts/rank-campaigns'
import {
  comparisonLimit,
  ComparisonRow,
  type ComparisonQuery,
  historyLimit,
  KeywordId,
  Keyword,
  Library,
  KeywordRow,
  type KeywordResultsQuery,
  Position,
  Reading,
  type ReadingInput,
  Description,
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
  lists: k.lists,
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
  const { market, language, engine, device, location, source, tracked, list } = request
  // Keep id and version server-generated. Drizzle's multi-column insert
  // would explicitly name these protected columns even for DEFAULT.
  const result =
    await tx.execute(sql`INSERT INTO data.keyword(workspace_id,phrase,normalized,topic,market,language,device,engine,location,source,tracked,lists,created_at,updated_at,adopted_at)
  VALUES(${s.site},${entry.phrase},${normalize(entry.phrase)},${entry.topic},${market},${language},${device},${engine},${location ?? ''},${source},${tracked},
  ${list ? sql`ARRAY[${list}]::text[]` : sql`'{}'::text[]`},${now},${now},${now}) RETURNING id`)
  return KeywordId.parse(result.rows[0]?.id)
}

export async function replace(tx: Tx, s: Scope, entry: Keyword, now: number) {
  const rows = await tx
    .update(k)
    .set({
      lists: entry.lists,
      tracked: entry.tracked,
      topic: entry.topic,
      updatedAt: now,
      version: entry.version + 1,
    })
    .where(and(eq(k.workspaceId, s.site), eq(k.id, entry.id), eq(k.version, entry.version)))
    .returning({ id: k.id })
  return rows.length === 1
}
export async function remove(tx: Tx, s: Scope, ids: KeywordId[]) {
  const result = await tx.execute(
    sql`SELECT data.erase_keywords(${s.site},${sql.param(ids)}::uuid[]) AS erased`,
  )
  return result.rows[0]?.erased === true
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
const keywordProjection = sql`k.id,k.phrase,k.topic,k.source,k.adopted_at AS "adoptedAt",k.market,k.language,k.device,nullif(k.location,'') AS location,k.engine,k.lists,
 k.tracked,k.created_at AS "createdAt",k.updated_at AS "updatedAt",k.version`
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
export async function library(tx: Tx, s: Scope, q: Filter) {
  const clauses = [sql`k.workspace_id=${s.site}`]
  if (q.text) clauses.push(sql`strpos(k.normalized,${normalize(q.text)})>0`)
  if (q.url) clauses.push(sql`strpos(lower(p.latest->>'url'),lower(${q.url}))>0`)
  if (q.focus) clauses.push(focuses[q.focus])
  if (q.origin) clauses.push(sql`k.source=${q.origin}`)
  if (q.list) clauses.push(sql`${q.list}=ANY(k.lists)`)
  if (q.topic) clauses.push(sql`k.topic=${q.topic}`)
  if (q.market) clauses.push(sql`k.market=${q.market}`)
  if (q.device) clauses.push(sql`k.device=${q.device}`)
  if (q.language) clauses.push(sql`k.language=${q.language}`)
  if (q.tracked !== undefined) clauses.push(sql`k.tracked=${q.tracked}`)
  const filter = sql.join(clauses, sql` AND `)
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
    changed: sql`k.updated_at`,
  }[q.order]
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
   ARRAY(SELECT DISTINCT unnest(lists) AS name FROM data.keyword WHERE workspace_id=${s.site} ORDER BY name LIMIT 100) AS lists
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
      lists: z.array(Description),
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
 ORDER BY ${order} ${q.desc ? sql`DESC` : sql`ASC`} NULLS LAST,k.id LIMIT ${pageSize} OFFSET ${(q.page - 1) * pageSize}`)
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

// A cell belongs to the order which delivered it. Keep failed or inaccessible
// readings empty, even if a different check for that keyword exists on the day.
export async function campaignRows(tx: Tx, s: Scope, id: OrderId, orders: CampaignWindow) {
  const request = await tx.execute(sql`
    SELECT jobs.campaign_selection(${s.site},${id},${sql.param(orders)}::uuid[]) AS ids`)
  const ids = z.array(KeywordId).min(1).max(historyKeywords).nullable().parse(request.rows[0]?.ids)
  if (!ids) return undefined
  const result = await tx.execute(sql`
    SELECT ${keywordProjection},m.metrics,NULL::jsonb AS position,NULL::jsonb AS previous,
      coalesce(c.cells,'{}') AS cells FROM data.keyword k
    LEFT JOIN (SELECT keyword_id,${readingProjection} AS metrics
      FROM data.keyword_metrics(${s.site},${sql.param(ids)}::uuid[])) m ON m.keyword_id=k.id
    LEFT JOIN LATERAL (
      SELECT jsonb_object_agg(order_id,${positionProjection}) AS cells
      FROM data.keyword_reading r WHERE r.workspace_id=${s.site} AND r.keyword_id=k.id
        AND r.kind='serp' AND r.source='provider' AND r.order_id=ANY(${sql.param(orders)}::uuid[])
    ) c ON true WHERE k.workspace_id=${s.site} AND k.id=ANY(${sql.param(ids)}::uuid[])`)
  return {
    id,
    workspaceId: s.site,
    orders,
    items: result.rows.map(({ cells, ...item }) => {
      const values = z.record(OrderId, Position).parse(cells)
      return { row: parseRow(item), points: orders.map((order) => values[order] ?? null) }
    }),
  }
}
