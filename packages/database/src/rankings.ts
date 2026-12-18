import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { normalize } from '@crawlfoundry/contracts/keywords'
import type {
  Baseline,
  KeywordTableQuery,
  Period,
  RankBand,
  RankingFilter,
  RankingSort,
  RankStatus,
} from '@crawlfoundry/contracts/rankings'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// Queries of the rankings read model (rankings_read.sql, rankings_model.sql).
// Row security limits every table to the website of the request and its
// active data profile. A point that another visible point of the same keyword
// and day replaces (shadow) counts nowhere.

const day = 86400000
const dayOf = (iso: string) => Date.parse(iso + 'T00:00:00Z') / day
export const isoDay = (n: number) => new Date(n * day).toISOString().slice(0, 10)

// The period and the equally long period right before it, as UTC day numbers.
export function span(period: Period) {
  const from = dayOf(period.from)
  const to = dayOf(period.to)
  const length = to - from + 1
  return { from, to, previousFrom: from - length, previousTo: from - 1 }
}

// Day sums exist per device, market, language, place and topic. Other filters read points.
export function segmentOnly(filter: RankingFilter) {
  return filter.list === undefined && filter.tracked === undefined && filter.search === undefined
}

function keywordWhere(s: Scope, filter: RankingFilter) {
  const parts: SQL[] = [sql`k.workspace_id=${s.site}`]
  if (filter.device) parts.push(sql`k.device=${filter.device}`)
  if (filter.market) parts.push(sql`k.market=${filter.market}`)
  if (filter.language) parts.push(sql`k.language=${filter.language}`)
  if (filter.location !== undefined) parts.push(sql`k.location=${filter.location ?? ''}`)
  if (filter.list) parts.push(sql`${filter.list}=ANY(k.lists)`)
  if (filter.topic) parts.push(sql`k.topic=${filter.topic}`)
  if (filter.tracked !== undefined) parts.push(sql`k.tracked=${filter.tracked}`)
  if (filter.search) parts.push(sql`strpos(k.normalized,${normalize(filter.search)})>0`)
  return sql.join(parts, sql` AND `)
}

// Segment and topic filters of a sums table under the given alias.
function segmentWhere(s: Scope, filter: RankingFilter, alias: string, topic = true) {
  const a = sql.raw(alias)
  const parts: SQL[] = [sql`${a}.workspace_id=${s.site}`]
  if (filter.device) parts.push(sql`${a}.device=${filter.device}`)
  if (filter.market) parts.push(sql`${a}.market=${filter.market}`)
  if (filter.language) parts.push(sql`${a}.language=${filter.language}`)
  if (filter.location !== undefined) parts.push(sql`${a}.location=${filter.location ?? ''}`)
  if (topic && filter.topic) parts.push(sql`${a}.topic=${filter.topic}`)
  return sql.join(parts, sql` AND `)
}
// The state of every keyword of kw on a day (docs/rankings-read.md, "State
// of a day"): its newest point up to that day, however old. rank_latest answers most keywords directly. Keywords
// measured again after the range are found on the last day of the range, then
// in the six days before it, which an index on (website, day) reads in one
// pass each, and the rest through one lookup each. The newest measurement of a day wins, a supplier
// point wins a tie.
const pointColumns = sql`p.day,p.profile,p.observed_at,p."position" AS pos,p.depth,p.url,p.volume,p.own_urls`
export function stateCtes(name: string, s: Scope, to: number) {
  const id = (suffix: string) => sql.raw(name + suffix)
  return sql`${id('_lat')} AS (
      SELECT * FROM lat_all WHERE first_day<=${to}
    ), ${id('_pending')} AS MATERIALIZED (
      SELECT DISTINCT keyword_id FROM ${id('_lat')} WHERE day>${to} AND (prev_day IS NULL OR prev_day>${to})
    ), ${id('_last')} AS MATERIALIZED (
      SELECT DISTINCT ON (p.keyword_id) p.keyword_id,${pointColumns}
      FROM data.rank_point p WHERE p.workspace_id=${s.site} AND p.day=${to}
        AND p.keyword_id IN (SELECT keyword_id FROM ${id('_pending')})
      ORDER BY p.keyword_id,p.observed_at DESC,p.profile DESC
    ), ${id('_recent')} AS MATERIALIZED (
      SELECT * FROM ${id('_last')}
      UNION ALL
      SELECT * FROM (SELECT DISTINCT ON (p.keyword_id) p.keyword_id,${pointColumns}
        FROM data.rank_point p WHERE p.workspace_id=${s.site} AND p.day BETWEEN ${to - 6} AND ${to - 1}
          AND p.keyword_id IN (SELECT keyword_id FROM ${id('_pending')} EXCEPT SELECT keyword_id FROM ${id('_last')})
        ORDER BY p.keyword_id,p.day DESC,p.observed_at DESC,p.profile DESC) x
    ), ${id('_rest')} AS (
      SELECT q.keyword_id,x.* FROM ${id('_pending')} q CROSS JOIN LATERAL (
        SELECT ${pointColumns} FROM data.rank_point p
        WHERE p.workspace_id=${s.site} AND p.keyword_id=q.keyword_id AND p.day<=${to - 7}
        ORDER BY p.day DESC,p.observed_at DESC,p.profile DESC LIMIT 1) x
      WHERE NOT EXISTS (SELECT FROM ${id('_recent')} r WHERE r.keyword_id=q.keyword_id)
    ), ${id('_all')} AS (
      SELECT keyword_id,day,profile,observed_at,"position" AS pos,depth,url,volume,own_urls FROM ${id('_lat')}
      WHERE day<=${to} AND keyword_id NOT IN (SELECT keyword_id FROM ${id('_pending')})
      UNION ALL
      SELECT keyword_id,prev_day,profile,prev_observed_at,prev_position,prev_depth,prev_url,prev_volume,
        coalesce(prev_own_urls,0) FROM ${id('_lat')}
      WHERE day>${to} AND prev_day<=${to}
        AND keyword_id NOT IN (SELECT keyword_id FROM ${id('_pending')})
      UNION ALL SELECT * FROM ${id('_recent')}
      UNION ALL SELECT * FROM ${id('_rest')}
    ), ${id('')} AS MATERIALIZED (
      SELECT DISTINCT ON (keyword_id) * FROM ${id('_all')}
      ORDER BY keyword_id,day DESC,observed_at DESC,profile DESC
    )`
}

// The measurement each current point is compared with. "previous" is the
// newest earlier point. rank_latest holds it whenever no visible profile has
// a newer point than the current one. "start" is the state when the period
// began: the newest point before its first day. A keyword without one is new
// in the period.
function baselineCtes(s: Scope, baseline: Baseline, from: number) {
  const columns = sql`p.day AS bday,p.profile AS bprofile,p.observed_at AS bat,p."position" AS bpos,p.depth AS bdepth,
    p.url AS burl`
  if (baseline === 'start')
    return sql`base AS MATERIALIZED (
        SELECT c.keyword_id,b.* FROM cur c CROSS JOIN LATERAL (SELECT ${columns} FROM data.rank_point p
          WHERE p.workspace_id=${s.site} AND p.keyword_id=c.keyword_id AND p.day<${from}
          ORDER BY p.day DESC,p.observed_at DESC,p.profile DESC LIMIT 1) b
      )`
  return sql`newer AS MATERIALIZED (
      SELECT DISTINCT c.keyword_id FROM cur c JOIN lat_all l ON l.keyword_id=c.keyword_id AND l.day>c.day
    ), candidate AS (
      SELECT c.keyword_id,b.bday,b.bprofile,b.bat,b.bpos,b.bdepth,b.burl
      FROM cur c JOIN lat_all l ON l.keyword_id=c.keyword_id
      CROSS JOIN LATERAL (VALUES (l.day,l.profile,l.observed_at,l."position",l.depth,l.url),
        (l.prev_day,l.profile,l.prev_observed_at,l.prev_position,l.prev_depth,l.prev_url))
        b(bday,bprofile,bat,bpos,bdepth,burl)
      WHERE b.bday<c.day AND c.keyword_id NOT IN (SELECT keyword_id FROM newer)
    ), base AS MATERIALIZED (
      SELECT DISTINCT ON (keyword_id) * FROM candidate ORDER BY keyword_id,bday DESC,bat DESC,bprofile DESC
    ), base_slow AS (
      SELECT c.keyword_id,b.* FROM cur c JOIN newer USING (keyword_id) CROSS JOIN LATERAL (
        SELECT ${columns} FROM data.rank_point p
        WHERE p.workspace_id=${s.site} AND p.keyword_id=c.keyword_id AND p.day<c.day
        ORDER BY p.day DESC,p.observed_at DESC,p.profile DESC LIMIT 1) b
    ), baseline AS (SELECT * FROM base UNION ALL SELECT * FROM base_slow)`
}
const baselineName = (baseline: Baseline) => sql.raw(baseline === 'start' ? 'base' : 'baseline')
// The filtered keywords and their rank_latest rows. Without keyword filters
// every row of the website counts, so the join is skipped.
export const keywordCte = (s: Scope, filter: RankingFilter) => {
  const filtered = Object.values(filter).some((value) => value !== undefined)
  return sql`kw AS MATERIALIZED (SELECT k.id,k.workspace_id,k.tracked FROM data.keyword k WHERE ${keywordWhere(s, filter)}),
    lat_all AS MATERIALIZED (SELECT l.* FROM data.rank_latest l
      ${filtered ? sql`JOIN kw ON kw.workspace_id=l.workspace_id AND kw.id=l.keyword_id` : sql``}
      WHERE l.workspace_id=${s.site})`
}

const stateSql = sql`jsonb_build_object(
  'measured',count(*),'ranked',count(x.pos),
  'notFound',count(*) FILTER (WHERE x.pos IS NULL AND x.depth>=100),
  'beyond',count(*) FILTER (WHERE x.pos IS NULL AND x.depth<100),
  'ctr',coalesce(sum(data.rank_ctr(x.pos)),0),'positionSum',coalesce(sum(x.pos),0),
  'pos1',count(*) FILTER (WHERE x.pos=1),'pos2_3',count(*) FILTER (WHERE x.pos BETWEEN 2 AND 3),
  'pos4_10',count(*) FILTER (WHERE x.pos BETWEEN 4 AND 10),'pos11_20',count(*) FILTER (WHERE x.pos BETWEEN 11 AND 20),
  'pos21_30',count(*) FILTER (WHERE x.pos BETWEEN 21 AND 30),'pos31_40',count(*) FILTER (WHERE x.pos BETWEEN 31 AND 40),
  'pos41_50',count(*) FILTER (WHERE x.pos BETWEEN 41 AND 50),'pos51_100',count(*) FILTER (WHERE x.pos BETWEEN 51 AND 100),
  'volumeKnown',count(x.volume),'volumeSum',coalesce(sum(x.volume),0),
  'volumeCtr',coalesce(sum(x.volume::bigint*data.rank_ctr(x.pos)),0),
  'demand',jsonb_build_object(
    'pos1_3',coalesce(sum(x.volume) FILTER (WHERE x.pos BETWEEN 1 AND 3),0),
    'pos4_10',coalesce(sum(x.volume) FILTER (WHERE x.pos BETWEEN 4 AND 10),0),
    'pos11_20',coalesce(sum(x.volume) FILTER (WHERE x.pos BETWEEN 11 AND 20),0),
    'pos21_100',coalesce(sum(x.volume) FILTER (WHERE x.pos BETWEEN 21 AND 100),0),
    'notFound',coalesce(sum(x.volume) FILTER (WHERE x.pos IS NULL),0)))`

const n = z.coerce.number().int().min(0)
export const RawState = z.object({
  measured: n,
  ranked: n,
  notFound: n,
  beyond: n,
  ctr: n,
  positionSum: n,
  pos1: n,
  pos2_3: n,
  pos4_10: n,
  pos11_20: n,
  pos21_30: n,
  pos31_40: n,
  pos41_50: n,
  pos51_100: n,
  volumeKnown: n,
  volumeSum: n,
  volumeCtr: n,
  // Volume sums per position class, summary only (not in day sums).
  demand: z.object({ pos1_3: n, pos4_10: n, pos11_20: n, pos21_100: n, notFound: n }).optional(),
})
export type RawState = z.infer<typeof RawState>
const Counts = z.record(z.string(), n).nullable()

// Current and previous state of the filtered keywords and the change of each
// current point against the measurement before it.
export async function summary(tx: Tx, s: Scope, period: Period, filter: RankingFilter) {
  const w = span(period)
  const result = await tx.execute(sql`WITH ${keywordCte(s, filter)},
      ${stateCtes('cur', s, w.to)},
      ${stateCtes('prv', s, w.previousTo)},
      ${baselineCtes(s, 'previous', w.from)}
    SELECT (SELECT count(*) FROM kw WHERE kw.tracked OR kw.id IN (SELECT keyword_id FROM cur)) AS keywords,
      (SELECT ${stateSql} FROM cur x) AS current,
      (SELECT ${stateSql} FROM prv x) AS previous,
      (SELECT count(*) FROM cur JOIN prv USING (keyword_id)) AS comparable,
      (SELECT jsonb_object_agg(st,cnt) FROM (
        SELECT data.rank_status(c.pos,c.depth,b.bpos,b.bdepth,b.bday IS NOT NULL) AS st,count(*) AS cnt
        FROM cur c LEFT JOIN baseline b USING (keyword_id) GROUP BY 1) y) AS since_last,
      (SELECT max(observed_at) FROM cur) AS last_at`)
  return z
    .object({
      keywords: n,
      current: RawState,
      previous: RawState,
      comparable: n,
      since_last: Counts,
      last_at: z.coerce.number().int().nullable(),
    })
    .parse(result.rows[0])
}

const DayRow = z.object({
  day: n,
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
  const result = await tx.execute(sql`WITH ${points} steps AS (${steps}),
      state AS (SELECT day,${total} FROM steps)
    SELECT g.d AS day,${listed} FROM generate_series(${w.from}::integer,${w.to}::integer) g(d)
    CROSS JOIN LATERAL (SELECT * FROM state WHERE state.day<=g.d ORDER BY state.day DESC LIMIT 1) x
    WHERE x.measured>0 ORDER BY g.d`)
  const rows = z.array(DayRow).parse(result.rows)
  // Never measured by a day: observed keywords of the selection (tracked or
  // measured) created by that day without a first measurement by it. Each
  // keyword counts from its creation to its first measurement.
  const pending = await tx.execute(sql`WITH k AS MATERIALIZED (
      SELECT k.tracked,(k.created_at/86400000)::integer AS born,
        (SELECT min(l.first_day) FROM data.rank_latest l WHERE l.workspace_id=k.workspace_id AND l.keyword_id=k.id) AS first
      FROM data.keyword k WHERE ${keywordWhere(s, filter)}),
      ev AS (SELECT born AS day,1 AS d FROM k WHERE (first IS NULL AND tracked) OR first>born
        UNION ALL SELECT first,-1 FROM k WHERE first>born),
      run AS (SELECT day,sum(sum(d)) OVER (ORDER BY day) AS never FROM ev WHERE day<=${w.to} GROUP BY day)
    SELECT g.d AS day,coalesce((SELECT never FROM run WHERE run.day<=g.d ORDER BY run.day DESC LIMIT 1),0) AS never
    FROM generate_series(${w.from}::integer,${w.to}::integer) g(d)`)
  const never = new Map(
    z
      .array(z.object({ day: z.coerce.number(), never: z.coerce.number() }))
      .parse(pending.rows)
      .map((r) => [r.day, Math.max(0, r.never)]),
  )
  return {
    source: fromSums ? ('daySums' as const) : ('points' as const),
    points: rows.map((r): { day: string; never: number } & RawState => ({
      day: isoDay(r.day),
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
  measurement: z.enum(['measured', 'measuring', 'never']),
  change: z.coerce.number().int().nullable(),
  volume: z.coerce.number().int().nullable(),
  flags: z.array(z.string()),
  // Bits of data.rank_serp_names(). Null: element types not stored.
  serp: z.coerce.bigint().nullable().optional(),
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
// through position 10 at least.
const flagSql = sql`array_remove(ARRAY[
    CASE WHEN r.status='lost' THEN 'leftTop100' END,
    CASE WHEN r.bpos<=10 AND (r.pos>10 OR (r.pos IS NULL AND r.depth>=10)) THEN 'leftTop10' END,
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
// Volume joins only for a volume sort or filter.
export function rowsSql(s: Scope, q: RowsInput & { withVolume?: boolean }) {
  const w = span(q.period)
  const where: SQL[] = [sql`true`]
  if (q.band) where.push(bands[q.band])
  if (q.url) where.push(sql`strpos(lower(coalesce(r.rurl,'')),${q.url.toLowerCase()})>0`)
  if (q.excludeUrl) where.push(sql`strpos(lower(coalesce(r.rurl,'')),${q.excludeUrl.toLowerCase()})=0`)
  if (q.excludePhrase) where.push(sql`strpos(r.normalized,${normalize(q.excludePhrase)})=0`)
  if (q.position?.min !== undefined) where.push(sql`r.pos>=${q.position.min}`)
  if (q.position?.max !== undefined) where.push(sql`r.pos<=${q.position.max}`)
  if (q.change?.min !== undefined) where.push(sql`r.change>=${q.change.min}`)
  if (q.change?.max !== undefined) where.push(sql`r.change<=${q.change.max}`)
  if (q.volume?.min !== undefined) where.push(sql`r.volume>=${q.volume.min}`)
  if (q.volume?.max !== undefined) where.push(sql`r.volume<=${q.volume.max}`)
  const byVolume = q.withVolume || q.sort === 'volume' || q.sort === 'traffic' || q.volume !== undefined
  const byCpc = q.sort === 'cpc'
  const metrics = sql`${byVolume ? sql`, vol AS MATERIALIZED (${volumeSql(s, null)})` : sql``}${
    byCpc ? sql`, price AS MATERIALIZED (${cpcSql(s, null)})` : sql``
  }`
  return sql`WITH ${keywordCte(s, q.filter)},
      ${stateCtes('cur', s, w.to)},
      ${baselineCtes(s, q.baseline, w.from)}${metrics},
      measuring AS MATERIALIZED (SELECT DISTINCT keyword_id FROM data.rank_measuring(${s.site})), r0 AS (
      SELECT k.id,k.version,k.phrase,k.normalized,k.market,k.language,k.device,k.location,k.topic,k.lists,
        k.tracked,k.target_page,c.day,c.profile,c.observed_at,c.pos,c.depth,c.url AS rurl,coalesce(c.own_urls,0) AS own_urls,
        b.bday,b.bprofile,b.bat,b.bpos,b.bdepth,b.burl,
        CASE WHEN c.keyword_id IS NOT NULL THEN data.rank_status(c.pos,c.depth,b.bpos,b.bdepth,b.bday IS NOT NULL) END
          AS status,
        CASE WHEN m.keyword_id IS NOT NULL THEN 'measuring' WHEN c.keyword_id IS NOT NULL THEN 'measured' ELSE 'never' END
          AS measurement,
        CASE WHEN c.pos IS NOT NULL AND b.bpos IS NOT NULL THEN b.bpos-c.pos END AS change,
        ${byVolume ? sql`v.volume` : sql`NULL::bigint`} AS volume,
        ${byCpc ? sql`pr.cpc_minor` : sql`NULL::integer`} AS cpc_minor
      FROM kw LEFT JOIN cur c ON c.keyword_id=kw.id
      JOIN data.keyword k ON k.workspace_id=${s.site} AND k.id=kw.id
      LEFT JOIN ${baselineName(q.baseline)} b ON b.keyword_id=kw.id
      LEFT JOIN measuring m ON m.keyword_id=kw.id
      ${byVolume ? sql`LEFT JOIN vol v ON v.keyword_id=kw.id` : sql``}
      ${byCpc ? sql`LEFT JOIN price pr ON pr.keyword_id=kw.id` : sql``}
      WHERE kw.tracked OR c.keyword_id IS NOT NULL
    ), r AS MATERIALIZED (SELECT r.*,${flagSql} AS flags FROM r0 r)
    SELECT r.* FROM r WHERE ${sql.join(where, sql` AND `)}`
}
// Page rows with the stored details of the current point.
function detailed(rows: SQL, s: Scope) {
  return sql`SELECT r.*,p.url,p.ai,p.snippet,p.local,p.serp FROM (${rows}) r
    LEFT JOIN data.rank_point p ON p.workspace_id=${s.site} AND p.keyword_id=r.id AND p.day=r.day
      AND p.profile=r.profile`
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

// The ten largest changes of each kind and the count of every status.
export async function movers(tx: Tx, s: Scope, q: RowsInput) {
  const top = sql`SELECT * FROM (
      SELECT a.*,row_number() OVER (PARTITION BY a.status ORDER BY
        CASE a.status WHEN 'up' THEN -a.change WHEN 'down' THEN a.change WHEN 'new' THEN a.pos ELSE a.bpos END,
        a.normalized,a.id) AS rn
      FROM all_rows a WHERE a.status IN ('up','down','new','lost')) t WHERE t.rn<=10`
  const result = await tx.execute(sql`WITH all_rows AS MATERIALIZED (${rowsSql(s, q)})
    SELECT (SELECT jsonb_object_agg(status,cnt) FROM (SELECT status,count(*) AS cnt FROM all_rows WHERE status IS NOT NULL GROUP BY status) c)
        AS counts,
      (SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.status,d.rn),'[]') FROM (${detailed(top, s)}) d) AS rows`)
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

// The newest known search volume per keyword: metrics readings and the keyword
// research data of the website in the keyword's market and language.
function volumeSql(s: Scope, ids: string[] | null) {
  const only = ids ? sql`${sql.param(ids)}::uuid[]` : sql`NULL::uuid[]`
  return sql`SELECT DISTINCT ON (keyword_id) keyword_id,volume FROM (
      SELECT keyword_id,(value->>'volume')::bigint AS volume,observed_at AS at
      FROM data.keyword_metrics(${s.site},${only}) WHERE jsonb_typeof(value->'volume')='number'
      UNION ALL
      SELECT k.id,d.volume,d.measured_at FROM data.keyword k JOIN data.discovery_metric d
        ON d.workspace_id=k.workspace_id AND d.market=k.market AND d.language=k.language
        AND d.key=data.rank_fold(k.normalized)
      WHERE k.workspace_id=${s.site} AND d.volume IS NOT NULL
        ${ids ? sql`AND k.id=ANY(${only})` : sql``}) v
    ORDER BY keyword_id,at DESC`
}
// The newest known cost per click per keyword, from the same sources as the volume.
function cpcSql(s: Scope, ids: string[] | null) {
  const only = ids ? sql`${sql.param(ids)}::uuid[]` : sql`NULL::uuid[]`
  return sql`SELECT DISTINCT ON (keyword_id) keyword_id,cpc_minor,cpc_currency FROM (
      SELECT keyword_id,(value#>>'{cpc,minor}')::integer AS cpc_minor,value#>>'{cpc,currency}' AS cpc_currency,
        observed_at AS at
      FROM data.keyword_metrics(${s.site},${only}) WHERE jsonb_typeof(value#>'{cpc,minor}')='number'
      UNION ALL
      SELECT k.id,d.cpc_minor,d.cpc_currency,d.measured_at FROM data.keyword k JOIN data.discovery_metric d
        ON d.workspace_id=k.workspace_id AND d.market=k.market AND d.language=k.language
        AND d.key=data.rank_fold(k.normalized)
      WHERE k.workspace_id=${s.site} AND d.cpc_minor IS NOT NULL AND d.cpc_currency IS NOT NULL
        ${ids ? sql`AND k.id=ANY(${only})` : sql``}) v
    ORDER BY keyword_id,at DESC`
}
export async function prices(tx: Tx, s: Scope, ids: string[]) {
  if (!ids.length) return new Map<string, { minor: number; currency: string }>()
  const result = await tx.execute(cpcSql(s, ids))
  const rows = z
    .array(z.object({ keyword_id: z.uuid(), cpc_minor: n, cpc_currency: z.string().length(3) }))
    .parse(result.rows)
  return new Map(rows.map((r) => [r.keyword_id, { minor: r.cpc_minor, currency: r.cpc_currency }]))
}

export async function volumes(tx: Tx, s: Scope, ids: string[]) {
  if (!ids.length) return new Map<string, number>()
  const result = await tx.execute(volumeSql(s, ids))
  const rows = z
    .array(z.object({ keyword_id: z.uuid(), volume: z.coerce.number().int().min(0).nullable() }))
    .parse(result.rows)
  return new Map(rows.flatMap((r) => (r.volume === null ? [] : [[r.keyword_id, r.volume] as const])))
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

export const ownHost = (domain: string) => domain.toLowerCase().replace(/^www\./, '')
export const ownSql = (s: Scope, column: SQL) => sql`data.rank_is_own(${column},${ownHost(s.domain)})`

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
        profile: z.string(),
        top10: z.array(z.object({ position: n, host: z.string(), url: z.string(), own: z.boolean() })),
      }),
    )
    .parse(
      (
        await tx.execute(sql`SELECT p.*,coalesce((SELECT jsonb_agg(jsonb_build_object('position',h.organic,
              'host',h.host,'url',h.url,'own',${ownSql(s, sql`h.host`)}) ORDER BY h.organic)
            FROM data.rank_hit h WHERE h.workspace_id=${s.site} AND h.keyword_id=${id} AND h.day=p.day
              AND h.profile=p.profile AND h.organic<=10),'[]') AS top10
          FROM (SELECT DISTINCT ON (p.day) p.day,p.observed_at,p."position" AS pos,p.depth,p.url,p.ai,
            p.snippet,p.local,p.results,p.profile FROM data.rank_point p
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
          sql`SELECT host FROM data.rank_competitor WHERE workspace_id=${s.site} ORDER BY host`,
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
                AND NOT h.host=ANY(${sql.param(fixed)}::text[])
              GROUP BY host ORDER BY min(h.organic) LIMIT 5`)
          ).rows,
        )
        .map((r) => r.host)
    : []
  const hosts = [...fixed, ...leaders]
  const series = hosts.length
    ? z.array(z.object({ host: z.string(), day: n, pos: n })).parse(
        (
          await tx.execute(sql`SELECT h.host,h.day,min(h.organic) AS pos FROM data.rank_hit h
              WHERE h.workspace_id=${s.site} AND h.keyword_id=${id} AND h.day BETWEEN ${w.from} AND ${w.to}
                AND h.host=ANY(${sql.param(hosts)}::text[]) AND h.organic IS NOT NULL
              GROUP BY h.host,h.day`)
        ).rows,
      )
    : []
  const own = z.array(z.object({ day: n, url: z.string(), pos: n })).parse(
    (
      await tx.execute(sql`SELECT h.day,h.url,min(h.organic) AS pos FROM data.rank_hit h
          WHERE h.workspace_id=${s.site} AND h.keyword_id=${id} AND h.day BETWEEN ${w.from} AND ${w.to}
            AND h.organic IS NOT NULL AND ${ownSql(s, sql`h.host`)}
          GROUP BY h.day,h.url`)
    ).rows,
  )
  return { points, fixed, leaders, series, own }
}

const CompetitorStats = z.object({
  host: z.string(),
  keywords: n,
  shared: n,
  top3: n,
  top10: n,
  position_sum: n,
  ctr: n,
  vctr: n,
})
// The state the weighting decision reads: measured keywords on the last day,
// those with a volume and their volume sum.
const Coverage = { measured: n, known: n, vsum: n }
// Hosts of the latest stored result list of every matching keyword in the
// period, computed from the results. Used for list, tracking and search
// filters, which the host sums do not cover.
export async function competitors(
  tx: Tx,
  s: Scope,
  period: Period,
  filter: RankingFilter,
  limit: number,
) {
  const w = span(period)
  const result = await tx.execute(sql`WITH ${keywordCte(s, filter)},
      ${stateCtes('cur', s, w.to)},
    every_hit AS MATERIALIZED (
      SELECT h.host,h.keyword_id,h.organic,c.pos AS own,c.volume FROM cur c JOIN data.rank_hit h
        ON h.workspace_id=${s.site} AND h.keyword_id=c.keyword_id AND h.day=c.day AND h.profile=c.profile
      WHERE h.organic IS NOT NULL
    ), sampled AS MATERIALIZED (
      SELECT c.* FROM cur c WHERE c.keyword_id IN (SELECT keyword_id FROM every_hit)
    ), hits AS MATERIALIZED (
      SELECT host,keyword_id,min(organic) AS pos,bool_or(own IS NOT NULL) AS own_ranked,max(volume) AS volume
      FROM every_hit
      WHERE NOT ${ownSql(s, sql`host`)}
      GROUP BY host,keyword_id
    ), fixed AS (
      SELECT host FROM data.rank_competitor WHERE workspace_id=${s.site}
    ), stats AS (
      SELECT host,count(*) AS keywords,count(*) FILTER (WHERE own_ranked) AS shared,
        count(*) FILTER (WHERE pos<=3) AS top3,count(*) FILTER (WHERE pos<=10) AS top10,
        sum(pos) AS position_sum,sum(data.rank_ctr(pos)) AS ctr,
        coalesce(sum(volume::bigint*data.rank_ctr(pos)),0) AS vctr
      FROM hits GROUP BY host
    )
    SELECT (SELECT count(*) FROM sampled) AS sample,
      (SELECT count(*) FROM cur) AS measured,(SELECT count(volume) FROM cur) AS known,
      (SELECT coalesce(sum(volume),0) FROM cur) AS vsum,
      (SELECT jsonb_build_object('keywords',count(pos),'top3',count(*) FILTER (WHERE pos<=3),
        'top10',count(*) FILTER (WHERE pos<=10),'position_sum',coalesce(sum(pos),0),
        'ctr',coalesce(sum(data.rank_ctr(pos)),0),'vctr',coalesce(sum(volume::bigint*data.rank_ctr(pos)),0),
        'shared',0,'host','') FROM sampled) AS own,
      (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM (
        SELECT * FROM stats ORDER BY ctr DESC,keywords DESC,host LIMIT ${limit}) t) AS top,
      (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM (
        SELECT f.host,coalesce(st.keywords,0) AS keywords,coalesce(st.shared,0) AS shared,
          coalesce(st.top3,0) AS top3,coalesce(st.top10,0) AS top10,coalesce(st.position_sum,0) AS position_sum,
          coalesce(st.ctr,0) AS ctr,coalesce(st.vctr,0) AS vctr
        FROM fixed f LEFT JOIN stats st ON st.host=f.host) t) AS fixed`)
  return z
    .object({
      sample: n,
      ...Coverage,
      own: CompetitorStats,
      top: z.array(CompetitorStats),
      fixed: z.array(CompetitorStats),
    })
    .parse(result.rows[0])
}

// Host sums serve segment filters. Topics, lists, tracking and search read the results.
export function hostSums(filter: RankingFilter) {
  return segmentOnly(filter) && filter.topic === undefined
}
// The host sums a reader uses: its supplier profile when the website has sums
// for it, else the sums from manual points.
const hostView = (s: Scope) => sql`(SELECT coalesce(max(v.profile),'') FROM data.rank_host_day v
  WHERE v.workspace_id=${s.site} AND v.profile<>'')`

// Competitor totals as of the last day of the period: the newest result list
// of every keyword (docs/rankings-read.md, "State of a day"). keywords is the
// number of measured keywords, listed those with a stored result list.
export async function competitorSums(
  tx: Tx,
  s: Scope,
  period: Period,
  filter: RankingFilter,
  limit: number,
) {
  const w = span(period)
  const own = ownHost(s.domain)
  const result = await tx.execute(sql`WITH
    snap AS MATERIALIZED (SELECT max(h.day) AS day FROM data.rank_host_day h
      WHERE h.workspace_id=${s.site} AND h.day<=${w.to}),
    hd AS MATERIALIZED (
      SELECT h.host,sum(h.keywords) AS keywords,sum(h.shared) AS shared,sum(h.top3) AS top3,sum(h.top10) AS top10,
        sum(h.position_sum) AS position_sum,sum(h.ctr_sum) AS ctr,sum(h.volume_ctr_sum) AS vctr
      FROM data.rank_host_day h JOIN snap ON h.day=snap.day
      WHERE ${segmentWhere(s, filter, 'h', false)} AND h.profile=${hostView(s)}
      GROUP BY h.host
    ), st AS (
      SELECT coalesce(sum(d.measured),0) AS keywords,coalesce(sum(d.listed),0) AS listed,
        coalesce(sum(d.volume_known),0) AS known,coalesce(sum(d.volume_sum),0) AS vsum FROM data.rank_step d
      WHERE ${segmentWhere(s, filter, 'd', false)} AND d.day<=${w.to}
    ), fixed AS (SELECT host FROM data.rank_competitor WHERE workspace_id=${s.site})
    SELECT (SELECT listed FROM st) AS listed,(SELECT keywords FROM st) AS keywords,
      (SELECT keywords FROM st) AS measured,(SELECT known FROM st) AS known,(SELECT vsum FROM st) AS vsum,
      (SELECT to_jsonb(t) FROM (SELECT ${own}::text AS host,coalesce(keywords,0) AS keywords,0 AS shared,
          coalesce(top3,0) AS top3,coalesce(top10,0) AS top10,coalesce(position_sum,0) AS position_sum,
          coalesce(ctr,0) AS ctr,coalesce(vctr,0) AS vctr
        FROM (SELECT 1) one LEFT JOIN hd ON hd.host=${own}::text) t) AS own,
      (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM (
        SELECT * FROM hd WHERE host<>${own}::text AND host NOT IN (SELECT host FROM fixed)
        ORDER BY ctr DESC,keywords DESC,host LIMIT ${limit}) t) AS top,
      (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM (
        SELECT f.host,coalesce(st.keywords,0) AS keywords,coalesce(st.shared,0) AS shared,
          coalesce(st.top3,0) AS top3,coalesce(st.top10,0) AS top10,coalesce(st.position_sum,0) AS position_sum,
          coalesce(st.ctr,0) AS ctr,coalesce(st.vctr,0) AS vctr
        FROM fixed f LEFT JOIN hd st ON st.host=f.host ORDER BY f.host) t) AS fixed,
      (SELECT count(*) FROM data.rank_dirty x WHERE x.workspace_id=${s.site} AND x.day<=${w.to}) AS pending`)
  return z
    .object({
      listed: n,
      keywords: n,
      ...Coverage,
      own: CompetitorStats,
      top: z.array(CompetitorStats),
      fixed: z.array(CompetitorStats),
      pending: n,
    })
    .parse(result.rows[0])
}

const HostDayRow = z.object({
  host: z.string(),
  day: n,
  keywords: n,
  top10: n,
  position_sum: n,
  ctr: n,
  vctr: n,
})
// The state of the given hosts on every day of the period and the daily
// sample (keywords with a stored result list). Host sums serve segment
// filters, other filters read the results of the filtered keywords.
export async function competitorDays(
  tx: Tx,
  s: Scope,
  period: Period,
  filter: RankingFilter,
  hosts: string[],
) {
  const w = span(period)
  const own = ownHost(s.domain)
  const days = sql`generate_series(${w.from}::integer,${w.to}::integer) g(d)`
  const Result = z.object({
    hosts: z.array(HostDayRow),
    sample: z.array(z.object({ day: n, listed: n, ...Coverage })),
  })
  if (hostSums(filter)) {
    const result = await tx.execute(sql`WITH
      snaps AS MATERIALIZED (
        SELECT g.d,(SELECT max(h.day) FROM data.rank_host_day h WHERE h.workspace_id=${s.site} AND h.day<=g.d) AS sd
        FROM ${days}
      ), listed AS (
        SELECT day,sum(sum(d.listed)) OVER w AS listed,sum(sum(d.measured)) OVER w AS measured,
          sum(sum(d.volume_known)) OVER w AS known,sum(sum(d.volume_sum)) OVER w AS vsum FROM data.rank_step d
        WHERE ${segmentWhere(s, filter, 'd', false)} AND d.day<=${w.to} GROUP BY day WINDOW w AS (ORDER BY day)
      )
      SELECT
      (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM (
        SELECT h.host,x.d AS day,sum(h.keywords) AS keywords,sum(h.top10) AS top10,sum(h.position_sum) AS position_sum,
          sum(h.ctr_sum) AS ctr,sum(h.volume_ctr_sum) AS vctr FROM snaps x JOIN data.rank_host_day h ON h.workspace_id=${s.site} AND h.day=x.sd
        WHERE ${segmentWhere(s, filter, 'h', false)} AND h.profile=${hostView(s)}
          AND h.host=ANY(${sql.param(hosts)}::text[]) GROUP BY h.host,x.d) t) AS hosts,
      (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM (
        SELECT g.d AS day,x.listed,x.measured,x.known,x.vsum FROM ${days}
        CROSS JOIN LATERAL (SELECT l.* FROM listed l WHERE l.day<=g.d ORDER BY l.day DESC LIMIT 1) x
        WHERE x.measured>0) t) AS sample`)
    return { source: 'hostSums' as const, ...Result.parse(result.rows[0]) }
  }
  // Each newest result list counts from its day until the next measurement
  // of its keyword: added on its day, removed on the next.
  const result = await tx.execute(sql`WITH ${keywordCte(s, filter)},
    first AS (
      SELECT x.* FROM kw CROSS JOIN LATERAL (
        SELECT p.keyword_id,p.day,p.profile,p.results,p.volume FROM data.rank_point p
        WHERE p.workspace_id=kw.workspace_id AND p.keyword_id=kw.id AND p.day<${w.from}
        ORDER BY p.day DESC,p.observed_at DESC,p.profile DESC LIMIT 1) x
    ), inside AS (
      SELECT DISTINCT ON (p.keyword_id,p.day) p.keyword_id,p.day,p.profile,p.results,p.volume
      FROM kw JOIN data.rank_point p ON p.workspace_id=kw.workspace_id AND p.keyword_id=kw.id
        AND p.day BETWEEN ${w.from} AND ${w.to}
      ORDER BY p.keyword_id,p.day,p.observed_at DESC,p.profile DESC
    ), eff AS MATERIALIZED (
      SELECT e.*,lead(e.day) OVER (PARTITION BY e.keyword_id ORDER BY e.day) AS n_day
      FROM (SELECT * FROM first UNION ALL SELECT * FROM inside) e
    ), best AS MATERIALIZED (
      SELECT * FROM (
        SELECT e.keyword_id,e.day,e.n_day,e.volume,CASE WHEN ${ownSql(s, sql`h.host`)} THEN ${own}::text ELSE h.host END AS host,
          min(h.organic) AS pos
        FROM eff e JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.keyword_id=e.keyword_id AND h.day=e.day
          AND h.profile=e.profile
        WHERE e.results>0 AND h.organic IS NOT NULL GROUP BY 1,2,3,4,5) b
      WHERE b.host=ANY(${sql.param(hosts)}::text[])
    ), moves AS (
      SELECT host,day,1 AS k,CASE WHEN pos<=10 THEN 1 ELSE 0 END AS t,pos AS p,data.rank_ctr(pos) AS c,
        coalesce(volume,0)::bigint*data.rank_ctr(pos) AS v FROM best
      UNION ALL
      SELECT host,n_day,-1,CASE WHEN pos<=10 THEN -1 ELSE 0 END,-pos,-data.rank_ctr(pos),
        -coalesce(volume,0)::bigint*data.rank_ctr(pos) FROM best
      WHERE n_day IS NOT NULL
    ), host_state AS (
      SELECT host,day,sum(sum(k)) OVER h AS keywords,sum(sum(t)) OVER h AS top10,sum(sum(p)) OVER h AS position_sum,
        sum(sum(c)) OVER h AS ctr,sum(sum(v)) OVER h AS vctr
      FROM moves GROUP BY host,day WINDOW h AS (PARTITION BY host ORDER BY day)
    ), sample_state AS (
      SELECT day,sum(sum(l)) OVER w AS listed,sum(sum(k)) OVER w AS measured,sum(sum(kv)) OVER w AS known,
        sum(sum(vs)) OVER w AS vsum FROM (
        SELECT day,CASE WHEN results>0 THEN 1 ELSE 0 END AS l,1 AS k,CASE WHEN volume IS NULL THEN 0 ELSE 1 END AS kv,
          coalesce(volume,0)::bigint AS vs FROM eff
        UNION ALL SELECT n_day,CASE WHEN results>0 THEN -1 ELSE 0 END,-1,CASE WHEN volume IS NULL THEN 0 ELSE -1 END,
          -coalesce(volume,0)::bigint FROM eff WHERE n_day IS NOT NULL) m GROUP BY day WINDOW w AS (ORDER BY day)
    )
    SELECT (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM (
        SELECT x.host,g.d AS day,x.keywords,x.top10,x.position_sum,x.ctr,x.vctr
        FROM ${days} CROSS JOIN (SELECT DISTINCT host FROM host_state) hh
        CROSS JOIN LATERAL (SELECT * FROM host_state st WHERE st.host=hh.host AND st.day<=g.d
          ORDER BY st.day DESC LIMIT 1) x
        WHERE x.keywords>0) t) AS hosts,
      (SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM (
        SELECT g.d AS day,x.listed,x.measured,x.known,x.vsum FROM ${days}
        CROSS JOIN LATERAL (SELECT st.* FROM sample_state st WHERE st.day<=g.d ORDER BY st.day DESC LIMIT 1) x
        WHERE x.measured>0) t) AS sample`)
  return { source: 'points' as const, ...Result.parse(result.rows[0]) }
}

export async function pendingDays(tx: Tx, s: Scope, period: Period) {
  const w = span(period)
  const result = await tx.execute(sql`SELECT count(*) AS n FROM data.rank_dirty x
    WHERE x.workspace_id=${s.site} AND x.day<=${w.to}`)
  return n.parse(result.rows[0]?.n)
}

const Fixed = z.object({
  host: z.string(),
  label: z.string().nullable(),
  created_at: z.coerce.number().int(),
})
export async function fixedCompetitors(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT host,label,created_at FROM data.rank_competitor
    WHERE workspace_id=${s.site} ORDER BY host`)
  return z.array(Fixed).parse(result.rows)
}

// Inserts or relabels. Returns 'limit' at the competitor limit for a new host.
export async function addCompetitor(
  tx: Tx,
  s: Scope,
  host: string,
  label: string | null,
  limit: number,
): Promise<'ok' | 'limit'> {
  const updated = await tx.execute(sql`UPDATE data.rank_competitor SET label=${label}
    WHERE workspace_id=${s.site} AND host=${host} RETURNING host`)
  if (updated.rows.length) return 'ok'
  const count = n.parse(
    (await tx.execute(sql`SELECT count(*) AS n FROM data.rank_competitor WHERE workspace_id=${s.site}`))
      .rows[0]?.n,
  )
  if (count >= limit) return 'limit'
  await tx.execute(sql`INSERT INTO data.rank_competitor(workspace_id,host,label,created_at,created_by)
    VALUES (${s.site},${host},${label},${Date.now()},${s.actor})`)
  return 'ok'
}

export async function removeCompetitor(tx: Tx, s: Scope, host: string) {
  const result = await tx.execute(sql`DELETE FROM data.rank_competitor
    WHERE workspace_id=${s.site} AND host=${host} RETURNING host`)
  return result.rows.length > 0
}

// Keywords of a finished ranking order whose result did not arrive, with the
// order depth. Undefined for anything but a finished ranking order of the website.
export async function orderMissing(tx: Tx, s: Scope, order: string) {
  const result = await tx.execute(sql`SELECT data.rank_order_missing(${s.site},${order}) AS missing`)
  return z
    .object({ depth: z.union([z.literal(10), z.literal(100)]), ids: z.array(z.uuid()) })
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

export type { RankStatus }
