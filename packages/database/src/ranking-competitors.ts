import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Period, RankingFilter } from '@crawlfoundry/contracts/rankings'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import * as pool from './competitors.ts'
import { fixedHosts, hitNames, hostMap } from './ranking-hosts.ts'
import {
  n,
  span,
  keywordCte,
  stateCtes,
  segmentOnly,
  ownHost,
  segmentWhere,
} from './ranking-selection.ts'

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
    ), ${hostMap(s, sql`SELECT DISTINCT host FROM every_hit`, fixedHosts(s), true)},
    sampled AS MATERIALIZED (
      SELECT c.* FROM cur c WHERE c.keyword_id IN (SELECT keyword_id FROM every_hit)
    ), hits AS MATERIALIZED (
      SELECT m.host,keyword_id,min(organic) AS pos,bool_or(own IS NOT NULL) AS own_ranked,max(volume) AS volume
      FROM every_hit h JOIN mapped m ON m.actual=h.host AND NOT m.mine
      GROUP BY m.host,keyword_id
    ), fixed AS (
      SELECT host FROM data.competitor WHERE workspace_id=${s.site} AND state='confirmed'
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
    ), fixed AS (SELECT host FROM data.competitor WHERE workspace_id=${s.site} AND state='confirmed')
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
    ), ${hostMap(s, hitNames(s, sql`(SELECT keyword_id AS id,day,profile FROM eff)`), fixedHosts(s), true)},
    best AS MATERIALIZED (
      SELECT e.keyword_id,e.day,e.n_day,e.volume,m.host,min(h.organic) AS pos
      FROM eff e JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.keyword_id=e.keyword_id AND h.day=e.day
        AND h.profile=e.profile
      JOIN mapped m ON m.actual=h.host AND m.host=ANY(${sql.param(hosts)}::text[])
      WHERE e.results>0 AND h.organic IS NOT NULL GROUP BY 1,2,3,4,5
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

// Fixed competitors are the confirmed hosts of the competitor pool (competitors.ts).
export async function fixedCompetitors(tx: Tx, s: Scope) {
  return (await pool.confirmed(tx, s)).map((row) => ({
    host: row.host,
    label: row.label,
    created_at: row.confirmed_at ?? row.created_at,
  }))
}

// Confirms or relabels. Returns 'limit' at the competitor limit for a new host.
export function addCompetitor(tx: Tx, s: Scope, host: string, label: string | null, limit: number) {
  return pool.change(tx, s, host, 'confirmed', 'tracking', label, limit)
}

export async function removeCompetitor(tx: Tx, s: Scope, host: string) {
  await pool.hold(tx, s)
  if ((await pool.entry(tx, s, host, true))?.state !== 'confirmed') return false
  return pool.remove(tx, s, host)
}
