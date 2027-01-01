import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { Result } from '@crawlfoundry/contracts/keywords'
import { RankingSort, type GroupBy, type Relation } from '@crawlfoundry/contracts/rankings'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { featureNames, fixedHosts, hitNames, hostMap } from './ranking-hosts.ts'
import { roomy } from './keyword-library.ts'
import { facetWhere, orderBy, ownSql, rowsSql, span, type RowsInput } from './rankings.ts'

// Data depth of the rankings read model (docs/rankings-read.md, "Data
// depth"). Every query starts from the rows of the keyword table under the
// same period, filters and column filters. Row security limits every table to
// the website of the request and its active data profile.

export type Selection = RowsInput & { sort: RankingSort; desc: boolean }
const n = z.coerce.number().int().min(0)
const num = z.coerce.number()
const int = z.coerce.number().int()
const bits = z.coerce.bigint().nullable()

// The matching rows of the keyword table as "sel". The table sort only
// decides which metrics join.
export function selected(s: Scope, q: Omit<RowsInput, 'sort'> & { sort?: unknown }, withVolume = false) {
  const { sort: raw, ...rest } = q
  const sort = RankingSort.safeParse(raw).data
  const rows: RowsInput & { withVolume: boolean } = { ...rest, withVolume, ...(sort && { sort }) }
  return sql`all_rows AS MATERIALIZED (${rowsSql(s, rows)}),
    sel AS MATERIALIZED (SELECT * FROM all_rows r WHERE ${facetWhere(rows)})`
}
const paged = (page: number, size: number) => sql`LIMIT ${size} OFFSET ${(page - 1) * size}`
// The stored point of a row.
const pointOf = (s: Scope, r: string) => {
  const a = sql.raw(r)
  return sql`p.workspace_id=${s.site} AND p.keyword_id=${a}.id AND p.day=${a}.day AND p.profile=${a}.profile`
}

// Stored changes between consecutive measurements (data.rank_shift) in a
// period, from the data view the request reads: the active profile where the
// keyword has its points, otherwise the manual one. Row security limits the
// views to these two.
const shifts = (s: Scope, from: number, to: number) => sql`(
    SELECT x.* FROM data.rank_shift x WHERE x.workspace_id=${s.site} AND x.day BETWEEN ${from} AND ${to}
      AND (x.view<>'' OR NOT EXISTS (SELECT FROM data.rank_latest l WHERE l.workspace_id=x.workspace_id
        AND l.keyword_id=x.keyword_id AND l.profile<>'')))`

// The measurement days of the website in a period: one index probe per day.
export async function measuredDays(tx: Tx, s: Scope, period: RowsInput['period']) {
  const w = span(period)
  const result = await tx.execute(sql`WITH RECURSIVE d(day) AS (
      SELECT min(p.day) FROM data.rank_point p WHERE p.workspace_id=${s.site} AND p.day BETWEEN ${w.from} AND ${w.to}
      UNION ALL
      SELECT (SELECT min(p.day) FROM data.rank_point p WHERE p.workspace_id=${s.site} AND p.day>d.day
        AND p.day<=${w.to}) FROM d WHERE d.day IS NOT NULL)
    SELECT day FROM d WHERE day IS NOT NULL ORDER BY day`)
  return z
    .array(z.object({ day: n }))
    .parse(result.rows)
    .map((r) => r.day)
}

const HeatRow = z.object({
  id: z.uuid(),
  phrase: z.string(),
  device: z.string(),
  location: z.string(),
})
// One page of table rows and their points inside the period.
export async function heatmap(tx: Tx, s: Scope, q: Selection & { page: number; pageSize: number }) {
  const w = span(q.period)
  const result = await tx.execute(sql`WITH ${selected(s, q)},
      page AS MATERIALIZED (SELECT r.id,r.phrase,r.device,r.location,
        row_number() OVER (ORDER BY ${orderBy(q.sort, q.desc)}) AS ord FROM sel r
        ORDER BY ord ${paged(q.page, q.pageSize)})
    SELECT (SELECT count(*) FROM sel) AS total,
      (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.ord),'[]') FROM page x) AS rows,
      (SELECT coalesce(jsonb_agg(jsonb_build_array(p.keyword_id,p.day,p."position",p.depth,p.url)
        ORDER BY p.keyword_id,p.day,p.observed_at,p.profile),'[]')
        FROM data.rank_point p WHERE p.workspace_id=${s.site} AND p.day BETWEEN ${w.from} AND ${w.to}
          AND p.keyword_id IN (SELECT id FROM page)) AS points,
      (SELECT coalesce(jsonb_agg(jsonb_build_array(x.id,b.url)),'[]') FROM page x CROSS JOIN LATERAL (
        SELECT p.url FROM data.rank_point p WHERE p.workspace_id=${s.site} AND p.keyword_id=x.id
          AND p.day<${w.from} AND p.url IS NOT NULL
        ORDER BY p.day DESC,p.observed_at DESC,p.profile DESC LIMIT 1) b) AS before`)
  return z
    .object({
      total: n,
      rows: z.array(HeatRow),
      points: z.array(z.tuple([z.uuid(), n, int.nullable(), n, z.string().nullable()])),
      // The newest ranking URL before the period per keyword of the page.
      before: z.array(z.tuple([z.uuid(), z.string()])),
    })
    .parse(result.rows[0])
}

// Measured rows with their position and volume.
export async function scatter(tx: Tx, s: Scope, q: RowsInput) {
  const result = await tx.execute(sql`WITH ${selected(s, q, true)}
    SELECT r.id,r.phrase,r.pos,r.depth,r.volume FROM sel r WHERE r.observed_at IS NOT NULL`)
  return z
    .array(
      z.object({
        id: z.uuid(),
        phrase: z.string(),
        pos: int.nullable(),
        depth: n,
        volume: n.nullable(),
      }),
    )
    .parse(result.rows)
}

// Directory of a URL to the given depth, with its host: host/a/ or host/a/b/.
const directory = (level: number) => sql`data.rank_host(r.rurl)||'/'||(
  SELECT CASE WHEN k>0 THEN array_to_string(segs[1:k],'/')||'/' ELSE '' END FROM (
    SELECT segs,least(${level},cardinality(segs)-CASE WHEN right(path,1)='/' THEN 0 ELSE 1 END) AS k FROM (
      SELECT path,array_remove(string_to_array(path,'/'),'') AS segs FROM (
        SELECT regexp_replace(split_part(split_part(r.rurl,'#',1),'?',1),'^[a-zA-Z][a-zA-Z0-9+.-]*://[^/]*','') AS path
      ) a) b) c)`
const groupName = (by: GroupBy, level: number): { name: SQL; from: SQL; where: SQL } => {
  if (by === 'page') return { name: sql`r.rurl`, from: sql`sel r`, where: sql`r.pos IS NOT NULL` }
  if (by === 'directory')
    return { name: directory(level), from: sql`sel r`, where: sql`r.pos IS NOT NULL` }
  if (by === 'topic')
    return { name: sql`r.topic`, from: sql`sel r`, where: sql`r.observed_at IS NOT NULL` }
  return {
    name: sql`l`,
    from: sql`sel r CROSS JOIN unnest(${by === 'tag' ? sql`r.tags` : sql`r.lists`}) l`,
    where: sql`r.observed_at IS NOT NULL`,
  }
}
const groupOrder = {
  keywords: 'keywords',
  position: 'average_position',
  change: 'change',
  volume: 'volume',
  traffic: 'vctr',
  name: 'name',
} as const
export const GroupRow = z.object({
  name: z.string().nullable(),
  keywords: n,
  pages: n,
  average_position: num.nullable(),
  change: num.nullable(),
  volume: n.nullable(),
  known: n,
  vctr: n,
  top3: n,
  top10: n,
  top20: n,
  top100: n,
  not_found: n,
  beyond: n,
  best_phrase: z.string().nullable(),
  best_position: int.nullable(),
  conflicts: n,
  rivals: z.array(z.tuple([z.string(), n])).nullable(),
  rival_total: n.nullable(),
})
export async function groups(
  tx: Tx,
  s: Scope,
  q: Omit<RowsInput, 'sort'> & {
    by: GroupBy
    level: number
    sort: keyof typeof groupOrder
    desc: boolean
    page: number
    pageSize: number
    conflicted?: boolean | undefined
  },
) {
  const g = groupName(q.by, q.level)
  // Pages only: the other own pages in the result lists of the keywords of a
  // page, counted by shared keywords.
  const rivals =
    q.by === 'page'
      ? sql`,
      rival AS MATERIALIZED (SELECT r.rurl AS name,data.rank_page(h.url) AS page,min(h.url) AS url,
          count(DISTINCT r.id) AS shared
        FROM sel r JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.keyword_id=r.id AND h.day=r.day
          AND h.profile=r.profile
        WHERE r.pos IS NOT NULL AND r.own_urls>1 AND h.organic IS NOT NULL AND NOT h.cut AND ${ownSql(s, sql`h.host`)}
          AND data.rank_page(h.url)<>data.rank_page(r.rurl)
        GROUP BY 1,2)`
      : sql``
  const rivalColumns =
    q.by === 'page'
      ? sql`(SELECT jsonb_agg(jsonb_build_array(v.url,v.shared) ORDER BY v.shared DESC,v.url) FROM (
          SELECT * FROM rival v WHERE v.name=g.name ORDER BY v.shared DESC,v.url LIMIT 5) v) AS rivals,
        (SELECT count(*) FROM rival v WHERE v.name=g.name) AS rival_total`
      : sql`NULL AS rivals,NULL AS rival_total`
  const way = sql.raw(q.desc ? 'DESC NULLS LAST' : 'ASC NULLS LAST')
  const result = await tx.execute(sql`WITH ${selected(s, q, true)},
      grouped AS MATERIALIZED (SELECT ${g.name} AS name,count(*) AS keywords,count(DISTINCT r.rurl) AS pages,
        round(avg(r.pos),1) AS average_position,round(avg(r.change),1) AS change,
        sum(r.volume) AS volume,count(r.volume) AS known,
        coalesce(sum(r.volume::bigint*data.rank_ctr(r.pos)),0) AS vctr,
        count(*) FILTER (WHERE r.pos<=3) AS top3,count(*) FILTER (WHERE r.pos BETWEEN 4 AND 10) AS top10,
        count(*) FILTER (WHERE r.pos BETWEEN 11 AND 20) AS top20,
        count(*) FILTER (WHERE r.pos BETWEEN 21 AND 100) AS top100,
        count(*) FILTER (WHERE r.pos IS NULL AND r.depth>=100) AS not_found,
        count(*) FILTER (WHERE r.pos IS NULL AND r.depth<100) AS beyond,
        (array_agg(r.phrase ORDER BY r.pos,r.volume DESC NULLS LAST,r.normalized) FILTER (WHERE r.pos IS NOT NULL))[1]
          AS best_phrase,min(r.pos) AS best_position,count(*) FILTER (WHERE r.own_urls>1) AS conflicts
        FROM ${g.from} WHERE ${g.where} GROUP BY 1)${rivals},
      matched AS MATERIALIZED (SELECT * FROM grouped g ${q.conflicted ? sql`WHERE g.conflicts>0` : sql``})
    SELECT (SELECT count(*) FROM matched) AS total,
      (SELECT count(*) FROM grouped WHERE conflicts>0) AS with_conflict,
      (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.ord),'[]') FROM (
        SELECT g.*,${rivalColumns},
          row_number() OVER (ORDER BY ${sql.raw(groupOrder[q.sort])} ${way},name ASC NULLS LAST) AS ord
        FROM matched g ORDER BY ord ${paged(q.page, q.pageSize)}) x) AS items`)
  return z.object({ total: n, with_conflict: n, items: z.array(GroupRow) }).parse(result.rows[0])
}

// Keywords with several own URLs in their newest result list or a change of
// the ranking page between consecutive measurements of the period.
export async function cannibalization(
  tx: Tx,
  s: Scope,
  q: RowsInput & { page: number; pageSize: number },
) {
  const w = span(q.period)
  const result = await tx.execute(sql`WITH ${selected(s, q)},
      measured AS MATERIALIZED (SELECT * FROM sel WHERE observed_at IS NOT NULL),
      sw AS MATERIALIZED (SELECT x.keyword_id,x.day,x.url_from AS from_url,x.url_to AS to_url
        FROM ${shifts(s, w.from, w.to)} x
        WHERE x.url_to IS NOT NULL AND x.url_since>=${w.from} AND x.keyword_id IN (SELECT id FROM measured)),
      own AS MATERIALIZED (SELECT r.id,h.url,h.organic FROM measured r JOIN data.rank_hit h
        ON h.workspace_id=${s.site} AND h.keyword_id=r.id AND h.day=r.day AND h.profile=r.profile
        WHERE r.own_urls>1 AND h.organic IS NOT NULL AND NOT h.cut AND ${ownSql(s, sql`h.host`)}),
      hit AS MATERIALIZED (SELECT r.id,r.phrase,r.normalized,r.pos,r.own_urls,
        (SELECT count(*) FROM sw WHERE sw.keyword_id=r.id) AS switches FROM measured r
        WHERE r.own_urls>1 OR r.id IN (SELECT keyword_id FROM sw)),
      pg AS MATERIALIZED (SELECT h.*,row_number() OVER (ORDER BY h.switches DESC,h.own_urls DESC,h.normalized,h.id) AS ord
        FROM hit h ORDER BY ord ${paged(q.page, q.pageSize)}),
      best AS (SELECT DISTINCT ON (p.keyword_id,p.day) p.keyword_id,p.day,p.url,
          p.url IS NULL AND p."position" IS NOT NULL AS cut FROM data.rank_point p
        WHERE p.workspace_id=${s.site} AND p.day BETWEEN ${w.from} AND ${w.to}
          AND p.keyword_id IN (SELECT id FROM pg)
        ORDER BY p.keyword_id,p.day,p.observed_at DESC,p.profile DESC)
    SELECT (SELECT count(*) FROM measured) AS measured,(SELECT count(*) FROM hit) AS keywords,
      (SELECT count(DISTINCT data.rank_page(u)) FROM (SELECT url AS u FROM own UNION ALL SELECT from_url FROM sw
        WHERE keyword_id IN (SELECT id FROM hit) UNION ALL SELECT to_url FROM sw) x) AS pages,
      (SELECT count(*) FROM sw) AS switches,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'phrase',x.phrase,'pos',x.pos,
          'urls',(SELECT coalesce(jsonb_agg(jsonb_build_object('url',o.url,'position',o.organic) ORDER BY o.organic),'[]')
            FROM (SELECT * FROM own WHERE own.id=x.id ORDER BY organic LIMIT 10) o),
          'switches',(SELECT coalesce(jsonb_agg(jsonb_build_object('day',v.day,'from',v.from_url,'to',v.to_url)
            ORDER BY v.day DESC),'[]') FROM (SELECT * FROM sw WHERE sw.keyword_id=x.id ORDER BY day DESC LIMIT 20) v))
        ORDER BY x.ord),'[]') FROM pg x) AS items,
      (SELECT coalesce(jsonb_agg(jsonb_build_array(b.keyword_id,b.day,b.url,b.cut) ORDER BY b.keyword_id,b.day),'[]')
        FROM best b) AS band`)
  return z
    .object({
      measured: n,
      keywords: n,
      pages: n,
      switches: n,
      items: z.array(
        z.object({
          id: z.uuid(),
          phrase: z.string(),
          pos: int.nullable(),
          urls: z.array(z.object({ url: z.string(), position: n })),
          switches: z.array(z.object({ day: n, from: z.string().nullable(), to: z.string() })),
        }),
      ),
      // The measurement of each day of the period for the keywords of the page.
      // cut: a position whose address is not published.
      band: z.array(z.tuple([z.uuid(), n, z.string().nullable(), z.boolean()])),
    })
    .parse(result.rows[0])
}

// The state on the last day with its stored point details.
const current = (s: Scope) => sql`cur AS MATERIALIZED (
    SELECT r.id,r.phrase,r.normalized,r.day,r.profile,r.pos,r.depth,p.results,p.serp,p.ai,p.snippet,p.local
    FROM sel r JOIN data.rank_point p ON ${pointOf(s, 'r')} WHERE r.observed_at IS NOT NULL)`
const overlapOrder = {
  shared: 'shared DESC',
  ahead: 'ahead DESC',
  top10: 'top10 DESC',
  ai: 'ai DESC NULLS LAST',
  host: 'host ASC',
} as const
export const OverlapRow = z.object({
  host: z.string(),
  fixed: z.boolean(),
  shared: n,
  ahead: n,
  behind: n,
  only: n,
  top3: n,
  top10: n,
  average_position: num.nullable(),
  ai: n.nullable(),
  snippet: n.nullable(),
})
// Every foreign host of the result lists in the state on the last day.
export async function overlap(
  tx: Tx,
  s: Scope,
  q: Omit<RowsInput, 'sort'> & { sort: keyof typeof overlapOrder; page: number; pageSize: number },
) {
  await roomy(tx)
  const observed = sql`${hitNames(s, sql`cur`)} UNION ${featureNames(s, sql`cur`)}`
  const result = await tx.execute(sql`WITH ${selected(s, q)}, ${current(s)},
      ${hostMap(s, observed, fixedHosts(s), true)},
      hits AS MATERIALIZED (SELECT c.id,m.host,min(h.organic) AS best,min(c.pos) AS own
        FROM cur c JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.keyword_id=c.id AND h.day=c.day
          AND h.profile=c.profile
        JOIN mapped m ON m.actual=h.host AND NOT m.mine
        WHERE h.organic IS NOT NULL GROUP BY c.id,m.host),
      organic AS (SELECT host,count(*) FILTER (WHERE own IS NOT NULL) AS shared,
        count(*) FILTER (WHERE own IS NOT NULL AND best<own) AS ahead,
        count(*) FILTER (WHERE own IS NOT NULL AND best>own) AS behind,
        count(*) FILTER (WHERE own IS NULL) AS only,count(*) FILTER (WHERE best<=3) AS top3,
        count(*) FILTER (WHERE best<=10) AS top10,round(avg(best),1) AS average_position
        FROM hits GROUP BY host),
      features AS (SELECT m.host,count(DISTINCT c.id) FILTER (WHERE f.feature='ai') AS ai,
        count(DISTINCT c.id) FILTER (WHERE f.feature='snippet') AS snippet
        FROM cur c JOIN data.rank_feature_hit f ON f.workspace_id=${s.site} AND f.keyword_id=c.id AND f.day=c.day
          AND f.profile=c.profile
        JOIN mapped m ON m.actual=f.host AND NOT m.mine GROUP BY m.host),
      known AS (SELECT EXISTS(SELECT FROM cur WHERE serp IS NOT NULL) AS stored),
      merged AS MATERIALIZED (SELECT coalesce(o.host,f.host) AS host,
        EXISTS(SELECT FROM data.competitor x WHERE x.workspace_id=${s.site} AND x.state='confirmed'
          AND x.host=coalesce(o.host,f.host)) AS fixed,
        coalesce(o.shared,0) AS shared,coalesce(o.ahead,0) AS ahead,coalesce(o.behind,0) AS behind,
        coalesce(o.only,0) AS only,coalesce(o.top3,0) AS top3,coalesce(o.top10,0) AS top10,o.average_position,
        CASE WHEN (SELECT stored FROM known) THEN coalesce(f.ai,0) END AS ai,
        CASE WHEN (SELECT stored FROM known) THEN coalesce(f.snippet,0) END AS snippet
        FROM organic o FULL JOIN features f ON f.host=o.host)
    SELECT (SELECT count(*) FROM cur WHERE results>0) AS sample,(SELECT count(*) FROM merged) AS total,
      (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.ord),'[]') FROM (
        SELECT m.*,row_number() OVER (ORDER BY ${sql.raw(overlapOrder[q.sort])},m.host) AS ord
        FROM merged m ORDER BY ord ${paged(q.page, q.pageSize)}) x) AS items`)
  return z.object({ sample: n, total: n, items: z.array(OverlapRow) }).parse(result.rows[0])
}

// One page of table rows with the best position of each fixed competitor.
export async function competitorGrid(
  tx: Tx,
  s: Scope,
  q: Selection & {
    page: number
    pageSize: number
    relation?: Relation | 'shared' | undefined
    gap?: 'behind' | 'ahead' | undefined
  },
) {
  // The relation compares the own position with the best fixed competitor of
  // the newest result list. Keywords without a stored list have none.
  await roomy(tx)
  const result = await tx.execute(sql`WITH ${selected(s, q, true)},
      fixed AS MATERIALIZED (${fixedHosts(s)}),
      ${hostMap(s, hitNames(s, sql`sel`), sql`SELECT host FROM fixed`)},
      best AS MATERIALIZED (
        SELECT r.id,m.host,min(h.organic) AS pos FROM sel r
        JOIN data.rank_hit h ON h.workspace_id=${s.site} AND h.keyword_id=r.id
          AND h.day=r.day AND h.profile=r.profile AND h.organic IS NOT NULL
        JOIN mapped m ON m.actual=h.host GROUP BY r.id,m.host
      ), positions AS (
        SELECT id,min(pos) AS best FROM best GROUP BY id
      ),
      rel AS MATERIALIZED (SELECT r.*,coalesce(p.results,0) AS results,c.best,
        reading.keyword_id IS NOT NULL AS unclear,
        CASE WHEN r.observed_at IS NULL OR coalesce(p.results,0)=0 THEN NULL
          WHEN r.pos IS NOT NULL AND c.best IS NOT NULL THEN CASE WHEN r.pos<c.best THEN 'ahead' ELSE 'behind' END
          WHEN reading.keyword_id IS NOT NULL THEN NULL
          WHEN c.best IS NOT NULL THEN 'onlyThem' WHEN r.pos IS NOT NULL THEN 'onlyUs' END AS relation,
        CASE WHEN r.observed_at IS NOT NULL AND coalesce(p.results,0)>0 AND (r.pos IS NOT NULL OR c.best IS NOT NULL)
          AND (r.pos IS NOT NULL AND c.best IS NOT NULL OR reading.keyword_id IS NULL)
          THEN coalesce(r.pos,r.depth+1)-coalesce(c.best,r.depth+1) END AS gap
        FROM sel r LEFT JOIN data.rank_point p ON ${pointOf(s, 'r')}
        LEFT JOIN data.keyword_reading reading ON reading.workspace_id=${s.site} AND reading.keyword_id=r.id
          AND reading.profile=r.profile AND reading.observed_at=r.observed_at AND reading.kind='serp'
          AND reading.value ? 'unknown'
        LEFT JOIN positions c ON c.id=r.id AND r.observed_at IS NOT NULL),
      matched AS MATERIALIZED (SELECT * FROM rel r ${
        q.relation === 'shared'
          ? sql`WHERE r.relation IN ('ahead','behind')`
          : q.relation
            ? sql`WHERE r.relation=${q.relation}`
            : sql``
      }),
      page AS MATERIALIZED (SELECT r.*,row_number() OVER (ORDER BY ${
        q.gap ? sql.raw(q.gap === 'behind' ? 'r.gap DESC NULLS LAST,' : 'r.gap ASC NULLS LAST,') : sql``
      }${orderBy(q.sort, q.desc)}) AS ord FROM matched r
        ORDER BY ord ${paged(q.page, q.pageSize)}),
      -- Build the per-host objects only for the requested page.
      cells AS (
        SELECT b.id,jsonb_object_agg(b.host,b.pos) AS hosts
        FROM best b JOIN page x ON x.id=b.id WHERE x.observed_at IS NOT NULL GROUP BY b.id
      )
    SELECT (SELECT count(*) FROM matched) AS total,
      (SELECT coalesce(jsonb_agg(host ORDER BY host),'[]') FROM fixed) AS hosts,
      (SELECT coalesce(jsonb_object_agg(relation,cnt),'{}') FROM (SELECT relation,count(*) AS cnt FROM rel
        WHERE relation IS NOT NULL GROUP BY relation) x) AS relations,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'phrase',x.phrase,'pos',x.pos,'depth',x.depth,
          'volume',x.volume,'relation',x.relation,'gap',x.gap,'measured',x.observed_at IS NOT NULL,'results',x.results,
          'unclear',x.unclear,'hosts',coalesce(c.hosts,'{}'))
        ORDER BY x.ord),'[]') FROM page x LEFT JOIN cells c ON c.id=x.id) AS rows`)
  return z
    .object({
      total: n,
      hosts: z.array(z.string()),
      relations: z.record(z.string(), n),
      rows: z.array(
        z.object({
          id: z.uuid(),
          phrase: z.string(),
          pos: int.nullable(),
          depth: n.nullable(),
          volume: n.nullable(),
          relation: z.enum(['ahead', 'behind', 'onlyThem', 'onlyUs']).nullable(),
          gap: int.nullable(),
          measured: z.boolean(),
          unclear: z.boolean(),
          results: n,
          hosts: z.record(z.string(), n),
        }),
      ),
    })
    .parse(result.rows[0])
}

// Who appears in AI overview, featured snippet and local pack of a point:
// own, a fixed competitor, another host, or unknown (seen without a source).
const featureOwners = (s: Scope, from = 'cur') => sql`
  ${hostMap(s, featureNames(s, sql.raw(from)), fixedHosts(s), true)},
  fo AS MATERIALIZED (
    SELECT c.id,f.feature,bool_or(m.mine) AS own,
      bool_or(NOT m.mine AND m.host IN (${fixedHosts(s)})) AS competitor,
      (array_agg(DISTINCT f.host ORDER BY f.host))[1:20] AS hosts
    FROM ${sql.raw(from)} c JOIN data.rank_feature_hit f ON f.workspace_id=${s.site} AND f.keyword_id=c.id
      AND f.day=c.day AND f.profile=c.profile
    JOIN mapped m ON m.actual=f.host GROUP BY c.id,f.feature)`
// The three features with a stored state and their bit in data.rank_serp_names().
export const legacy = [
  ['ai', 'ai_overview', 0],
  ['snippet', 'featured_snippet', 1],
  ['local', 'local_pack', 3],
] as const
// A point shows the feature: from its type bits, or for points stored before
// the types from the feature state.
const shows = (column: string, bit: number) =>
  sql.raw(
    `(CASE WHEN c.serp IS NOT NULL THEN c.serp&(1::bigint<<${bit})<>0 ELSE coalesce(c.${column} IN ('own','other','present'),false) END)`,
  )
const knows = (column: string) => sql.raw(`(c.serp IS NOT NULL OR c.${column} IS NOT NULL)`)
const ownerOf = (column: string, feature: string) =>
  sql.raw(`CASE WHEN c.${column}='own' OR o_${feature}.own THEN 'own' WHEN o_${feature}.competitor THEN 'competitor'
    WHEN c.${column}='other' OR o_${feature}.id IS NOT NULL THEN 'other' ELSE 'unknown' END`)
const ownerJoins = legacy.map(([column]) =>
  sql.raw(`LEFT JOIN fo o_${column} ON o_${column}.id=c.id AND o_${column}.feature='${column}'`),
)

// Changes of element types between consecutive measurements in the period.
// ids: a keyword (one probe per row) or a small set of them.
const changesSql = (s: Scope, from: number, to: number, ids: SQL) => sql`(
    SELECT x.keyword_id,x.day,x.serp_to AS serp,x.serp_from AS prev FROM ${shifts(s, from, to)} x
    WHERE x.serp_to IS NOT NULL AND x.serp_since>=${from} AND x.keyword_id IN (${ids}))`

export async function serpOverview(tx: Tx, s: Scope, q: RowsInput) {
  const w = span(q.period)
  const features = legacy.map(
    ([column, , bit]) => sql`jsonb_build_object('keywords',count(*) FILTER (WHERE ${shows(column, bit)}),
      'known',count(*) FILTER (WHERE ${knows(column)}),
      'own',count(*) FILTER (WHERE ${shows(column, bit)} AND ${ownerOf(column, column)}='own'),
      'competitor',count(*) FILTER (WHERE ${shows(column, bit)} AND ${ownerOf(column, column)}='competitor'),
      'other',count(*) FILTER (WHERE ${shows(column, bit)} AND ${ownerOf(column, column)}='other'),
      'unknown',count(*) FILTER (WHERE ${shows(column, bit)} AND ${ownerOf(column, column)}='unknown')) AS ${sql.raw(`"${column}"`)}`,
  )
  const result = await tx.execute(sql`WITH ${selected(s, q)}, ${current(s)}, ${featureOwners(s)},
      flags AS (SELECT ${sql.join(features, sql`,`)} FROM cur c ${sql.join(ownerJoins, sql` `)}),
      events AS MATERIALIZED (
        SELECT ch.* FROM ${changesSql(s, w.from, w.to, sql`SELECT id FROM cur`)} ch)
    SELECT (SELECT count(*) FROM sel) AS keywords,
      (SELECT count(*) FROM cur WHERE serp IS NOT NULL) AS analyzed,
      (SELECT count(*) FROM cur WHERE serp IS NULL) AS unknown,
      (SELECT count(*) FROM cur c LEFT JOIN fo o ON o.id=c.id AND o.feature='ai' WHERE c.ai='own' OR o.own)
        AS own_ai,
      (SELECT count(*) FROM cur c LEFT JOIN fo o ON o.id=c.id AND o.feature='snippet' WHERE c.snippet='own' OR o.own)
        AS own_snippets,
      (SELECT count(DISTINCT keyword_id) FROM events) AS changed,
      (SELECT coalesce(sum(bit_count((serp#prev)::bit(64))),0) FROM events) AS changes,
      (SELECT coalesce(sum(bit_count((serp & ~prev)::bit(64))),0) FROM events) AS added,
      (SELECT coalesce(jsonb_agg(jsonb_build_array(e.keyword_id,c.phrase,e.day,e.serp::text,e.prev::text)
        ORDER BY e.day DESC,e.keyword_id),'[]') FROM
        (SELECT * FROM events ORDER BY day DESC,keyword_id LIMIT 8) e JOIN cur c ON c.id=e.keyword_id) AS latest,
      (SELECT coalesce(jsonb_agg(jsonb_build_array(t.i,t.cnt) ORDER BY t.i),'[]') FROM (
        SELECT u.i,count(*) AS cnt FROM cur c CROSS JOIN generate_series(0,62) u(i)
        WHERE c.serp IS NOT NULL AND c.serp&(1::bigint<<u.i)<>0 GROUP BY u.i) t) AS types,
      (SELECT to_jsonb(f) FROM flags f) AS legacy,
      (SELECT coalesce(jsonb_agg(jsonb_build_array(t.feature,t.host,t.cnt,t.owner) ORDER BY t.feature,t.rn),'[]') FROM (
        SELECT g.*,CASE WHEN ${ownSql(s, sql`g.host`)} THEN 'own'
            WHEN g.host IN (SELECT host FROM data.competitor WHERE workspace_id=${s.site} AND state='confirmed') THEN 'competitor'
            ELSE 'other' END AS owner,
          row_number() OVER (PARTITION BY g.feature ORDER BY g.cnt DESC,g.host) AS rn
        FROM (SELECT f.feature,m.host,count(DISTINCT c.id) AS cnt FROM cur c JOIN data.rank_feature_hit f
          ON f.workspace_id=${s.site} AND f.keyword_id=c.id AND f.day=c.day AND f.profile=c.profile
          JOIN mapped m ON m.actual=f.host GROUP BY f.feature,m.host) g) t WHERE t.rn<=10) AS hosts`)
  const Feature = z.object({ keywords: n, known: n, own: n, competitor: n, other: n, unknown: n })
  return z
    .object({
      analyzed: n,
      unknown: n,
      own_ai: n,
      own_snippets: n,
      keywords: n,
      changed: n,
      changes: n,
      added: n,
      latest: z.array(z.tuple([z.uuid(), z.string(), n, z.coerce.bigint(), z.coerce.bigint()])),
      types: z.array(z.tuple([n, n])),
      legacy: z.record(z.string(), Feature),
      hosts: z.array(z.tuple([z.string(), z.string(), n, z.enum(['own', 'competitor', 'other'])])),
    })
    .parse(result.rows[0])
}

export async function serpKeywords(
  tx: Tx,
  s: Scope,
  q: Selection & {
    bit?: number | undefined
    changed?: boolean | undefined
    page: number
    pageSize: number
  },
  // bit: the index of a type in data.rank_serp_names().
) {
  const w = span(q.period)
  const where: SQL[] = [sql`true`]
  const known = legacy.find(([, , bit]) => bit === q.bit)
  if (q.bit !== undefined)
    where.push(known ? shows(known[0], q.bit) : sql`c.serp&(1::bigint<<${q.bit}::integer)<>0`)
  if (q.changed) where.push(sql`EXISTS (SELECT FROM ${changesSql(s, w.from, w.to, sql`c.id`)} ch)`)
  const owners = legacy.map(
    ([column]) => sql`jsonb_build_object('feature',${column}::text,'owner',${ownerOf(column, column)},
      'hosts',coalesce(to_jsonb(${sql.raw(`o_${column}.hosts`)}),'[]'),'shows',${shows(column, legacy.find(([c]) => c === column)![2])})`,
  )
  // Owners only for the rows of the page.
  const result = await tx.execute(sql`WITH ${selected(s, q, true)}, ${current(s)},
      matched AS MATERIALIZED (SELECT c.*,r.observed_at,r.volume,
        row_number() OVER (ORDER BY ${orderBy(q.sort, q.desc, 'r')}) AS ord
        FROM cur c JOIN sel r ON r.id=c.id WHERE ${sql.join(where, sql` AND `)}),
      page AS MATERIALIZED (SELECT * FROM matched ORDER BY ord ${paged(q.page, q.pageSize)}),
      ${featureOwners(s, 'page')}
    SELECT (SELECT count(*) FROM matched) AS total,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',c.id,'phrase',c.phrase,'pos',c.pos,
          'measuredAt',c.observed_at,'volume',c.volume,'serp',c.serp::text,
          'owners',jsonb_build_array(${sql.join(owners, sql`,`)})) ORDER BY c.ord),'[]')
        FROM page c ${sql.join(ownerJoins, sql` `)}) AS rows,
      (SELECT coalesce(jsonb_agg(jsonb_build_array(ch.keyword_id,ch.day,ch.serp::text,ch.prev::text)
        ORDER BY ch.keyword_id,ch.day DESC),'[]')
        FROM ${changesSql(s, w.from, w.to, sql`SELECT id FROM page`)} ch) AS changes`)
  return z
    .object({
      total: n,
      rows: z.array(
        z.object({
          id: z.uuid(),
          phrase: z.string(),
          pos: int.nullable(),
          measuredAt: int,
          volume: n.nullable(),
          serp: bits,
          owners: z.array(
            z.object({
              feature: z.string(),
              owner: z.string(),
              hosts: z.array(z.string()),
              shows: z.boolean(),
            }),
          ),
        }),
      ),
      changes: z.array(z.tuple([z.uuid(), n, z.coerce.bigint(), z.coerce.bigint()])),
    })
    .parse(result.rows[0])
}

// Page 1 of the newest measurement of a keyword in the visible profiles.
export async function serpPage(tx: Tx, s: Scope, id: string, day?: number) {
  const until = day === undefined ? sql`` : sql`AND p.day<=${day}`
  const result =
    await tx.execute(sql`SELECT x.observed_at,x.source,x.pos,x.depth,x.serp::text AS serp,page.items,r.value->'results' AS results,
      (SELECT coalesce(jsonb_agg(host),'[]') FROM data.competitor WHERE workspace_id=${s.site} AND state='confirmed') AS fixed
    FROM data.keyword k LEFT JOIN LATERAL (SELECT p.observed_at,p.profile,p.source,p."position" AS pos,p.depth,p.serp
      FROM data.rank_point p WHERE p.workspace_id=${s.site} AND p.keyword_id=k.id ${until}
      ORDER BY p.day DESC,p.observed_at DESC,p.profile DESC LIMIT 1) x ON true
    LEFT JOIN data.rank_serp_page page ON page.workspace_id=${s.site} AND page.keyword_id=k.id AND page.profile=x.profile
      AND page.observed_at=x.observed_at
    LEFT JOIN data.keyword_reading r ON r.workspace_id=${s.site} AND r.keyword_id=k.id AND r.kind='serp'
      AND r.observed_at=x.observed_at AND r.profile=x.profile
    WHERE k.workspace_id=${s.site} AND k.id=${id}`)
  if (!result.rows.length) return undefined
  return z
    .object({
      observed_at: int.nullable(),
      source: z.enum(['file', 'manual', 'provider']).nullable(),
      pos: int.nullable(),
      depth: int.nullable(),
      serp: bits,
      items: z.array(z.record(z.string(), z.unknown())).nullable(),
      results: z.array(Result).nullable(),
      fixed: z.array(z.string()),
    })
    .parse(result.rows[0])
}

// The keywords of one ranking order, or undefined for another order.
export async function orderKeywords(tx: Tx, s: Scope, order: string) {
  const result = await tx.execute(sql`SELECT data.rank_order_keywords(${s.site},${order}) AS value`)
  const value = (result.rows[0] as { value?: unknown } | undefined)?.value
  if (!value) return undefined
  return z
    .object({
      depth: int.nullable(),
      items: z.array(
        z.object({
          id: z.uuid(),
          phrase: z.string(),
          state: z.enum(['delivered', 'missing', 'pending']),
          position: int.nullable(),
          depth: int.nullable(),
          measuredAt: int.nullable(),
          unknown: z.literal(true).optional(),
          unconfirmed: z.literal(true).optional(),
        }),
      ),
    })
    .parse(value)
}
