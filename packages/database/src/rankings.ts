import { fixedHosts, hostMap } from './ranking-hosts.ts'
import { searchPosition } from './search-position.ts'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { normalize, RankDoubt } from '@crawlfoundry/contracts/keywords'
import { RankDepth } from '@crawlfoundry/contracts/keyword-orders'
import {
  FigureSource,
  type KeywordTableQuery,
  type Period,
  type RankBand,
  type RankInterval,
  type RankingFilter,
  type RankingSort,
} from '@crawlfoundry/contracts/rankings'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import {
  span,
  keywordCte,
  stateCtes,
  baselineCtes,
  doubtCte,
  joinDoubt,
  undecided,
  lossSql,
  lostCte,
  statusSql,
  stateSql,
  n,
  RawState,
  Counts,
  segmentOnly,
  segmentWhere,
  keywordWhere,
  isoDay,
  baselineName,
  ownSql,
} from './ranking-selection.ts'
import { withSecondVolume } from './supplied-metrics.ts'

export {
  isoDay,
  span,
  segmentOnly,
  stateCtes,
  keywordCte,
  RawState,
  ownHost,
  ownSql,
} from './ranking-selection.ts'
export * from './ranking-competitors.ts'

// Current and previous state of the filtered keywords and the change of each
// current point against the measurement before it.
export async function summary(tx: Tx, s: Scope, period: Period, filter: RankingFilter) {
  const w = span(period)
  const result = await tx.execute(sql`WITH ${keywordCte(s, filter)},
      ${stateCtes('cur', s, w.to)},
      ${stateCtes('prv', s, w.previousTo)},
      ${baselineCtes(s, 'previous', w.from)},${lostCte(s)},${doubtCte(s, w.to)},
      decided AS MATERIALIZED (SELECT c.* FROM cur c ${joinDoubt} WHERE NOT ${undecided})
    SELECT (SELECT count(*) FROM kw WHERE kw.tracked OR kw.id IN (SELECT keyword_id FROM cur)) AS keywords,
      (SELECT ${stateSql} FROM cur x) AS current,
      (SELECT ${stateSql} FROM prv x) AS previous,
      (SELECT count(*) FROM cur JOIN prv USING (keyword_id)) AS comparable,
      (SELECT ${stateSql} FROM cur x WHERE x.keyword_id IN (SELECT keyword_id FROM prv)) AS compared,
      (SELECT jsonb_object_agg(st,cnt) FROM (
        SELECT ${statusSql} AS st,count(*) AS cnt
        FROM decided c LEFT JOIN baseline b ON b.keyword_id=c.keyword_id ${lossSql} GROUP BY 1) y) AS since_last,
      (SELECT jsonb_object_agg(st,cnt) FROM (
        SELECT ${statusSql} AS st,count(*) AS cnt
        FROM decided c LEFT JOIN (SELECT keyword_id,day AS bday,observed_at AS bat,pos AS bpos,depth AS bdepth FROM prv) b
          ON b.keyword_id=c.keyword_id ${lossSql} GROUP BY 1) y) AS since_start,
      (SELECT count(*) FROM decided c WHERE c.pos IS NOT NULL
        AND NOT EXISTS (SELECT FROM prv p WHERE p.keyword_id=c.keyword_id)) AS first_ranked,
      (SELECT max(bat) FROM baseline JOIN decided USING (keyword_id)) AS compared_at,
      (SELECT max(observed_at) FROM cur) AS last_at`)
  return z
    .object({
      keywords: n,
      current: RawState,
      previous: RawState,
      comparable: n,
      compared: RawState,
      since_last: Counts,
      since_start: Counts,
      first_ranked: n,
      compared_at: z.coerce.number().int().nullable(),
      last_at: z.coerce.number().int().nullable(),
    })
    .parse(result.rows[0])
}

// The keywords of the first measured day of a period and what became of them. Null without a
// later day to compare.
export async function sinceFirst(tx: Tx, s: Scope, period: Period, filter: RankingFilter) {
  const w = span(period)
  const first = await tx.execute(sql`WITH ${keywordCte(s, filter)}
    SELECT min(first_day) AS day FROM lat_all WHERE first_day>=${w.from}`)
  const day = z.coerce.number().int().nullable().parse(first.rows[0]?.day)
  if (day === null || day >= w.to) return null
  const result = await tx.execute(sql`WITH ${keywordCte(s, filter)},
      ${stateCtes('cur', s, w.to)},${stateCtes('prv', s, day)}
    SELECT (SELECT ${stateSql} FROM prv x) AS before,
      (SELECT ${stateSql} FROM cur x WHERE x.keyword_id IN (SELECT keyword_id FROM prv)) AS now`)
  return { day: isoDay(day), ...z.object({ before: RawState, now: RawState }).parse(result.rows[0]) }
}

const DayRow = z.object({
  day: n,
  since: n,
  measured: n,
  ranked: n,
  not_found: n,
  beyond: n,
  ctr: n,
  position_sum: n,
  g1: n,
  g2_3: n,
  g4_10: n,
  g11_20: n,
  g21_30: n,
  g31_40: n,
  g41_50: n,
  g51_100: n,
  volume_known: n,
  volume_sum: n,
  volume_ctr: n,
})
export async function timeline(tx: Tx, s: Scope, period: Period, filter: RankingFilter) {
  const w = span(period)
  const columns = [
    'measured',
    'ranked',
    'not_found',
    'beyond',
    'ctr',
    'position_sum',
    'g1',
    'g2_3',
    'g4_10',
    'g11_20',
    'g21_30',
    'g31_40',
    'g41_50',
    'g51_100',
    'volume_known',
    'volume_sum',
    'volume_ctr',
  ] as const
  const total = sql.raw(columns.map((c) => `sum(${c}) OVER (ORDER BY day) AS ${c}`).join(','))
  const listed = sql.raw(columns.join(','))
  // Each step adds the measurement that becomes current and removes the one
  // it replaces. Running sums give the state of each day with a change, and
  // every day of the period shows the state of its last change.
  const change = (alias: string, sign: string) => {
    const a = alias
    return `${sign} AS measured,CASE WHEN ${a}pos IS NOT NULL THEN ${sign} ELSE 0 END AS ranked,
      CASE WHEN ${a}pos IS NULL AND ${a}depth>=100 THEN ${sign} ELSE 0 END AS not_found,
      CASE WHEN ${a}pos IS NULL AND ${a}depth<100 THEN ${sign} ELSE 0 END AS beyond,
      ${sign}*data.rank_ctr(${a}pos) AS ctr,${sign}*coalesce(${a}pos,0) AS position_sum,
      CASE WHEN ${a}pos=1 THEN ${sign} ELSE 0 END AS g1,CASE WHEN ${a}pos BETWEEN 2 AND 3 THEN ${sign} ELSE 0 END AS g2_3,
      CASE WHEN ${a}pos BETWEEN 4 AND 10 THEN ${sign} ELSE 0 END AS g4_10,
      CASE WHEN ${a}pos BETWEEN 11 AND 20 THEN ${sign} ELSE 0 END AS g11_20,
      CASE WHEN ${a}pos BETWEEN 21 AND 30 THEN ${sign} ELSE 0 END AS g21_30,
      CASE WHEN ${a}pos BETWEEN 31 AND 40 THEN ${sign} ELSE 0 END AS g31_40,
      CASE WHEN ${a}pos BETWEEN 41 AND 50 THEN ${sign} ELSE 0 END AS g41_50,
      CASE WHEN ${a}pos BETWEEN 51 AND 100 THEN ${sign} ELSE 0 END AS g51_100,
      CASE WHEN ${a}volume IS NOT NULL THEN ${sign} ELSE 0 END AS volume_known,
      ${sign}*coalesce(${a}volume,0)::bigint AS volume_sum,
      ${sign}*coalesce(${a}volume,0)::bigint*data.rank_ctr(${a}pos) AS volume_ctr`
  }
  const fromSums = segmentOnly(filter)
  const steps = fromSums
    ? sql`SELECT day,sum(measured) AS measured,sum(ranked) AS ranked,sum(not_found) AS not_found,
          sum(beyond) AS beyond,sum(ctr_sum) AS ctr,sum(position_sum) AS position_sum,sum(g1) AS g1,
          sum(g2_3) AS g2_3,sum(g4_10) AS g4_10,sum(g11_20) AS g11_20,sum(g21_30) AS g21_30,sum(g31_40) AS g31_40,
          sum(g41_50) AS g41_50,sum(g51_100) AS g51_100,sum(volume_known) AS volume_known,
          sum(volume_sum) AS volume_sum,sum(volume_ctr) AS volume_ctr
        FROM data.rank_step d WHERE ${segmentWhere(s, filter, 'd')} AND d.day<=${w.to} GROUP BY day`
    : sql`SELECT day,${sql.raw(columns.map((c) => `sum(${c}) AS ${c}`).join(','))} FROM (
          SELECT day,${sql.raw(change('', '1'))} FROM eff
          UNION ALL
          SELECT day,${sql.raw(change('p_', '-1'))} FROM eff WHERE p_day IS NOT NULL) x GROUP BY day`
  const points = fromSums
    ? sql``
    : sql`${keywordCte(s, filter)},
      first AS (
        SELECT x.* FROM kw CROSS JOIN LATERAL (
          SELECT p.keyword_id,p.day,p."position" AS pos,p.depth,p.volume FROM data.rank_point p
          WHERE p.workspace_id=kw.workspace_id AND p.keyword_id=kw.id AND p.day<${w.from}
          ORDER BY p.day DESC,p.observed_at DESC,p.profile DESC LIMIT 1) x
      ), inside AS (
        SELECT DISTINCT ON (p.keyword_id,p.day) p.keyword_id,p.day,p."position" AS pos,p.depth,p.volume
        FROM kw JOIN data.rank_point p ON p.workspace_id=kw.workspace_id AND p.keyword_id=kw.id
          AND p.day BETWEEN ${w.from} AND ${w.to}
        ORDER BY p.keyword_id,p.day,p.observed_at DESC,p.profile DESC
      ), eff AS (
        SELECT e.*,lag(e.day) OVER k AS p_day,lag(e.pos) OVER k AS p_pos,lag(e.depth) OVER k AS p_depth,
          lag(e.volume) OVER k AS p_volume
        FROM (SELECT * FROM first UNION ALL SELECT * FROM inside) e
        WINDOW k AS (PARTITION BY e.keyword_id ORDER BY e.day)
      ),`
  // Expand each state only until the next change, clipped to the requested days.
  const until = sql`lead(day,1,${w.to + 1}::integer) OVER (ORDER BY day) AS next_day`
  const days = sql`generate_series(greatest(x.day,${w.from}::integer),x.next_day-1) g(d)`
  const result = await tx.execute(sql`WITH ${points} steps AS (${steps}),
      state AS (SELECT day,${until},${total} FROM steps)
    SELECT g.d AS day,x.day AS since,${listed} FROM state x CROSS JOIN LATERAL ${days}
    WHERE x.measured>0 ORDER BY g.d`)
  const rows = z.array(DayRow).parse(result.rows)
  // Never measured by a day: observed keywords of the selection (tracked or
  // measured) created by that day without a first measurement by it. Each
  // keyword counts from its creation to its first measurement.
  const pending = await tx.execute(sql`WITH k AS MATERIALIZED (
      SELECT k.tracked,(k.created_at/86400000)::integer AS born,min(l.first_day) AS first
      FROM data.keyword k LEFT JOIN data.rank_latest l ON l.workspace_id=k.workspace_id AND l.keyword_id=k.id
      WHERE ${keywordWhere(s, filter)} GROUP BY k.workspace_id,k.id),
      ev AS (SELECT born AS day,1 AS d FROM k WHERE (first IS NULL AND tracked) OR first>born
        UNION ALL SELECT first,-1 FROM k WHERE first>born),
      run AS (SELECT day,${until},sum(sum(d)) OVER (ORDER BY day) AS never FROM ev WHERE day<=${w.to} GROUP BY day)
    SELECT g.d AS day,x.never FROM run x CROSS JOIN LATERAL ${days}`)
  const never = new Map(
    z
      .array(z.object({ day: z.coerce.number(), never: z.coerce.number() }))
      .parse(pending.rows)
      .map((r) => [r.day, Math.max(0, r.never)]),
  )
  return {
    source: fromSums ? ('daySums' as const) : ('points' as const),
    points: rows.map((r): { day: string; carried: boolean; never: number } & RawState => ({
      day: isoDay(r.day),
      // Nothing was measured on this day.
      carried: r.since < r.day,
      never: never.get(r.day) ?? 0,
      measured: r.measured,
      ranked: r.ranked,
      notFound: r.not_found,
      beyond: r.beyond,
      ctr: r.ctr,
      positionSum: r.position_sum,
      pos1: r.g1,
      pos2_3: r.g2_3,
      pos4_10: r.g4_10,
      pos11_20: r.g11_20,
      pos21_30: r.g21_30,
      pos31_40: r.g31_40,
      pos41_50: r.g41_50,
      pos51_100: r.g51_100,
      volumeKnown: r.volume_known,
      volumeSum: r.volume_sum,
      volumeCtr: r.volume_ctr,
    })),
  }
}

const bands: Record<RankBand, SQL> = {
  top3: sql`r.pos<=3`,
  top10: sql`r.pos<=10`,
  top20: sql`r.pos<=20`,
  top50: sql`r.pos<=50`,
  top100: sql`r.pos<=100`,
  notFound: sql`r.pos IS NULL AND r.depth>=100`,
  beyond: sql`r.pos IS NULL AND r.depth<100`,
  unranked: sql`r.pos IS NULL AND r.depth IS NOT NULL`,
}
// Fixed expressions only. Every order ends with the phrase and the id.
export function orderBy(sort: RankingSort, desc: boolean, alias = 'r') {
  const way = desc ? 'DESC' : 'ASC'
  const nulls = desc ? 'NULLS FIRST' : 'NULLS LAST'
  const a = alias
  const main = {
    phrase: `${a}.normalized ${way}`,
    position: `${a}.pos ${way} ${nulls},${a}.depth ${desc ? 'ASC' : 'DESC'}`,
    change: `${a}.change ${way} NULLS LAST`,
    volume: `${a}.volume ${way} NULLS LAST`,
    url: `${a}.rurl ${way} NULLS LAST`,
    measured: `${a}.observed_at ${way} NULLS LAST`,
    traffic: `${a}.volume::bigint*data.rank_ctr(${a}.pos) ${way} NULLS LAST`,
    cpc: `${a}.cpc_minor ${way} NULLS LAST`,
  }[sort]
  return sql.raw(`${main},${a}.normalized ASC,${a}.id ASC`)
}

export const RawRow = z.object({
  id: z.uuid(),
  version: n,
  phrase: z.string(),
  market: z.string(),
  language: z.string(),
  device: z.string(),
  location: z.string(),
  topic: z.string().nullable(),
  lists: z.array(z.string()),
  tracked: z.boolean(),
  target_page: z.string().nullable(),
  observed_at: z.coerce.number().int().nullable(),
  pos: z.coerce.number().int().nullable(),
  depth: z.coerce.number().int().nullable(),
  url: z.string().nullable(),
  ai: z.string().nullable(),
  snippet: z.string().nullable(),
  local: z.string().nullable(),
  bat: z.coerce.number().int().nullable(),
  bpos: z.coerce.number().int().nullable(),
  bdepth: z.coerce.number().int().nullable(),
  burl: z.string().nullable(),
  status: z.string().nullable(),
  measurement: z.enum(['measured', 'unconfirmed', 'measuring', 'never']),
  doubt: RankDoubt.nullish(),
  change: z.coerce.number().int().nullable(),
  volume: z.coerce.number().int().nullable(),
  flags: z.array(z.string()),
  // Bits of data.rank_serp_names(). Null: element types not stored.
  serp: z.coerce.bigint().nullable().optional(),
  absolute: n.nullish(),
  above: z.array(z.string()).nullish(),
})
export type RawRow = z.infer<typeof RawRow>

export type RowsInput = Pick<KeywordTableQuery, 'period' | 'filter' | 'baseline'> &
  Partial<
    Pick<
      KeywordTableQuery,
      | 'status'
      | 'band'
      | 'url'
      | 'sort'
      | 'flag'
      | 'position'
      | 'volume'
      | 'change'
      | 'excludePhrase'
      | 'excludeUrl'
      | 'devices'
      | 'locations'
      | 'lists'
      | 'topics'
      | 'measurement'
    >
  >

// Flags in their order of importance (contracts RankFlag). A drop is a loss
// of at least ten positions. Top 10 is left when the earlier measurement was
// in the top 10 and the current one ranks lower or found nothing in a check
// through position 10 at least or in a confirmed loss.
const flagSql = sql`array_remove(ARRAY[
    CASE WHEN r.status='lost' THEN 'leftTop100' END,
    CASE WHEN r.bpos<=10 AND (r.pos>10 OR (r.pos IS NULL AND (r.depth>=10 OR r.confirmed))) THEN 'leftTop10' END,
    CASE WHEN r.pos-r.bpos>=10 THEN 'drop' END,
    CASE WHEN r.pos IS NOT NULL AND r.bpos IS NOT NULL AND r.rurl<>r.burl THEN
      CASE WHEN data.rank_page(r.rurl)<>data.rank_page(r.burl) THEN 'urlChanged' END END,
    CASE WHEN r.own_urls>1 THEN 'multipleUrls' END,
    CASE WHEN r.pos IS NOT NULL AND r.rurl<>r.target_page THEN
      CASE WHEN data.rank_page(r.rurl)<>data.rank_page(r.target_page) THEN 'targetMismatch' END END
  ]::text[],NULL)`

// Column filters that facets count without their own column.
type Facet = 'device' | 'location' | 'list' | 'topic' | 'status' | 'flag' | 'measurement'
export function facetWhere(q: RowsInput, skip?: Facet) {
  const parts: SQL[] = [sql`true`]
  if (skip !== 'device' && q.devices) parts.push(sql`r.device=ANY(${sql.param(q.devices)}::text[])`)
  if (skip !== 'location' && q.locations)
    parts.push(sql`r.location=ANY(${sql.param(q.locations.map((l) => l ?? ''))}::text[])`)
  if (skip !== 'list' && q.lists) parts.push(sql`r.lists && ${sql.param(q.lists)}::text[]`)
  if (skip !== 'topic' && q.topics)
    parts.push(sql`coalesce(r.topic,'')=ANY(${sql.param(q.topics.map((t) => t ?? ''))}::text[])`)
  if (skip !== 'status' && q.status) parts.push(sql`r.status=${q.status}`)
  if (skip !== 'measurement' && q.measurement) parts.push(sql`r.measurement=${q.measurement}`)
  if (skip !== 'flag' && q.flag)
    parts.push(q.flag === 'any' ? sql`cardinality(r.flags)>0` : sql`${q.flag}=ANY(r.flags)`)
  return sql.join(parts, sql` AND `)
}

// The current point of every matching keyword with its baseline, status,
// change and flags, filtered by every column filter except the facet columns.
// A stored point does not say which supplier its volume came from. A program reads none of them
// while the website holds figures of the second supplier that may not leave the app.
export async function volumesHeld(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT data.second_volumes_held(${s.site}) AS held`)
  return rows[0]?.held === true
}

// Volume joins only for a volume sort or filter. 'measured' takes the one stored with the point,
// which the worker may read as well.
export function rowsSql(s: Scope, q: RowsInput & { withVolume?: boolean | 'measured' }) {
  const w = span(q.period)
  const where: SQL[] = [sql`true`]
  if (q.band) where.push(bands[q.band])
  if (q.url) where.push(sql`${searchPosition(sql`coalesce(r.rurl,'')`, q.url)}>0`)
  if (q.excludeUrl) where.push(sql`${searchPosition(sql`coalesce(r.rurl,'')`, q.excludeUrl)}=0`)
  if (q.excludePhrase) where.push(sql`strpos(r.normalized,${normalize(q.excludePhrase)})=0`)
  if (q.position?.min !== undefined) where.push(sql`r.pos>=${q.position.min}`)
  if (q.position?.max !== undefined) where.push(sql`r.pos<=${q.position.max}`)
  if (q.change?.min !== undefined) where.push(sql`r.change>=${q.change.min}`)
  if (q.change?.max !== undefined) where.push(sql`r.change<=${q.change.max}`)
  if (q.volume?.min !== undefined) where.push(sql`r.volume>=${q.volume.min}`)
  if (q.volume?.max !== undefined) where.push(sql`r.volume<=${q.volume.max}`)
  const byVolume =
    q.withVolume === true || q.sort === 'volume' || q.sort === 'traffic' || q.volume !== undefined
  const byCpc = q.sort === 'cpc'
  const stored = sql`CASE WHEN NOT (SELECT data.second_volumes_held(${s.site})) THEN c.volume::bigint END`
  // An unconfirmed loss keeps the old position but is no change until it is decided.
  const metrics = byVolume || byCpc ? sql`, metrics AS MATERIALIZED (${marketSql(s, null)})` : sql``
  return sql`WITH ${keywordCte(s, q.filter)},
      ${stateCtes('cur', s, w.to)},
      ${baselineCtes(s, q.baseline, w.from)}${metrics},${doubtCte(s, w.to)},${lostCte(s)},
      measuring AS MATERIALIZED (SELECT DISTINCT keyword_id FROM data.rank_measuring(${s.site})), r0 AS (
      SELECT k.id,k.version,k.phrase,k.normalized,k.market,k.language,k.device,k.location,k.topic,k.lists,k.tags,
        k.tracked,k.target_page,c.day,c.profile,c.observed_at,c.pos,c.depth,c.url AS rurl,coalesce(c.own_urls,0) AS own_urls,
        b.bday,b.bprofile,CASE WHEN b.bpos IS NULL THEN coalesce(z.before_at,b.bat) ELSE b.bat END AS bat,
        coalesce(b.bpos,z.before_position) AS bpos,b.bdepth,b.burl,z.before_position IS NOT NULL AS confirmed,
        CASE WHEN c.keyword_id IS NOT NULL AND NOT ${undecided} THEN ${statusSql} END AS status,
        CASE WHEN d.keyword_id IS NOT NULL THEN jsonb_strip_nulls(jsonb_build_object('state',d.state,
          'observedAt',d.observed_at,'depth',d.hits,'searched',d.searched))
          END AS doubt,
        CASE WHEN ${undecided} THEN 'unconfirmed' WHEN m.keyword_id IS NOT NULL THEN 'measuring' WHEN c.keyword_id IS NOT NULL THEN 'measured' ELSE 'never' END
          AS measurement,
        CASE WHEN c.pos IS NOT NULL AND b.bpos IS NOT NULL AND NOT ${undecided} THEN b.bpos-c.pos END AS change,
        ${byVolume ? sql`v.volume` : q.withVolume ? stored : sql`NULL::bigint`} AS volume,
        ${byCpc ? sql`v.cpc_minor` : sql`NULL::integer`} AS cpc_minor
      FROM kw LEFT JOIN cur c ON c.keyword_id=kw.id
      JOIN data.keyword k ON k.workspace_id=${s.site} AND k.id=kw.id
      LEFT JOIN ${baselineName(q.baseline)} b ON b.keyword_id=kw.id
      LEFT JOIN measuring m ON m.keyword_id=kw.id
      ${joinDoubt}
      ${lossSql}
      ${byVolume || byCpc ? sql`LEFT JOIN metrics v ON v.keyword_id=kw.id` : sql``}
      WHERE kw.tracked OR c.keyword_id IS NOT NULL
    ), r AS MATERIALIZED (SELECT r.*,${flagSql} AS flags FROM r0 r)
    SELECT r.* FROM r WHERE ${sql.join(where, sql` AND `)}`
}
// Page rows with the stored details of the current point. Reports run as the worker, which
// must not read whole result pages, and do not show what stands above a result.
export function detailed(rows: SQL, s: Scope, withPage = true) {
  const above = sql`,CASE WHEN page.items IS NOT NULL AND p.absolute IS NOT NULL THEN
        ARRAY(SELECT item->>'type' FROM jsonb_array_elements(page.items) item
          WHERE (item->>'absolute')::int<p.absolute ORDER BY (item->>'absolute')::int)
      END AS above`
  return sql`SELECT r.*,p.url,p.ai,p.snippet,p.local,p.serp,p.absolute${withPage ? above : sql``}
    FROM (${rows}) r
    LEFT JOIN data.rank_point p ON p.workspace_id=${s.site} AND p.keyword_id=r.id AND p.day=r.day
      AND p.profile=r.profile AND p.observed_at=r.observed_at
    ${
      withPage
        ? sql`LEFT JOIN data.rank_serp_page page ON page.workspace_id=p.workspace_id AND page.keyword_id=p.keyword_id
      AND page.profile=p.profile AND page.observed_at=p.observed_at`
        : sql``
    }`
}
const facetCount = (column: SQL, skip: Facet, q: RowsInput) =>
  sql`(SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'count',cnt) ORDER BY cnt DESC,value),'[]')
    FROM (SELECT ${column} AS value,count(*) AS cnt FROM all_rows r WHERE ${facetWhere(q, skip)}
      GROUP BY 1 LIMIT 500) f)`

export async function table(
  tx: Tx,
  s: Scope,
  q: RowsInput & {
    sort: RankingSort
    desc: boolean
    page: number
    pageSize: number
    facets?: boolean | undefined
  },
) {
  // A top-N sort picks the page. Details join for its rows only.
  const order = orderBy(q.sort, q.desc)
  const page = sql`SELECT r.* FROM matched r ORDER BY ${order}
    LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`
  const facets = q.facets
    ? sql`jsonb_build_object(
        'devices',${facetCount(sql`r.device`, 'device', q)},
        'locations',${facetCount(sql`nullif(r.location,'')`, 'location', q)},
        'lists',(SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'count',cnt) ORDER BY cnt DESC,value),'[]')
          FROM (SELECT l AS value,count(*) AS cnt FROM all_rows r CROSS JOIN unnest(r.lists) l
            WHERE ${facetWhere(q, 'list')} GROUP BY 1 LIMIT 500) f),
        'topics',${facetCount(sql`r.topic`, 'topic', q)},
        'statuses',${facetCount(sql`r.status`, 'status', q)},
        'measurements',${facetCount(sql`r.measurement`, 'measurement', q)},
        'flags',(SELECT coalesce(jsonb_agg(jsonb_build_object('value',value,'count',cnt) ORDER BY cnt DESC,value),'[]')
          FROM (SELECT f AS value,count(*) AS cnt FROM all_rows r CROSS JOIN unnest(r.flags) f
            WHERE ${facetWhere(q, 'flag')} GROUP BY 1) f))`
    : sql`NULL::jsonb`
  const result = await tx.execute(sql`WITH all_rows AS MATERIALIZED (${rowsSql(s, q)}),
      matched AS MATERIALIZED (SELECT * FROM all_rows r WHERE ${facetWhere(q)})
    SELECT (SELECT count(*) FROM matched) AS total,
      (SELECT count(*) FROM all_rows r WHERE ${facetWhere(q, 'flag')} AND cardinality(r.flags)>0) AS flagged,
      (SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.ord),'[]') FROM (
        SELECT x.*,row_number() OVER (ORDER BY ${orderBy(q.sort, q.desc, 'x')}) AS ord
        FROM (${detailed(page, s)}) x) d) AS rows,
      ${facets} AS facets`)
  return z
    .object({
      total: n,
      flagged: n,
      rows: z.array(RawRow),
      facets: z
        .record(z.string(), z.array(z.object({ value: z.string().nullable(), count: n })))
        .nullable(),
    })
    .parse(result.rows[0])
}

// The ten largest changes of each kind and the count of every status. Same order as byMove.
export async function movers(tx: Tx, s: Scope, q: RowsInput) {
  const top = sql`SELECT * FROM (
      SELECT a.*,row_number() OVER (PARTITION BY a.status ORDER BY
        abs(a.change) DESC NULLS FIRST,least(a.pos,a.bpos),a.volume DESC NULLS LAST,a.normalized,a.id) AS rn
      FROM all_rows a WHERE a.status IN ('up','down','new','lost')) t WHERE t.rn<=10`
  const all = rowsSql(s, { ...q, withVolume: 'measured' })
  const result = await tx.execute(sql`WITH all_rows AS MATERIALIZED (${all})
    SELECT (SELECT jsonb_object_agg(status,cnt) FROM (SELECT status,count(*) AS cnt FROM all_rows WHERE status IS NOT NULL GROUP BY status) c)
        AS counts,
      (SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.status,d.rn),'[]') FROM (${detailed(top, s, false)}) d) AS rows`)
  return z
    .object({ counts: z.record(z.string(), n).nullable(), rows: z.array(RawRow) })
    .parse(result.rows[0])
}

// The keywords of a selection with their versions, in table order.
export async function selection(tx: Tx, s: Scope, q: RowsInput & { sort: RankingSort; desc: boolean }) {
  const result = await tx.execute(sql`WITH all_rows AS MATERIALIZED (${rowsSql(s, q)})
    SELECT r.id FROM all_rows r WHERE ${facetWhere(q)} ORDER BY ${orderBy(q.sort, q.desc)} LIMIT 10000`)
  return z
    .array(z.object({ id: z.uuid() }))
    .parse(result.rows)
    .map((r) => r.id)
}

const Course = z.object({
  phrase: z.string(),
  market: z.string(),
  language: z.string(),
  device: z.enum(['desktop', 'mobile']),
  location: z.string().nullable(),
  day: n,
  measuredAt: n,
  position: z.coerce.number().int().nullable(),
  depth: n,
  url: z.string().nullable(),
})
// The last measurement of every day, week or month of these keywords, in their order. As history.
export async function courses(
  tx: Tx,
  s: Scope,
  period: Period,
  interval: RankInterval,
  ids: readonly string[],
) {
  const w = span(period)
  const step = {
    day: sql`p.day`,
    // 1970-01-05 was a Monday.
    week: sql`(p.day-4)/7`,
    month: sql`date_trunc('month',DATE '1970-01-01'+p.day)`,
  }[interval]
  const { rows } =
    await tx.execute(sql`SELECT k.phrase,k.market,k.language,k.device,nullif(k.location,'') AS location,
      p.day,p.observed_at AS "measuredAt",p."position",p.depth,p.url
    FROM unnest(${sql.param(ids)}::uuid[]) WITH ORDINALITY AS chosen(id,n)
    JOIN data.keyword k ON k.workspace_id=${s.site} AND k.id=chosen.id
    CROSS JOIN LATERAL (SELECT DISTINCT ON (${step}) p.day,p.observed_at,p."position",p.depth,p.url FROM data.rank_point p
      WHERE p.workspace_id=${s.site} AND p.keyword_id=k.id AND p.day BETWEEN ${w.from} AND ${w.to}
      ORDER BY ${step},p.day DESC,p.observed_at DESC,p.profile DESC) p
    ORDER BY chosen.n,p.day`)
  return z
    .array(Course)
    .parse(rows)
    .map((row) => ({ ...row, day: isoDay(row.day) }))
}

// Up to 30 points per keyword: the latest measurement in each of 30 equal
// slices of the period.
export async function sparklines(tx: Tx, s: Scope, period: Period, ids: string[]) {
  if (!ids.length) return new Map<string, { day: string; position: number | null; depth: number }[]>()
  const w = span(period)
  const result = await tx.execute(sql`SELECT keyword_id,day,pos,depth FROM (
      SELECT DISTINCT ON (p.keyword_id,p.slice) p.keyword_id,p.day,p.pos,p.depth FROM (
        SELECT p.keyword_id,p.day,p."position" AS pos,p.depth,p.profile,p.observed_at,
          width_bucket(p.day::float8,${w.from}::float8,${w.to + 1}::float8,30) AS slice
        FROM data.rank_point p WHERE p.workspace_id=${s.site} AND p.keyword_id=ANY(${sql.param(ids)}::uuid[])
          AND p.day BETWEEN ${w.from} AND ${w.to}
      ) p ORDER BY p.keyword_id,p.slice,p.day DESC,p.observed_at DESC,p.profile DESC
    ) x ORDER BY keyword_id,day`)
  const rows = z
    .array(
      z.object({
        keyword_id: z.uuid(),
        day: n,
        pos: z.coerce.number().int().nullable(),
        depth: n,
      }),
    )
    .parse(result.rows)
  const map = new Map<string, { day: string; position: number | null; depth: number }[]>()
  for (const row of rows) {
    const list = map.get(row.keyword_id) ?? []
    list.push({ day: isoDay(row.day), position: row.pos, depth: row.depth })
    map.set(row.keyword_id, list)
  }
  return map
}

// Read the two sources once. Pick a timestamp for each metric independently:
// a newer CPC without a volume must not displace a known search volume.
// Rankings show national data. An own value of a keyword with a place is true
// there only, so these keywords use their newest bought reading.
function marketSql(s: Scope, ids: string[] | null) {
  const only = ids ? sql`${sql.param(ids)}::uuid[]` : sql`NULL::uuid[]`
  const local = sql`ARRAY(SELECT DISTINCT r.keyword_id FROM data.keyword_reading r
    JOIN data.keyword k ON k.workspace_id=r.workspace_id AND k.id=r.keyword_id AND k.location<>''
    WHERE r.workspace_id=${s.site} AND r.kind='metrics' AND r.source<>'provider'
      ${ids ? sql`AND r.keyword_id=ANY(${only})` : sql``})`
  const first = sql`SELECT coalesce(m.keyword_id,d.keyword_id) AS keyword_id,
    CASE WHEN own_volume THEN m.volume ELSE d.volume END AS volume,
    CASE WHEN own_volume THEN m.source ELSE 'research' END AS volume_source,
    CASE WHEN own_volume THEN m.observed_at ELSE d.measured_at END AS volume_at,
    CASE WHEN use_metric THEN m.minor ELSE d.cpc_minor END AS cpc_minor,
    CASE WHEN use_metric THEN m.currency ELSE d.cpc_currency END AS cpc_currency,
    CASE WHEN use_metric THEN m.source ELSE 'research' END AS cpc_source,
    CASE WHEN use_metric THEN m.observed_at ELSE d.measured_at END AS cpc_at
  FROM (
    SELECT keyword_id,observed_at,source,
      CASE WHEN jsonb_typeof(value->'volume')='number' THEN (value->>'volume')::bigint END AS volume,
      CASE WHEN jsonb_typeof(value#>'{cpc,minor}')='number' THEN (value#>>'{cpc,minor}')::integer END AS minor,
      value#>>'{cpc,currency}' AS currency
    FROM (
      SELECT keyword_id,observed_at,source,value FROM data.keyword_metrics(${s.site},${only})
      WHERE keyword_id<>ALL(${local})
      UNION ALL
      (SELECT DISTINCT ON (keyword_id) keyword_id,observed_at,source,value
        FROM data.keyword_metrics(${s.site},${local},true) WHERE source='provider'
        ORDER BY keyword_id,observed_at DESC)
    ) national
  ) m FULL JOIN (
    SELECT k.id AS keyword_id,d.measured_at,d.volume,d.cpc_minor,d.cpc_currency
    FROM data.keyword k JOIN data.discovery_metric d ON d.workspace_id=k.workspace_id
      AND d.market=k.market AND d.language=k.language AND d.key=data.rank_fold(k.normalized)
    WHERE k.workspace_id=${s.site} ${ids ? sql`AND k.id=ANY(${only})` : sql``}
  ) d USING(keyword_id)
  CROSS JOIN LATERAL (SELECT d.volume IS NULL OR (m.volume IS NOT NULL AND m.observed_at>=d.measured_at)
      AS own_volume,
    d.cpc_minor IS NULL OR d.cpc_currency IS NULL
      OR (m.minor IS NOT NULL AND m.observed_at>=d.measured_at) AS use_metric) choice`
  return withSecondVolume(s, only, first)
}
const origin = FigureSource.shape.source.nullable()
const second = FigureSource.shape.supplier.unwrap().nullable()
// With the source and the day of each figure (FigureSource).
export async function marketMetrics(tx: Tx, s: Scope, ids: string[]) {
  const volumes = new Map<string, number>()
  const volumeSources = new Map<string, FigureSource>()
  const prices = new Map<string, { minor: number; currency: string }>()
  const priceSources = new Map<string, FigureSource>()
  if (ids.length) {
    const result = await tx.execute(marketSql(s, ids))
    const rows = z
      .array(
        z.object({
          keyword_id: z.uuid(),
          volume: n.nullable(),
          cpc_minor: n.nullable(),
          cpc_currency: z.string().length(3).nullable(),
          ...{ volume_source: origin, volume_at: n.nullable(), volume_supplier: second },
          ...{ cpc_source: origin, cpc_at: n.nullable() },
        }),
      )
      .parse(result.rows)
    for (const { keyword_id: id, ...row } of rows) {
      if (row.volume !== null) volumes.set(id, row.volume)
      if (row.volume !== null && row.volume_source && row.volume_at !== null)
        volumeSources.set(id, {
          ...{ source: row.volume_source, observedAt: row.volume_at },
          ...(row.volume_supplier && { supplier: row.volume_supplier }),
        })
      if (row.cpc_minor === null || row.cpc_currency === null) continue
      prices.set(id, { minor: row.cpc_minor, currency: row.cpc_currency })
      if (row.cpc_source && row.cpc_at !== null)
        priceSources.set(id, { source: row.cpc_source, observedAt: row.cpc_at })
    }
  }
  return { volumes, volumeSources, prices, priceSources }
}

export async function searchConsole(tx: Tx, s: Scope, phrases: string[]) {
  if (!phrases.length) return new Map<string, SearchConsoleRow>()
  const result = await tx.execute(
    sql`SELECT phrase,"position",clicks,impressions,period_from::text AS "from",period_to::text AS "to"
      FROM data.rank_search_positions(${s.site},${sql.param(phrases)}::text[])`,
  )
  const rows = z
    .array(
      z.object({
        phrase: z.string(),
        position: z.coerce.number().nullable(),
        clicks: n,
        impressions: n,
        from: z.string(),
        to: z.string(),
      }),
    )
    .parse(result.rows)
  return new Map(
    rows.flatMap((r) =>
      r.position === null || r.position < 1
        ? []
        : [
            [
              r.phrase,
              {
                position: r.position,
                clicks: r.clicks,
                impressions: r.impressions,
                from: r.from,
                to: r.to,
              },
            ] as const,
          ],
    ),
  )
}
export type SearchConsoleRow = {
  position: number
  clicks: number
  impressions: number
  from: string
  to: string
}

// Normalized phrases of the given keywords for the Search Console join.
export async function phrases(tx: Tx, s: Scope, ids: string[]) {
  if (!ids.length) return new Map<string, string>()
  const result = await tx.execute(
    sql`SELECT id,normalized FROM data.keyword WHERE workspace_id=${s.site} AND id=ANY(${sql.param(ids)}::uuid[])`,
  )
  const rows = z.array(z.object({ id: z.uuid(), normalized: z.string() })).parse(result.rows)
  return new Map(rows.map((r) => [r.id, r.normalized]))
}

export async function keyword(tx: Tx, s: Scope, id: string) {
  const result = await tx.execute(sql`SELECT k.id,k.phrase,k.market,k.language,k.device,
      nullif(k.location,'') AS location,k.topic,k.target_page AS "targetPage"
    FROM data.keyword k WHERE k.workspace_id=${s.site} AND k.id=${id}`)
  return z
    .object({
      id: z.uuid(),
      phrase: z.string(),
      market: z.string(),
      language: z.string(),
      device: z.string(),
      location: z.string().nullable(),
      topic: z.string().nullable(),
      targetPage: z.string().nullable(),
    })
    .optional()
    .parse(result.rows[0])
}

export async function history(tx: Tx, s: Scope, id: string, period: Period) {
  const w = span(period)
  const points = z
    .array(
      z.object({
        day: n,
        observed_at: z.coerce.number().int(),
        pos: z.coerce.number().int().nullable(),
        depth: n,
        url: z.string().nullable(),
        ai: z.string().nullable(),
        snippet: z.string().nullable(),
        local: z.string().nullable(),
        results: n,
        source: z.enum(['file', 'manual', 'provider']),
        profile: z.string(),
        top10: z.array(
          z.object({
            position: n,
            host: z.string(),
            url: z.string(),
            own: z.boolean(),
            cut: z.boolean(),
          }),
        ),
      }),
    )
    .parse(
      (
        await tx.execute(sql`SELECT p.*,coalesce((SELECT jsonb_agg(jsonb_build_object('position',h.organic,
              'host',h.host,'url',h.url,'cut',h.cut,'own',${ownSql(s, sql`h.host`)}) ORDER BY h.organic)
            FROM data.rank_hit h WHERE h.workspace_id=${s.site} AND h.keyword_id=${id} AND h.day=p.day
              AND h.profile=p.profile AND h.organic<=10),'[]') AS top10
          FROM (SELECT DISTINCT ON (p.day) p.day,p.observed_at,p."position" AS pos,p.depth,p.url,p.ai,
            p.snippet,p.local,p.results,p.source,p.profile FROM data.rank_point p
          WHERE p.workspace_id=${s.site} AND p.keyword_id=${id} AND p.day BETWEEN ${w.from} AND ${w.to}
          ORDER BY p.day,p.observed_at DESC,p.profile DESC) p ORDER BY p.day`)
      ).rows,
    )
  const last = points.at(-1)
  const fixed = z
    .array(z.object({ host: z.string() }))
    .parse(
      (
        await tx.execute(
          sql`SELECT host FROM data.competitor WHERE workspace_id=${s.site} AND state='confirmed' ORDER BY host`,
        )
      ).rows,
    )
    .map((r) => r.host)
  const leaders = last
    ? z
        .array(z.object({ host: z.string() }))
        .parse(
          (
            await tx.execute(sql`SELECT host FROM data.rank_hit h
              WHERE h.workspace_id=${s.site} AND h.keyword_id=${id} AND h.day=${last.day} AND h.profile=${last.profile}
                AND h.organic IS NOT NULL AND NOT ${ownSql(s, sql`h.host`)}
                AND NOT EXISTS (SELECT FROM (${fixedHosts(s)}) t WHERE data.rank_is_own(h.host,t.host))
              GROUP BY host ORDER BY min(h.organic) LIMIT 5`)
          ).rows,
        )
        .map((r) => r.host)
    : []
  const hosts = [...fixed, ...leaders]
  const series = hosts.length
    ? z.array(z.object({ host: z.string(), day: n, pos: n })).parse(
        (
          await tx.execute(sql`WITH ${hostMap(
            s,
            sql`SELECT DISTINCT host FROM data.rank_hit WHERE workspace_id=${s.site} AND keyword_id=${id}
              AND day BETWEEN ${w.from} AND ${w.to} AND organic IS NOT NULL`,
            fixedHosts(s),
            true,
          )}
            SELECT m.host,h.day,min(h.organic) AS pos FROM data.rank_hit h JOIN mapped m ON m.actual=h.host
            WHERE h.workspace_id=${s.site} AND h.keyword_id=${id} AND h.day BETWEEN ${w.from} AND ${w.to}
              AND m.host=ANY(${sql.param(hosts)}::text[]) AND h.organic IS NOT NULL AND NOT m.mine
            GROUP BY m.host,h.day`)
        ).rows,
      )
    : []
  const own = z.array(z.object({ day: n, url: z.string(), pos: n })).parse(
    (
      await tx.execute(sql`SELECT h.day,h.url,min(h.organic) AS pos FROM data.rank_hit h
          WHERE h.workspace_id=${s.site} AND h.keyword_id=${id} AND h.day BETWEEN ${w.from} AND ${w.to}
            AND h.organic IS NOT NULL AND NOT h.cut AND ${ownSql(s, sql`h.host`)}
          GROUP BY h.day,h.url`)
    ).rows,
  )
  return { points, fixed, leaders, series, own }
}

// Keywords of a finished ranking order whose result did not arrive, with the
// order depth. Undefined for anything but a finished ranking order of the website.
export async function orderMissing(tx: Tx, s: Scope, order: string) {
  const result = await tx.execute(sql`SELECT data.rank_order_missing(${s.site},${order}) AS missing`)
  return z
    .object({ depth: RankDepth, ids: z.array(z.uuid()) })
    .nullable()
    .parse(result.rows[0]?.missing ?? null)
}

// Saved views of the signed-in person. Row security limits them to that
// person and to websites where the area's module is readable.
const ViewRow = z.object({
  id: z.uuid(),
  area: z.string(),
  name: z.string(),
  state: z.record(z.string(), z.unknown()),
  created_at: z.coerce.number().int(),
  updated_at: z.coerce.number().int(),
  version: z.coerce.number().int(),
})
export async function views(tx: Tx, s: Scope, area: string) {
  const result =
    await tx.execute(sql`SELECT id,area,name,state,created_at,updated_at,version FROM app.saved_view
    WHERE workspace_id=${s.site} AND area=${area} ORDER BY name,id`)
  return z.array(ViewRow).parse(result.rows)
}
export async function saveView(
  tx: Tx,
  s: Scope,
  view: {
    area: string
    id?: string | undefined
    version?: number | undefined
    name: string
    state: Record<string, unknown>
  },
): Promise<'ok' | 'conflict' | 'not_found'> {
  const now = Date.now()
  if (view.id) {
    const updated =
      await tx.execute(sql`UPDATE app.saved_view SET name=${view.name},state=${JSON.stringify(view.state)}::jsonb,
        updated_at=greatest(${now},created_at),version=version+1
      WHERE id=${view.id} AND workspace_id=${s.site} AND area=${view.area} AND version=${view.version ?? 0}
      RETURNING id`)
    if (updated.rows.length) return 'ok'
    const exists = await tx.execute(sql`SELECT id FROM app.saved_view
      WHERE id=${view.id} AND workspace_id=${s.site} AND area=${view.area}`)
    return exists.rows.length ? 'conflict' : 'not_found'
  }
  await tx.execute(sql`INSERT INTO app.saved_view(workspace_id,user_id,area,name,state,created_at,updated_at)
    VALUES (${s.site},${s.actor},${view.area},${view.name},${JSON.stringify(view.state)}::jsonb,${now},${now})`)
  return 'ok'
}
export async function removeView(tx: Tx, s: Scope, area: string, id: string) {
  const result = await tx.execute(sql`DELETE FROM app.saved_view
    WHERE id=${id} AND workspace_id=${s.site} AND area=${area} RETURNING id`)
  return result.rows.length > 0
}

export type { RankStatus } from '@crawlfoundry/contracts/rankings'
