import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { BulkFilter, KeywordId, SerpType } from '@crawlfoundry/contracts/keywords'

import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { hitsOf, newestPages, selected, term, type Paged } from './keyword-insights.ts'
import { resultReadings } from './keyword-library.ts'
import { ownSql } from './ranking-selection.ts'

// Stored result pages of the saved keywords, the last one of each UTC day
// (data.rank_point). Places stay longer than the pages behind them (data.rank_hit).

const at = z.coerce.number()
export const Listed = z.object({
  // Keywords of the selection, and those of them with a measurement.
  keywords: z.int(),
  total: z.int(),
  rows: z.array(
    z.object({
      id: z.string(),
      phrase: z.string(),
      volume: z.int().nullable(),
      at,
      depth: z.int(),
      position: z.int().nullable(),
      url: z.string().nullable(),
      types: z.array(z.string()),
      unknown: z.array(z.int()).optional(),
    }),
  ),
})
export async function list(
  tx: Tx,
  s: Scope,
  q: Paged & { filter: BulkFilter; type?: SerpType | undefined },
) {
  const base = await selected(tx, s, q.filter, term)
  const { rows } = await tx.execute(sql`${base},${newestPages(s)},
    found AS MATERIALIZED (SELECT DISTINCT ON (sel.id) sel.id,sel.phrase,sel.normalized,sel.v AS volume,
        p.at,p.depth,p.position,p.url,p.types,p.unknown
      FROM sel JOIN (
        SELECT r.keyword_id,r.observed_at AS at,r.depth,r.position,nullif(r.landing,'') AS url,
          ARRAY(SELECT jsonb_array_elements_text(r.value->'types')) AS types,r.value->'unknown' AS unknown
        FROM ${resultReadings(s)} r WHERE r.value ? 'unknown'
        UNION ALL
        SELECT p.keyword_id,p.observed_at,p.depth,p.position,nullif(p.url,''),
          ARRAY(SELECT n.name FROM unnest(data.rank_serp_names()) WITH ORDINALITY n(name,i)
            WHERE (p.serp>>(n.i-1)::int)&1=1 ORDER BY n.i),NULL
        FROM page JOIN data.rank_point p ON p.workspace_id=${s.site}
          AND p.keyword_id=page.keyword_id AND p.day=page.day AND p.profile=page.profile
      ) p ON p.keyword_id=sel.id ORDER BY sel.id,p.at DESC,p.unknown NULLS LAST),
    hit AS (SELECT * FROM found WHERE ${q.type ?? null}::text IS NULL OR ${q.type ?? null}::text=ANY(types))
    SELECT (SELECT count(*)::int FROM sel) AS keywords,(SELECT count(*)::int FROM hit) AS total,
      (SELECT coalesce(jsonb_agg(to_jsonb(x)-'normalized'-CASE WHEN x.unknown IS NULL THEN 'unknown' ELSE '' END ORDER BY x.volume DESC NULLS LAST,x.normalized,x.id),'[]') FROM (
        SELECT * FROM hit ORDER BY volume DESC NULLS LAST,normalized,id LIMIT ${q.limit} OFFSET ${q.offset}) x) AS rows`)
  return Listed.parse(rows[0])
}

export const Day = z.object({
  at,
  depth: z.int(),
  position: z.int().nullable(),
  url: z.string().nullable(),
  unknown: z.array(z.int()).optional(),
  // Empty once the page behind the place is deleted. No url: only the host may be named.
  hits: z.array(z.object({ url: z.string().nullable(), host: z.string(), position: z.int() })),
})
export type Day = z.infer<typeof Day>
// Newest first. top: how many organic results of each page.
export async function days(
  tx: Tx,
  s: Scope,
  id: KeywordId,
  q: { from?: number | undefined; until?: number | undefined; limit: number; top: number },
) {
  const { rows } = await tx.execute(sql`WITH point AS (SELECT DISTINCT ON (p.day) p.* FROM (
        SELECT day,profile,observed_at,depth,position,nullif(url,'') AS url,NULL::jsonb AS reading
        FROM data.rank_point WHERE workspace_id=${s.site} AND keyword_id=${id}
        UNION ALL
        SELECT (observed_at/86400000)::int,profile,observed_at,depth,position,nullif(landing,''),value
        FROM ${resultReadings(s)} r WHERE keyword_id=${id} AND value ? 'unknown'
      ) p WHERE p.observed_at>=${q.from ?? 0} AND p.observed_at<${q.until ?? Number.MAX_SAFE_INTEGER}
      ORDER BY p.day DESC,p.observed_at DESC,p.profile DESC,(p.reading IS NOT NULL) DESC LIMIT ${q.limit})
    SELECT observed_at AS at,depth,position,url,coalesce(reading->'unknown','[]'::jsonb) AS unknown,
      CASE WHEN reading IS NOT NULL THEN (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'host',data.rank_host(e->>'url'),'url',CASE WHEN NOT e ? 'cut' THEN e->>'url' END,
        'position',e->'organic') ORDER BY (e->>'organic')::int),'[]')
        FROM jsonb_array_elements(reading->'results') e WHERE (e->>'organic')::int<=${q.top})
      ELSE (SELECT coalesce(jsonb_agg(jsonb_build_object('host',h.host,
        'url',CASE WHEN h.cut THEN NULL ELSE h.url END,'position',h.organic) ORDER BY h.organic),'[]') FROM data.rank_hit h
      WHERE h.workspace_id=${s.site} AND h.keyword_id=${id} AND h.day=point.day AND h.profile=point.profile
        AND h.organic<=${q.top}) END AS hits
    FROM point ORDER BY day DESC`)
  return z.array(Day).parse(rows)
}

export const Rivals = z.object({
  // Keywords with a stored page, and the newest of these pages.
  pages: z.int(),
  keywords: z.int(),
  at: at.nullable(),
  total: z.int(),
  rows: z.array(
    z.object({
      host: z.string(),
      own: z.boolean(),
      keywords: z.int(),
      top3: z.int(),
      average: z.number(),
      // Estimated visits a month from the first ten places of keywords with a known volume.
      clicks: z.int().nullable(),
    }),
  ),
})
// Who stands among the first ten results of a selection, each host once per keyword.
export async function rivals(tx: Tx, s: Scope, q: Paged & { filter: BulkFilter }) {
  const base = await selected(tx, s, q.filter, term)
  const { rows } = await tx.execute(sql`${base},${newestPages(s)},
    best AS MATERIALIZED (SELECT h.host,sel.id,min(h.organic) AS place,max(sel.v) AS v FROM sel JOIN page ON page.keyword_id=sel.id
      JOIN ${hitsOf(s, 'page', true)} AND h.organic<=10 GROUP BY h.host,sel.id),
    host AS MATERIALIZED (SELECT host,${ownSql(s, sql`host`)} AS own,count(*)::int AS keywords,
        (count(*) FILTER (WHERE place<=3))::int AS top3,round(avg(place),1)::float AS average,
        round(sum(v*data.rank_ctr(place::int)/10000.0))::int AS clicks FROM best GROUP BY host)
    SELECT (SELECT count(DISTINCT id)::int FROM best) AS pages,(SELECT count(*)::int FROM sel) AS keywords,
      (SELECT max(sel.at) FROM sel JOIN page ON page.keyword_id=sel.id) AS at,(SELECT count(*)::int FROM host) AS total,
      (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.keywords DESC,x.top3 DESC,x.average,x.host),'[]') FROM (
        SELECT * FROM host ORDER BY keywords DESC,top3 DESC,average,host LIMIT ${q.limit} OFFSET ${q.offset}) x) AS rows`)
  return Rivals.parse(rows[0])
}
