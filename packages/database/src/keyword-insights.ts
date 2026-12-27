import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  ChanceReason,
  type GroupBy,
  KeywordOverview,
  overlapKeywords,
  sharedResults,
} from '@crawlfoundry/contracts/keyword-insights'
import {
  type BulkFilter,
  KeywordId,
  Intent,
  ListRules,
  normalize,
  topClickRate,
} from '@crawlfoundry/contracts/keywords'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { opportunityOf } from './keyword-discovery.ts'
import { researched } from './supplier-ideas.ts'
import { knownMetrics, secondSeries } from './supplied-metrics.ts'
import {
  buildFilter,
  difficulty,
  focuses,
  intentCol,
  latestOrganic,
  momentum,
  newest,
  positionSeries,
  recent,
  recentCtes,
  roomy,
  rulesClause,
  staleBefore,
  volume,
  volumeAt,
} from './keyword-library.ts'
import { selected as keywordsById } from './keywords.ts'
import { ownSql } from './ranking-selection.ts'

// Read models behind keyword-insights.ts in core. All of them take their figures and
// positions from the same selection as the keyword table, so the numbers agree.

const number = z.coerce.number()
const rankedAt = sql`(p.latest)."observedAt"`
const landing = sql`nullif((p.latest).url,'')`
const wrongPage = sql`(${landing} IS NOT NULL AND k.target_page IS NOT NULL
  AND data.rank_page(${landing})<>data.rank_page(k.target_page))`

// Shared with keyword-serps.ts: sel, the keywords of a selection with these columns.
export async function selected(tx: Tx, s: Scope, filter: BulkFilter, columns: SQL, name = 'sel') {
  await roomy(tx)
  const where = await buildFilter(tx, s, filter)
  return sql`WITH ${sql.join([...recentCtes(s, filter), sql`${sql.raw(name)} AS MATERIALIZED (`], sql`,`)}
    SELECT ${columns} FROM data.keyword k ${recent(s, filter)} WHERE ${where})`
}

export async function open(tx: Tx, s: Scope, filter: BulkFilter) {
  const base = await selected(
    tx,
    s,
    filter,
    sql`${volume} IS NULL AS no_volume,k.location='' AS national,${volumeAt}<${staleBefore} AS old,
      ${latestOrganic} AS pos,${rankedAt} AS ranked_at,m.observed_at AS measured_at,
      k.topic IS NULL AS no_topic,k.target_page IS NULL AS no_page,cardinality(k.lists)=0 AS no_list`,
  )
  const { rows } = await tx.execute(sql`${base}
    SELECT jsonb_build_object('top3',count(*) FILTER (WHERE pos<=3),'pos4_10',count(*) FILTER (WHERE pos BETWEEN 4 AND 10),
        'pos11_20',count(*) FILTER (WHERE pos BETWEEN 11 AND 20),'pos21_plus',count(*) FILTER (WHERE pos>20),
        'unranked',count(*) FILTER (WHERE pos IS NULL)) AS positions,
      jsonb_build_object('withoutVolume',count(*) FILTER (WHERE no_volume),
        'purchasable',count(*) FILTER (WHERE no_volume AND national),'outdated',count(*) FILTER (WHERE old),
        'withoutPosition',count(*) FILTER (WHERE ranked_at IS NULL),'withoutTopic',count(*) FILTER (WHERE no_topic),
        'withoutTargetPage',count(*) FILTER (WHERE no_page),'withoutList',count(*) FILTER (WHERE no_list)) AS open,
      greatest(max(ranked_at),max(measured_at)) AS at FROM sel`)
  const { positions, open } = KeywordOverview.shape
  return z.object({ positions, open, at: number.nullable() }).parse(rows[0])
}

// The names a keyword belongs to. A smart list has no members, its rules decide.
export async function membership(tx: Tx, s: Scope, by: GroupBy) {
  if (by === 'topic') return sql`ARRAY[k.topic]`
  if (by === 'target_page') return sql`ARRAY[k.target_page]`
  if (by === 'tag') return sql`k.tags`
  const { rows } = await tx.execute(
    sql`SELECT name,rules FROM data.keyword_list WHERE workspace_id=${s.site} AND mode='smart' ORDER BY name`,
  )
  const smart = z.array(z.object({ name: z.string(), rules: ListRules })).parse(rows)
  if (!smart.length) return sql`k.lists`
  const matches = smart.map(({ name, rules }) => sql`(${name}::text,${rulesClause(rules)})`)
  return sql`k.lists||ARRAY(SELECT x.name FROM (VALUES ${sql.join(matches, sql`,`)}) x(name,hit) WHERE x.hit)`
}
const groupOrder = {
  count: sql`count`,
  volume: sql`volume`,
  difficulty: sql`difficulty`,
  position: sql`position`,
  top_ten: sql`"topTen"`,
  name: sql`lower(name)`,
}
export type Paged = { limit: number; offset: number }
const way = (desc: boolean) => (desc ? sql`DESC` : sql`ASC`)
export async function groups(
  tx: Tx,
  s: Scope,
  q: Paged & { by: GroupBy; filter: BulkFilter; sort: { by: keyof typeof groupOrder; desc: boolean } },
) {
  const names = await membership(tx, s, q.by)
  const base = await selected(
    tx,
    s,
    q.filter,
    sql`k.id,k.phrase,k.tracked,${volume} AS v,${difficulty} AS d,${latestOrganic} AS pos,
      greatest(${rankedAt},m.observed_at) AS at,${names} AS names`,
  )
  const column = groupOrder[q.sort.by]
  const { rows } = await tx.execute(sql`${base},
    grouped AS MATERIALIZED (SELECT x.name,count(*)::int AS count,count(*) FILTER (WHERE tracked)::int AS tracked,
        sum(v)::bigint AS volume,count(v)::int AS measured,round(avg(d),1)::float8 AS difficulty,
        count(pos)::int AS ranked,count(*) FILTER (WHERE pos<=10)::int AS "topTen",round(avg(pos),1)::float8 AS position,
        (array_agg(jsonb_build_object('id',id,'phrase',phrase,'position',pos) ORDER BY pos,v DESC NULLS LAST,phrase)
          FILTER (WHERE pos IS NOT NULL))[1] AS best
      FROM sel CROSS JOIN LATERAL unnest(CASE WHEN cardinality(names)=0 THEN ARRAY[NULL]::text[] ELSE names END) x(name)
      GROUP BY x.name)
    SELECT (SELECT jsonb_build_object('keywords',count(*),'known',count(v),'at',max(at)) FROM sel) AS state,
      (SELECT count(*)::int FROM grouped) AS total,
      (SELECT coalesce(jsonb_agg(to_jsonb(x)-'ord' ORDER BY x.ord),'[]') FROM (
        SELECT g.*,row_number() OVER (ORDER BY ${column} ${way(q.sort.desc)} NULLS LAST,name NULLS LAST) AS ord
        FROM grouped g ORDER BY ord LIMIT ${q.limit} OFFSET ${q.offset}) x) AS rows`)
  return z
    .object({
      state: z.object({ keywords: z.int(), known: z.int(), at: z.number().nullable() }),
      total: z.int(),
      rows: z.array(
        z.object({
          name: z.string().nullable(),
          count: z.int(),
          tracked: z.int(),
          volume: z.number().nullable(),
          measured: z.int(),
          difficulty: z.number().nullable(),
          ranked: z.int(),
          topTen: z.int(),
          position: z.number().nullable(),
          best: z.object({ id: z.string(), phrase: z.string(), position: z.int() }).nullable(),
        }),
      ),
    })
    .parse(rows[0])
}

// Where a keyword stood when a month began: its newest measurement before the first day, else the
// first one inside it. Always of an earlier day than at, its newest measurement.
export function beganWith(s: Scope, id: SQL, at: SQL, from: string) {
  const first = Date.parse(from) / 86_400_000
  const points = (inside: SQL, way: SQL, rank: SQL) => sql`(SELECT ${rank} AS choice,p.day,p.profile,
      p."position" AS pos,p.depth,p.url FROM data.rank_point p
    WHERE p.workspace_id=${s.site} AND p.keyword_id=${id} AND p.day<${at}/86400000 AND ${inside}
    ORDER BY p.day ${way},p.observed_at DESC,p.profile DESC LIMIT 1)`
  return sql`(SELECT * FROM (${points(sql`p.day<${first}`, sql`DESC`, sql`1`)}
    UNION ALL ${points(sql`p.day>=${first}`, sql`ASC`, sql`2`)}) x ORDER BY choice LIMIT 1)`
}
// A calendar day of a UTC day number.
const isoDay = (n: SQL) => sql`(date '1970-01-01'+${n})::text`

// falling needs the state a month ago and joins later.
const reasonSql: Record<Exclude<ChanceReason, 'falling'>, SQL> = {
  near_top: sql`${latestOrganic} BETWEEN 4 AND 20`,
  easy: sql`${focuses.easy} AND (${latestOrganic} IS NULL OR ${latestOrganic}>20)`,
  rising_demand: sql`${momentum}>=20`,
  wrong_page: wrongPage,
  no_page: sql`${latestOrganic} IS NULL AND k.target_page IS NULL`,
}
const chanceOrder = {
  score: sql`score`,
  volume: sql`volume`,
  difficulty: sql`difficulty`,
  position: sql`position`,
}
const ChanceRow = z.object({
  id: z.string(),
  phrase: z.string(),
  topic: z.string().nullable(),
  reasons: z.array(ChanceReason),
  volume: z.number(),
  demandChange: z.number().nullable(),
  potential: z.number(),
  difficulty: z.number().nullable(),
  intent: Intent.nullable(),
  position: z.int().nullable(),
  previous: z.int().nullable(),
  previousDay: z.string().nullable(),
  url: z.string().nullable(),
  targetPage: z.string().nullable(),
  measuredAt: z.number().nullable(),
  rankedAt: z.number().nullable(),
})
export async function chances(
  tx: Tx,
  s: Scope,
  q: Paged & {
    filter: BulkFilter
    // First day of the month a loss counts in.
    from: string
    reasons?: ChanceReason[] | undefined
    sort: { by: keyof typeof chanceOrder; desc: boolean }
  },
) {
  const listed = ChanceReason.options.map((name) =>
    name === 'falling' ? sql`NULL::text` : sql`CASE WHEN ${reasonSql[name]} THEN ${name}::text END`,
  )
  const slot = ChanceReason.options.indexOf('falling') + 1
  const base = await selected(
    tx,
    s,
    q.filter,
    sql`k.id,k.phrase,k.topic,ARRAY[${sql.join(listed, sql`,`)}] AS causes,(p.latest).depth AS depth,
      ${volume} AS volume,${momentum} AS "demandChange",round(${volume}*${topClickRate}::numeric/100) AS potential,
      ${difficulty} AS difficulty,${intentCol} AS intent,${latestOrganic} AS position,
      ${landing} AS url,k.target_page AS "targetPage",
      ${volumeAt} AS "measuredAt",${rankedAt} AS "rankedAt",
      ${opportunityOf(volume, difficulty, latestOrganic)} AS score`,
    'found',
  )
  // A loss that waits for a second measurement is none yet.
  const undecided = sql`(SELECT d.keyword_id FROM data.rank_doubt d
    WHERE d.workspace_id=${s.site} AND d.state IN ('checking','open'))`
  const wanted = q.reasons ? sql`AND reasons&&${sql.param(q.reasons)}::text[]` : sql``
  const { rows } = await tx.execute(sql`${base},
    sel AS MATERIALIZED (SELECT f.*,b.pos AS previous,${isoDay(sql`b.day`)} AS "previousDay",array_remove(
        CASE WHEN data.rank_status(f.position,f.depth,b.pos,b.depth,b.day IS NOT NULL) IN ('down','lost')
          AND f.id NOT IN ${undecided}
        THEN f.causes[:${slot - 1}]||'falling'::text||f.causes[${slot + 1}:] ELSE f.causes END,NULL) AS reasons
      FROM found f LEFT JOIN LATERAL ${beganWith(s, sql`f.id`, sql`f."rankedAt"`, q.from)} b ON true),
    hit AS MATERIALIZED (SELECT * FROM sel WHERE volume>0 AND cardinality(reasons)>0 ${wanted})
    SELECT (SELECT jsonb_build_object('total',count(*),'known',count(volume),'at',greatest(max("measuredAt"),max("rankedAt")))
        FROM sel) AS state,
      (SELECT jsonb_build_object(${sql.join(
        ChanceReason.options.map(
          (name) => sql`${name}::text,count(*) FILTER (WHERE ${name}=ANY(reasons))`,
        ),
        sql`,`,
      )}) FROM sel WHERE volume>0) AS reasons,
      (SELECT count(*)::int FROM hit) AS total,
      (SELECT coalesce(jsonb_agg(to_jsonb(x)-'ord'-'score'-'causes'-'depth' ORDER BY x.ord),'[]') FROM (
        SELECT hit.*,row_number() OVER (ORDER BY ${chanceOrder[q.sort.by]} ${way(q.sort.desc)} NULLS LAST,volume DESC,id) AS ord
        FROM hit ORDER BY ord LIMIT ${q.limit} OFFSET ${q.offset}) x) AS rows`)
  return z
    .object({
      state: z.object({ total: z.int(), known: z.int(), at: z.number().nullable() }),
      reasons: z.record(ChanceReason, z.int()),
      total: z.int(),
      rows: z.array(ChanceRow),
    })
    .parse(rows[0])
}

const Term = z.object({
  id: z.string(),
  phrase: z.string(),
  volume: z.number().nullable(),
  position: z.int().nullable(),
  targetPage: z.string().nullable(),
})
const Overlap = z.object({
  state: z.object({ checked: z.int(), known: z.int(), at: z.number().nullable() }),
  total: z.int(),
  rows: z.array(
    z.object({
      keyword: Term,
      pages: z.array(z.object({ url: z.string(), position: z.int() })),
      other: Term.nullable(),
      shared: z.int().nullable(),
    }),
  ),
})
const termOf = (alias: string) => {
  const c = (name: string) => sql.raw(alias + '.' + name)
  return sql`jsonb_build_object('id',${c('id')},'phrase',${c('phrase')},'volume',${c('v')},'position',${c('pos')},'targetPage',${c('target_page')})`
}
// The newest result page of each keyword.
export const newestPages = (
  s: Scope,
) => sql`page AS MATERIALIZED (SELECT DISTINCT ON (l.keyword_id) l.keyword_id,l.day,l.profile,l.own_urls
    FROM data.rank_latest l WHERE l.workspace_id=${s.site} AND l.keyword_id IN (SELECT id FROM sel)
    ORDER BY l.keyword_id,l.day DESC,l.observed_at DESC,l.profile DESC)`
// cut: also addresses of which only the host may be named.
export const hitsOf = (s: Scope, page: string, cut = false) => {
  const c = (name: string) => sql.raw(page + '.' + name)
  return sql`data.rank_hit h ON h.workspace_id=${s.site} AND h.keyword_id=${c('keyword_id')}
    AND h.day=${c('day')} AND h.profile=${c('profile')} AND h.organic IS NOT NULL ${cut ? sql`` : sql`AND NOT h.cut`}`
}
export const term = sql`k.id,k.phrase,k.normalized,k.market,k.language,k.device,k.location,k.target_page,
  ${volume} AS v,${latestOrganic} AS pos,${landing} AS url,${rankedAt} AS at,${wrongPage} AS wrong`

// Where one own page stood in the result list a month began with. A list without the page and a
// keyword without an earlier list both answer null, the day tells them apart.
const Began = z.object({ id: z.string(), day: z.string(), position: z.int().nullable() })
export async function pageBegan(
  tx: Tx,
  s: Scope,
  q: { from: string; addresses: string[]; rows: { id: string; at: number }[] },
) {
  const { rows } = await tx.execute(sql`SELECT q.id,${isoDay(sql`b.day`)} AS day,coalesce(
      (SELECT min(h.organic) FROM data.rank_hit h WHERE h.workspace_id=${s.site} AND h.keyword_id=q.id
        AND h.day=b.day AND h.profile=b.profile AND NOT h.cut AND h.url=ANY(${sql.param(q.addresses)}::text[])),
      CASE WHEN b.url=ANY(${sql.param(q.addresses)}::text[]) THEN b.pos END) AS position
    FROM jsonb_to_recordset(${JSON.stringify(q.rows)}::jsonb) q(id uuid,at bigint)
    CROSS JOIN LATERAL ${beganWith(s, sql`q.id`, sql`q.at`, q.from)} b`)
  return new Map(
    z
      .array(Began)
      .parse(rows)
      .map((row) => [row.id, row]),
  )
}

export async function wrongPages(tx: Tx, s: Scope, q: Paged & { filter: BulkFilter }) {
  const base = await selected(tx, s, q.filter, term)
  const { rows } = await tx.execute(sql`${base},
    hit AS (SELECT * FROM sel WHERE wrong)
    SELECT (SELECT jsonb_build_object('checked',count(*) FILTER (WHERE url IS NOT NULL AND target_page IS NOT NULL),
        'known',count(at),'at',max(at)) FROM sel) AS state,(SELECT count(*)::int FROM hit) AS total,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('keyword',${termOf('x')},'other',NULL,'shared',NULL,
          'pages',jsonb_build_array(jsonb_build_object('url',x.url,'position',x.pos))) ORDER BY x.ord),'[]') FROM (
        SELECT hit.*,row_number() OVER (ORDER BY v DESC NULLS LAST,normalized,id) AS ord FROM hit
        ORDER BY ord LIMIT ${q.limit} OFFSET ${q.offset}) x) AS rows`)
  return Overlap.parse(rows[0])
}
export async function ownPages(tx: Tx, s: Scope, q: Paged & { filter: BulkFilter }) {
  const base = await selected(tx, s, q.filter, term)
  const { rows } = await tx.execute(sql`${base},${newestPages(s)},
    hit AS MATERIALIZED (SELECT sel.*,own.pages FROM sel JOIN page ON page.keyword_id=sel.id AND page.own_urls>1
      CROSS JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('url',u.url,'position',u.organic) ORDER BY u.organic) AS pages
        FROM (SELECT DISTINCT ON (data.rank_page(h.url)) h.url,h.organic
          FROM (SELECT 1) one JOIN ${hitsOf(s, 'page')} WHERE ${ownSql(s, sql`h.host`)}
          ORDER BY data.rank_page(h.url),h.organic LIMIT 10) u) own
      WHERE jsonb_array_length(own.pages)>1)
    SELECT (SELECT jsonb_build_object('checked',(SELECT count(*) FROM page),'known',count(at),'at',max(at)) FROM sel) AS state,
      (SELECT count(*)::int FROM hit) AS total,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('keyword',${termOf('x')},'other',NULL,'shared',NULL,'pages',x.pages)
          ORDER BY x.ord),'[]') FROM (
        SELECT hit.*,row_number() OVER (ORDER BY v DESC NULLS LAST,normalized,id) AS ord FROM hit
        ORDER BY ord LIMIT ${q.limit} OFFSET ${q.offset}) x) AS rows`)
  return Overlap.parse(rows[0])
}
// Pairs of keywords of one market, device and place whose first ten results are mostly the same.
export async function sameResults(tx: Tx, s: Scope, q: Paged & { filter: BulkFilter }) {
  const base = await selected(tx, s, q.filter, term)
  const { rows } = await tx.execute(sql`${base},${newestPages(s)},
    top AS MATERIALIZED (SELECT sel.*,page.day,page.profile,page.keyword_id,row_number() OVER (ORDER BY v DESC NULLS LAST,normalized,id) AS rank
      FROM sel JOIN page ON page.keyword_id=sel.id ORDER BY rank LIMIT ${overlapKeywords}),
    hits AS MATERIALIZED (SELECT DISTINCT top.rank,top.market,top.language,top.device,top.location,data.rank_page(h.url) AS url
      FROM top JOIN ${hitsOf(s, 'top')} AND h.organic<=10),
    pair AS MATERIALIZED (SELECT a.rank AS first,b.rank AS second,count(*)::int AS shared FROM hits a JOIN hits b
        ON b.url=a.url AND b.rank>a.rank AND (b.market,b.language,b.device,b.location)=(a.market,a.language,a.device,a.location)
      GROUP BY 1,2 HAVING count(*)>=${sharedResults})
    SELECT (SELECT jsonb_build_object('checked',count(*),'known',count(*),'at',max(at)) FROM top) AS state,
      (SELECT count(*)::int FROM pair) AS total,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('keyword',${termOf('a')},'other',${termOf('b')},'shared',x.shared,'pages','[]'::jsonb)
          ORDER BY x.ord),'[]') FROM (SELECT pair.*,row_number() OVER (ORDER BY shared DESC,first,second) AS ord FROM pair
          ORDER BY ord LIMIT ${q.limit} OFFSET ${q.offset}) x JOIN top a ON a.rank=x.first JOIN top b ON b.rank=x.second) AS rows`)
  return Overlap.parse(rows[0])
}

// By its ID or its phrase. One phrase is stored once for each market, device and place. Then the
// watched ones are meant, and the caller chooses if more than one of them is left.
export async function find(tx: Tx, s: Scope, reference: string) {
  const { rows } =
    await tx.execute(sql`WITH hit AS (SELECT id,market,language,device,location,created_at,
      CASE WHEN id::text=${reference.toLowerCase()} THEN 2 WHEN tracked THEN 1 ELSE 0 END AS fit
    FROM data.keyword WHERE workspace_id=${s.site} AND (id::text=${reference.toLowerCase()} OR normalized=${normalize(reference)}))
    SELECT id,concat_ws(' ',market,language,device,nullif(location,'')) AS name FROM hit
    WHERE fit=(SELECT max(fit) FROM hit) ORDER BY created_at,id LIMIT 10`)
  return z.array(z.object({ id: KeywordId, name: z.string() })).parse(rows)
}
export async function name(tx: Tx, s: Scope, id: KeywordId) {
  const { rows } = await tx.execute(
    sql`SELECT phrase FROM data.keyword WHERE workspace_id=${s.site} AND id=${id}`,
  )
  return z.string().optional().parse(rows[0]?.phrase)
}
const Point = z.object({
  at: number,
  position: z.int().nullable(),
  url: z.string().nullable(),
  depth: z.int(),
  source: z.enum(['file', 'manual', 'provider']),
})
// The last measurement of each UTC day, newest first.
export async function positions(
  tx: Tx,
  s: Scope,
  id: KeywordId,
  { from, until, limit }: { from?: number | undefined; until?: number | undefined; limit: number },
) {
  const { rows } =
    await tx.execute(sql`SELECT observed_at AS at,(obs->>'organic')::int AS position,obs->>'url' AS url,depth,source
    FROM (SELECT DISTINCT ON (observed_at/86400000) observed_at,source,depth,obs
      FROM (${positionSeries(s, id, from)}) series ${until === undefined ? sql`` : sql`WHERE observed_at<${until}`}
      ORDER BY observed_at/86400000 DESC,${newest}) daily ORDER BY observed_at DESC LIMIT ${limit}`)
  return z.array(Point).parse(rows)
}
// Every stored reading of the figures, newest first. Without one the figures the
// table shows, from research or the domain profile.
export async function figures(tx: Tx, s: Scope, id: KeywordId) {
  const Figure = z.array(z.object({ at: number, value: z.unknown() }))
  const ids = sql`ARRAY[${id}]::uuid[]`
  const known = await tx.execute(
    sql`SELECT observed_at AS at,value,supplier FROM (${knownMetrics(s, ids)}) x WHERE observed_at IS NOT NULL`,
  )
  // A series comes from one supplier, the one whose figures the table shows.
  const series = known.rows[0]?.supplier
    ? secondSeries(s, ids)
    : sql`SELECT observed_at,value FROM data.keyword_metrics(${s.site},${ids},true) ORDER BY ${newest} LIMIT 24`
  const { rows } = await tx.execute(sql`SELECT observed_at AS at,value FROM (${series}) series`)
  return Figure.parse(rows.length ? rows : known.rows)
}
// Days with a measurement, newest first. page: the full result page is still stored.
export async function days(tx: Tx, s: Scope, id: KeywordId) {
  const { rows } =
    await tx.execute(sql`SELECT to_char(to_timestamp(d*86400) AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,bool_or(page) AS page
    FROM (SELECT observed_at/86400000 AS d,true AS page FROM data.keyword_reading
        WHERE workspace_id=${s.site} AND keyword_id=${id} AND kind='serp'
      UNION ALL SELECT observed_at/86400000,false FROM data.keyword_positions(${s.site},ARRAY[${id}]::uuid[],NULL,NULL,NULL)) x
    GROUP BY d ORDER BY d DESC LIMIT 400`)
  return z.array(z.object({ day: z.string(), page: z.boolean() })).parse(rows)
}
export async function page(tx: Tx, s: Scope, id: KeywordId, from?: number) {
  const { rows } = await tx.execute(sql`SELECT observed_at AS at,source,value FROM data.keyword_reading
    WHERE workspace_id=${s.site} AND keyword_id=${id} AND kind='serp'
      ${from === undefined ? sql`` : sql`AND observed_at>=${from} AND observed_at<${from + 86400000}`}
    ORDER BY ${newest} LIMIT 1`)
  return z.object({ at: number, source: z.string(), value: z.unknown() }).optional().parse(rows[0])
}

// National keywords without figures or with old ones, the oldest first.
export async function outdated(
  tx: Tx,
  s: Scope,
  q: { filter: BulkFilter; olderThanDays: number; missing: boolean; limit: number },
) {
  const before = Date.now() - q.olderThanDays * 86400000
  const base = await selected(
    tx,
    s,
    q.filter,
    sql`k.id,k.location='' AS national,k.priority='high' AS wanted,${volume} AS v,
      CASE WHEN m.observed_at IS NOT NULL THEN greatest(m.observed_at,
        (SELECT max(r.fetched_at) FROM data.keyword sibling JOIN data.keyword_reading r
          ON r.workspace_id=sibling.workspace_id AND r.keyword_id=sibling.id AND r.kind='metrics'
          WHERE sibling.workspace_id=k.workspace_id AND sibling.normalized=k.normalized AND sibling.market=k.market
            AND sibling.language=k.language AND sibling.engine=k.engine AND sibling.location=k.location),
        (SELECT d.fetched_at FROM data.discovery_metric d WHERE k.location='' AND d.workspace_id=k.workspace_id
          AND d.market=k.market AND d.language=k.language AND d.key=data.rank_fold(k.normalized))) END AS at`,
    'figures',
  )
  const { rows } = await tx.execute(sql`${base},
    sel AS (SELECT *,(${q.missing} AND at IS NULL) OR at<${before} AS due FROM figures)
    SELECT (SELECT count(*)::int FROM sel) AS total,(SELECT count(*)::int FROM sel WHERE due AND national) AS due,
      (SELECT count(*)::int FROM sel WHERE due AND NOT national) AS unsuited,
      ARRAY(SELECT id FROM sel WHERE due AND national
        ORDER BY at NULLS FIRST,wanted DESC NULLS LAST,v DESC NULLS LAST,id LIMIT ${q.limit}) AS ids`)
  const { ids, ...state } = z
    .object({ total: z.int(), due: z.int(), unsuited: z.int(), ids: z.array(KeywordId) })
    .parse(rows[0])
  const found = new Map((await keywordsById(tx, s, ids)).map((keyword) => [keyword.id, keyword]))
  return { ...state, rows: ids.flatMap((id) => found.get(id) ?? []) }
}

// Figures of any phrases: of a saved keyword without a place, else of earlier research.
export async function stored(
  tx: Tx,
  s: Scope,
  q: { market: string; language: string; phrases: { normalized: string; key: string }[] },
) {
  const { rows } =
    await tx.execute(sql`WITH wanted AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(q.phrases)}::jsonb)
        AS x(normalized text,key text)),
    ids AS MATERIALIZED (SELECT DISTINCT ON (k.normalized) k.normalized,k.id FROM data.keyword k JOIN wanted w ON w.normalized=k.normalized
      WHERE k.workspace_id=${s.site} AND k.market=${q.market} AND k.language=${q.language} AND k.location=''
      ORDER BY k.normalized,k.created_at),
    known AS MATERIALIZED (${knownMetrics(s, sql`coalesce((SELECT array_agg(id) FROM ids),'{}')`)})
    SELECT w.normalized,coalesce(x.observed_at,d.measured_at) AS at,coalesce(x.value,jsonb_build_object('volume',d.volume,
        'difficulty',d.difficulty,'competition',d.competition,'cpc',CASE WHEN d.cpc_minor IS NULL THEN NULL
          ELSE jsonb_build_object('minor',d.cpc_minor,'currency',d.cpc_currency) END,'intent',d.intent,'trend',d.trend)
        || jsonb_strip_nulls(jsonb_build_object('serpLinks',d.serp_links,'additionalIntents',d.additional_intents))) AS value
    FROM wanted w LEFT JOIN ids ON ids.normalized=w.normalized LEFT JOIN known x ON x.keyword_id=ids.id
      LEFT JOIN LATERAL (${researched(s.site, q, sql`w.key`)}) d ON x.keyword_id IS NULL
    WHERE x.keyword_id IS NOT NULL OR d.measured_at IS NOT NULL`)
  return new Map(
    z
      .array(z.object({ normalized: z.string(), at: number, value: z.unknown() }))
      .parse(rows)
      .map((row) => [row.normalized, row]),
  )
}
