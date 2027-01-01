import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { normalize } from '@crawlfoundry/contracts/keywords'
import type { Baseline, Period, RankingFilter } from '@crawlfoundry/contracts/rankings'
import type { Scope } from './access.ts'
import { knownMetrics } from './supplied-metrics.ts'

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
  const { ids, list, tag, tracked, search, intent } = filter
  return [ids, list, tag, tracked, search, intent].every((value) => value === undefined)
}

export function keywordWhere(s: Scope, filter: RankingFilter) {
  const parts: SQL[] = [sql`k.workspace_id=${s.site}`]
  if (filter.device) parts.push(sql`k.device=${filter.device}`)
  if (filter.market) parts.push(sql`k.market=${filter.market}`)
  if (filter.language) parts.push(sql`k.language=${filter.language}`)
  if (filter.location !== undefined) parts.push(sql`k.location=${filter.location ?? ''}`)
  if (filter.ids) parts.push(sql`k.id=ANY(${sql.param(filter.ids)}::uuid[])`)
  if (filter.list) parts.push(sql`${filter.list}=ANY(k.lists)`)
  if (filter.tag) parts.push(sql`${filter.tag}=ANY(k.tags)`)
  if (filter.topic) parts.push(sql`k.topic=${filter.topic}`)
  if (filter.intent)
    parts.push(sql`k.id IN (SELECT m.keyword_id FROM (${knownMetrics(s, sql`NULL::uuid[]`)}) m
      WHERE m.value->>'intent'=${filter.intent})`)
  if (filter.tracked !== undefined) parts.push(sql`k.tracked=${filter.tracked}`)
  if (filter.search) parts.push(sql`strpos(k.normalized,${normalize(filter.search)})>0`)
  return sql.join(parts, sql` AND `)
}

// Segment and topic filters of a sums table under the given alias.
export function segmentWhere(s: Scope, filter: RankingFilter, alias: string, topic = true) {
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
export function baselineCtes(s: Scope, baseline: Baseline, from: number) {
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
// The newest held back measurement of every keyword, an undecided loss first. Only
// one that is newer than the shown point and inside the period matters (rowsSql).
export const doubtCte = (s: Scope, to: number) => sql`doubt AS MATERIALIZED (
    SELECT DISTINCT ON (d.keyword_id) d.keyword_id,d.state,d.observed_at,greatest(d.hits,1) AS hits,
      d.value->'searched' AS searched
    FROM data.rank_doubt d WHERE d.workspace_id=${s.site} AND d.state IN ('shallow','checking','open')
      AND d.observed_at<${(to + 1) * 86400000}
    ORDER BY d.keyword_id,(d.state='shallow'),d.observed_at DESC)`
export const joinDoubt = sql`LEFT JOIN doubt d ON d.keyword_id=c.keyword_id
  AND c.pos IS NOT NULL AND d.observed_at>c.observed_at`
export const undecided = sql`coalesce(d.state IN ('checking','open'),false)`
// A confirmed loss is compared with the position that was lost. Points stored
// before losses were held back can lie in between without a position.
export const lostCte = (s: Scope) => sql`lost AS MATERIALIZED (
    SELECT d.keyword_id,d.observed_at,d.before_position,d.before_at FROM data.rank_doubt d
    WHERE d.workspace_id=${s.site} AND d.state='confirmed')`
// The confirmed loss behind the current point c, with its earlier point b.
export const lossSql = sql`LEFT JOIN LATERAL (SELECT l.before_at,l.before_position FROM lost l
        WHERE l.keyword_id=c.keyword_id AND c.pos IS NULL AND b.bday IS NOT NULL AND l.observed_at>b.bat
          AND l.observed_at<=c.observed_at
        ORDER BY l.observed_at DESC LIMIT 1) z ON true`
// The confirming list can be shorter than the lost position. The loss still counts.
export const statusSql = sql`data.rank_status(c.pos,greatest(c.depth,z.before_position),
  coalesce(b.bpos,z.before_position),b.bdepth,b.bday IS NOT NULL)`
export const baselineName = (baseline: Baseline) => sql.raw(baseline === 'start' ? 'base' : 'baseline')
// The filtered keywords and their rank_latest rows. Without keyword filters
// every row of the website counts, so the join is skipped.
export const keywordCte = (s: Scope, filter: RankingFilter) => {
  const filtered = Object.values(filter).some((value) => value !== undefined)
  return sql`kw AS MATERIALIZED (SELECT k.id,k.workspace_id,k.tracked FROM data.keyword k WHERE ${keywordWhere(s, filter)}),
    lat_all AS MATERIALIZED (SELECT l.* FROM data.rank_latest l
      ${filtered ? sql`JOIN kw ON kw.workspace_id=l.workspace_id AND kw.id=l.keyword_id` : sql``}
      WHERE l.workspace_id=${s.site})`
}

export const stateSql = sql`jsonb_build_object(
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

export const n = z.coerce.number().int().min(0)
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
export const Counts = z.record(z.string(), n).nullable()

export const ownHost = (domain: string) => domain.toLowerCase().replace(/^www\./, '')
export const ownSql = (s: Scope, column: SQL) => sql`data.rank_is_own(${column},${ownHost(s.domain)})`
