import { searchPosition } from './search-position.ts'
import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  buildAreaPoints,
  gridPointCount,
  LocalClicks,
  LocalCourse,
  LocalDay,
  LocalFigures,
  LocalSuggestions,
  type LocalDaysQuery,
  type LocalSuggestionQuery,
  localHoldDays,
  localPlacePage,
  localSeriesPage,
  LocalMeasurements,
  LocalSummary,
  type AreaGridConfig,
  type LocalCourseQuery,
  type LocalListQuery,
  type LocalSummaryQuery,
} from '@crawlfoundry/contracts/documents'
import { Market, normalize } from '@crawlfoundry/contracts/keywords'
import { marketNames } from '@crawlfoundry/contracts/market-domain'
import { membership, selected } from './keyword-insights.ts'
import { latestOrganic, volume } from './keyword-library.ts'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// Many grids at once. The rules are those of area-figures.ts and maps-figures.ts for the own domain or
// listing over the whole grid. tests/db/local-results.test.ts holds both against each other.

type Course = z.output<typeof LocalCourseQuery>
type Selection = Omit<z.output<typeof LocalSummaryQuery>, 'page'> &
  Partial<Pick<Course, 'series' | 'domain'>>
const kinds = sql`('areaMeasurement','mapsMeasurement')`
const maps = sql`d.kind='mapsMeasurement'`
const at = sql`(d.body->>'observedAt')::bigint`
const line = sql`CASE WHEN ${maps} THEN data.maps_scope(d.body) ELSE data.area_scope(d.body) END`

// Every measurement up to the last day, also those before the first one.
function chosen(s: Scope, q: Selection) {
  const rules: (SQL | '' | undefined)[] = [
    sql`d.workspace_id=${s.site} AND d.kind IN ${kinds} AND ${at}<${Date.parse(q.to) + 86_400_000}`,
    q.surface && sql`d.kind=${q.surface === 'maps' ? 'mapsMeasurement' : 'areaMeasurement'}`,
    q.phrase && sql`${searchPosition(sql`d.body->>'phrase'`, q.phrase)}>0`,
    q.location && sql`d.body#>>'{market,location}'=${q.location}`,
    q.device && sql`d.body#>>'{market,device}'=${q.device}`,
    q.business && sql`${maps} AND d.body#>>'{business,id}'=${q.business}`,
    q.domain && sql`(d.body->>'domain'=${q.domain} OR d.body->'rivals' @> to_jsonb(${q.domain}::text))`,
    q.series &&
      sql`${line}=(SELECT CASE WHEN x.kind='mapsMeasurement' THEN data.maps_scope(x.body) ELSE data.area_scope(x.body) END
        FROM data.document x WHERE x.workspace_id=${s.site} AND x.kind IN ${kinds} AND x.id=${q.series})`,
  ]
  return sql.join(rules.filter(Boolean) as SQL[], sql` AND `)
}

const readings = (domain?: string) =>
  sql`data.local_readings(d.kind,d.body,${domain ? sql`${domain}::text` : sql`d.body->>'domain'`})`
const deep = (point: SQL, depth: SQL) =>
  sql`${point}.checked IS NOT NULL AND (${point}.whole OR ${point}.checked>=${depth})`
const p = sql`p`
const o = sql`o`
const top = (depth: SQL) => sql`jsonb_build_object(
  'hits',count(*) FILTER (WHERE ${deep(p, depth)} AND p.rank<=${depth}),
  'eligible',count(*) FILTER (WHERE ${deep(p, depth)}))`
const figures = sql`jsonb_build_object('planned',count(*),'measured',count(p.checked),'found',count(p.rank),
  'top3',${top(sql`3`)},'top10',${top(sql`10`)},'average',avg(p.rank)::float8)`
// Points of both dates. A shorter list never makes a gain or a loss.
const both = (
  known: SQL,
  depth: SQL,
) => sql`jsonb_build_object('eligible',count(*) FILTER (WHERE ${known}),
  'current',count(*) FILTER (WHERE ${known} AND p.rank<=${depth}),
  'previous',count(*) FILTER (WHERE ${known} AND o.rank<=${depth}))`
const reached = (depth: SQL) => both(sql`${deep(p, depth)} AND ${deep(o, depth)}`, depth)

const place = sql`jsonb_build_object('surface',CASE WHEN ${maps} THEN 'maps' ELSE 'organic' END,
  'market',d.body#>'{market,market}','language',d.body#>'{market,language}','location',d.body#>'{market,location}',
  'business',CASE WHEN ${maps} THEN d.body->'business' END)`

const Courses = LocalCourse.pick({ total: true, items: true })
// The newest measurement of every series and interval, the series with the newest reading first.
export async function course(tx: Tx, s: Scope, q: Course) {
  const { rows } = await tx.execute(sql`WITH read AS (
      SELECT d.id,${at} AS at,md5(d.kind||(${line})::text) AS line,d.updated_at,
        date_trunc(${q.interval},to_timestamp(${at}/1000.0) AT TIME ZONE 'UTC')::date AS start
      FROM data.document d WHERE ${chosen(s, q)} AND ${at}>=${Date.parse(q.from)}
    ), kept AS (SELECT DISTINCT ON (line,start) * FROM read ORDER BY line,start,at DESC,updated_at DESC,id),
    page AS (SELECT line,max(at) AS newest FROM kept GROUP BY line
      ORDER BY newest DESC,line LIMIT ${localSeriesPage} OFFSET ${(q.page - 1) * localSeriesPage}),
    counted AS (SELECT page.newest,k.line,k.at,
        ${place}||jsonb_build_object('id',k.id,'phrase',d.body->'phrase','device',d.body#>'{market,device}') AS head,
        jsonb_build_object('from',k.start,'id',k.id,'observedAt',k.at,
          'figures',(SELECT ${figures} FROM ${readings(q.domain)} p)) AS point
      FROM kept k JOIN page USING (line) JOIN data.document d ON d.workspace_id=${s.site} AND d.id=k.id)
    SELECT (SELECT count(DISTINCT line)::integer FROM kept) AS total,
      coalesce((SELECT jsonb_agg(item ORDER BY newest DESC,line) FROM (SELECT newest,line,
        (array_agg(head ORDER BY at DESC))[1]||jsonb_build_object('points',jsonb_agg(point ORDER BY at)) AS item
        FROM counted GROUP BY newest,line) x),'[]') AS items`)
  return Courses.parse(rows[0])
}

const Summary = LocalSummary.pick({ total: true, items: true })
// The newest measurement of every keyword and device within the days, against the one before it.
export async function summary(tx: Tx, s: Scope, q: z.output<typeof LocalSummaryQuery>) {
  const { rows } = await tx.execute(sql`WITH read AS (
      SELECT d.id,${at} AS at,md5(d.kind||(${line})::text) AS line,row_number() OVER (
        PARTITION BY md5(d.kind||(${line})::text) ORDER BY ${at} DESC,d.updated_at DESC,d.id) AS pos,
        row_number() OVER (PARTITION BY d.kind,d.body->>'phrase',d.body->'market',d.body#>>'{business,id}'
          ORDER BY ${at} DESC,d.updated_at DESC,d.id) AS latest
      FROM data.document d WHERE ${chosen(s, q)}
    ), newest AS MATERIALIZED (SELECT r.line,r.id,r.at,${place} AS place,d.body->>'phrase' AS phrase,
        d.body#>>'{market,device}' AS device,(d.body->>'radiusM')::integer AS radius,b.id AS base,
        md5((${place}-'business'||jsonb_build_object('business',d.body#>'{business,id}'))::text) AS spot
      FROM read r JOIN data.document d ON d.workspace_id=${s.site} AND d.id=r.id
      LEFT JOIN read b ON b.line=r.line AND b.pos=2 WHERE r.latest=1 AND r.at>=${Date.parse(q.from)}),
    page AS (SELECT * FROM (SELECT spot,count(*)::integer AS series,count(DISTINCT phrase)::integer AS keywords,
        count(DISTINCT device)::integer AS devices,count(base)::integer AS compared,max(at) AS at,
        CASE WHEN min(radius)=max(radius) THEN min(radius) END AS radius,
        (array_agg(place ORDER BY at DESC,line))[1] AS place FROM newest GROUP BY spot) x
      ORDER BY place->>'location',place->>'surface',spot LIMIT ${localPlacePage} OFFSET ${(q.page - 1) * localPlacePage}),
    current AS MATERIALIZED (SELECT n.spot,n.line,p.* FROM newest n JOIN page USING (spot)
      JOIN data.document d ON d.workspace_id=${s.site} AND d.id=n.id CROSS JOIN LATERAL ${readings()} p),
    previous AS MATERIALIZED (SELECT n.line,p.* FROM newest n JOIN page USING (spot)
      JOIN data.document d ON d.workspace_id=${s.site} AND d.id=n.base CROSS JOIN LATERAL ${readings()} p),
    counted AS (SELECT spot,${figures} AS figures FROM current p GROUP BY spot),
    change AS (SELECT p.spot,jsonb_build_object(
        'found',${both(sql`p.checked IS NOT NULL AND o.checked IS NOT NULL AND (p.whole OR p.checked=o.checked)`, sql`1000`)},
        'top3',${reached(sql`3`)},'top10',${reached(sql`10`)}) AS change
      FROM current p JOIN previous o USING (line,lat,lon) GROUP BY p.spot)
    SELECT (SELECT count(DISTINCT spot)::integer FROM newest) AS total,
      coalesce((SELECT jsonb_agg(page.place||jsonb_build_object('keywords',keywords,'devices',devices,'series',series,
          'radiusM',radius,'observedAt',at,'figures',figures,'compared',compared,'change',change)
          ORDER BY page.place->>'location',page.place->>'surface',spot)
        FROM page JOIN counted USING (spot) LEFT JOIN change USING (spot)),'[]') AS items`)
  return Summary.parse(rows[0])
}

const term = (value: SQL) => sql`data.search_term(${value})`

// The names Search Console has for the countries.
const countries = {
  DE: 'DEU',
  AT: 'AUT',
  CH: 'CHE',
  GB: 'GBR',
  US: 'USA',
  CA: 'CAN',
  AU: 'AUS',
  IE: 'IRL',
  FR: 'FRA',
  ES: 'ESP',
  IT: 'ITA',
  NL: 'NLD',
  BE: 'BEL',
  PT: 'PRT',
} satisfies Record<Market['market'], string>

const Days = z.object({
  items: z
    .array(
      LocalDay.extend({
        figures: LocalFigures.extend({ share3: z.number().nullable(), share10: z.number().nullable() }),
      }),
    )
    .max(366),
  words: z.array(z.string()),
  markets: z.array(Market.shape.market),
})
// The figures of every stored grid are kept by local_grid_days.sql. The days only add them up.
export async function days(tx: Tx, s: Scope, { businessId, ...q }: LocalDaysQuery) {
  const rules = [
    q.location && sql`AND location=${q.location}`,
    q.device && sql`AND device=${q.device}`,
    q.market && sql`AND market=${q.market}`,
    businessId && sql`AND business=${businessId}`,
  ].filter(Boolean) as SQL[]
  const { rows } = await tx.execute(sql`WITH kept AS (
      SELECT DISTINCT ON (term,place,day) * FROM data.local_figure WHERE workspace_id=${s.site} AND surface=${q.surface}
        AND day>${q.from}::date-${localHoldDays}::integer AND day<=${q.to}::date ${sql.join(rules, sql` `)}
      ORDER BY term,place,day,observed_at DESC,updated_at DESC,document_id
    ), read AS MATERIALIZED (
      SELECT *,lead(day) OVER (PARTITION BY term,place ORDER BY day) AS replaced FROM kept
    ), dates AS (
      SELECT day,row_number() OVER (ORDER BY day) AS n FROM (
        SELECT day FROM kept WHERE day>=${q.from}::date
        UNION
        SELECT day+${localHoldDays}::integer FROM read
        WHERE (replaced IS NULL OR replaced>day+${localHoldDays}::integer)
          AND day+${localHoldDays}::integer BETWEEN ${q.from}::date AND ${q.to}::date
      ) x
    ), state AS (
      SELECT t.n,t.day AS date,r.*,max(r.planned) OVER (PARTITION BY t.n)::numeric/r.planned AS weight,
        lag(t.n) OVER w AS earlier,lag(r.grid) OVER w AS earlier_grid
      FROM read r CROSS JOIN LATERAL generate_series(0,least(r.replaced-r.day,${localHoldDays}::integer)-1) held
        JOIN dates t ON t.day=r.day+held
      WINDOW w AS (PARTITION BY r.term,r.place ORDER BY t.n)
    ), totals AS (
      SELECT n,date,min(day)+${localHoldDays}::integer-1 AS valid_through,count(DISTINCT term) AS keywords,count(*) AS series,count(*) FILTER (WHERE day=date) AS renewed,
        sum(measured) AS measured,sum(found) AS found,
        count(*) FILTER (WHERE earlier=n-1) AS stayed,bool_or(earlier=n-1 AND earlier_grid<>grid) AS moved,
        jsonb_build_object('planned',sum(planned),'measured',sum(measured),'found',sum(found),
          'top3',jsonb_build_object('hits',sum(hits3),'eligible',sum(deep3)),
          'top10',jsonb_build_object('hits',sum(hits10),'eligible',sum(deep10)),
          'average',(sum(ranks*weight)/nullif(sum(found*weight),0))::float8,
          'share3',(sum(hits3*weight)/nullif(sum(deep3*weight),0))::float8,
          'share10',(sum(hits10*weight)/nullif(sum(deep10*weight),0))::float8) AS figures
      FROM state GROUP BY n,date
    )
    SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('day',date,'validThrough',valid_through,'keywords',keywords,'series',series,'renewed',renewed,
        'figures',figures,'averageReason',CASE WHEN measured=0 THEN 'not_measured' WHEN found=0 THEN 'nothing_found' END,
        'keywordsChanged',previous IS NOT NULL AND (stayed<series OR stayed<previous),'gridChanged',coalesce(moved,false)) ORDER BY n)
      FROM (SELECT *,lag(series) OVER (ORDER BY n) AS previous FROM totals) x),'[]') AS items,
      ARRAY(SELECT DISTINCT term FROM state ORDER BY 1) AS words,
      ARRAY(SELECT DISTINCT market FROM state ORDER BY 1) AS markets`)
  return Days.parse(rows[0])
}

const Counted = LocalClicks.pick({
  scope: true,
  loaded: true,
  loadedAt: true,
  issue: true,
  canLoad: true,
  days: true,
})
// The stored figures of Search Console for these keywords, or why there are none.
export async function clicks(
  tx: Tx,
  s: Scope,
  { words, markets }: Pick<z.output<typeof Days>, 'words' | 'markets'>,
  { from, to }: Pick<LocalDaysQuery, 'from' | 'to'>,
) {
  const [market, second] = markets
  const land = market && !second ? countries[market] : null
  const { rows } =
    await tx.execute(sql`SELECT data.local_clicks(${s.site},${sql.param(words)}::text[],${land},
    ${from}::date,${to}::date) AS value,data.search_gap(${s.site},${to}::date) AS gap`)
  const row = z.object({ value: Counted.nullable(), gap: z.string() }).parse(rows[0])
  if (row.value) return row.value
  return row.gap === 'searchClosed'
    ? 'no_right'
    : row.gap === 'searchNotConnected'
      ? 'not_connected'
      : 'not_loaded'
}

// The list filter applies after merging, so it never hides another source of the same term.
export async function suggestions(tx: Tx, s: Scope, q: z.output<typeof LocalSuggestionQuery>) {
  const names = await membership(tx, s, 'list')
  const base = await selected(
    tx,
    s,
    {},
    sql`k.normalized AS word,k.phrase,${volume} AS volume,
    k.tracked OR ${latestOrganic} IS NOT NULL AS ranked,${names} AS lists`,
  )
  const domains = marketNames(s.domain)
  const { rows } = await tx.execute(sql`${base},
    rights AS MATERIALIZED (
      SELECT data.lends(${s.site},'rankings') AS ranks,data.lends(${s.site},'keywords') AS lists,
        data.lends(${s.site},'domains') AS domains
    ), library AS (
      SELECT word,phrase,volume,r.ranks AND k.ranked AS ranks,
        CASE WHEN r.lists THEN k.lists ELSE '{}'::text[] END AS lists,false AS domain
      FROM sel k CROSS JOIN rights r WHERE r.lists OR r.ranks AND k.ranked
    ), saved AS (
      SELECT ${term(sql`entry->>'phrase'`)} AS word,entry->>'phrase' AS phrase,
        (entry#>>'{stats,volume}')::bigint AS volume,false AS ranks,'{}'::text[] AS lists,true AS domain
      FROM data.domain_documents(${s.site},${sql.param(domains)}::text[],ARRAY['domainSnapshot'],
        ${new Date().toISOString().slice(0, 10)},1,10,NULL) d
      CROSS JOIN LATERAL jsonb_array_elements(d.body->'rows') entry
      WHERE (SELECT domains FROM rights) AND d.workspace_id=${s.site}
        AND EXISTS(SELECT FROM jsonb_array_elements(entry->'organic') hit
          CROSS JOIN LATERAL (SELECT split_part(hit->>'url','/',3) AS host) x
          WHERE x.host=d.body->>'domain' OR right(x.host,length(d.body->>'domain')+1)='.'||(d.body->>'domain'))
    ), merged AS (
      SELECT word,coalesce(min(phrase) FILTER (WHERE NOT domain),min(phrase)) AS phrase,
        coalesce(max(volume) FILTER (WHERE NOT domain),max(volume)) AS volume,
        array_remove(ARRAY[CASE WHEN bool_or(ranks) THEN 'rankings' END,
          CASE WHEN bool_or(cardinality(lists)>0) THEN 'lists' END,
          CASE WHEN bool_or(domain) THEN 'domain' END],NULL) AS sources
      FROM (SELECT * FROM library UNION ALL SELECT * FROM saved) x
      ${q.search ? sql`WHERE strpos(word,${normalize(q.search)})>0` : sql``}
      GROUP BY word ${q.list ? sql`HAVING bool_or(${q.list}=ANY(lists))` : sql``}
    ), matching AS (
      SELECT * FROM merged WHERE cardinality(sources)>0
      ${q.source ? sql`AND ${q.source}=ANY(sources)` : sql``}
    ), page AS (
      SELECT * FROM matching ORDER BY volume DESC NULLS LAST,word LIMIT ${q.limit} OFFSET ${q.offset}
    ), measured AS (
      SELECT DISTINCT term AS word FROM data.local_figure WHERE workspace_id=${s.site}
      ${q.surface ? sql`AND surface=${q.surface}` : sql``}
      ${q.location ? sql`AND location=${q.location}` : sql``}
      ${q.businessId ? sql`AND business=${q.businessId}` : sql``}
    )
    SELECT (SELECT count(*)::int FROM matching) AS total,coalesce(jsonb_agg(jsonb_build_object(
      'phrase',p.phrase,'sources',p.sources,'volume',p.volume,'measured',m.word IS NOT NULL,
      'volumeReason',CASE WHEN p.volume IS NULL THEN 'not_measured' END)
      ORDER BY p.volume DESC NULLS LAST,p.word),'[]') AS items
    FROM page p LEFT JOIN measured m USING(word)`)
  return LocalSuggestions.omit({ workspaceId: true }).parse(rows[0])
}

// Whether these measurements may leave Crawl Foundry. An unknown one may not.
export async function exportable(tx: Tx, s: Scope, ids: readonly string[]) {
  const { rows } =
    await tx.execute(sql`SELECT bool_and(d.id IS NOT NULL AND data.market_export(${s.site},
      jsonb_build_object('kind','area','id',d.id,'revision',d.version))) AS allowed
    FROM unnest(${sql.param(ids)}::uuid[]) x(id) LEFT JOIN data.document d ON d.workspace_id=${s.site} AND d.id=x.id`)
  return rows[0]?.allowed === true
}

const Listed = LocalMeasurements.pick({ total: true, items: true })
export async function list(tx: Tx, s: Scope, q: z.output<typeof LocalListQuery>) {
  const { rows } = await tx.execute(sql`WITH read AS (
      SELECT d.id,${at} AS at,d.updated_at FROM data.document d WHERE ${chosen(s, q)} AND ${at}>=${Date.parse(q.from)}
    ), page AS (SELECT * FROM read ORDER BY at DESC,updated_at DESC,id LIMIT ${q.limit} OFFSET ${q.offset})
    SELECT (SELECT count(*)::integer FROM read) AS total,
      coalesce((SELECT jsonb_agg(${place}||jsonb_build_object('id',d.id,'phrase',d.body->'phrase',
          'device',d.body#>'{market,device}','observedAt',page.at,'figures',(SELECT ${figures} FROM ${readings()} p))
          ORDER BY page.at DESC,page.updated_at DESC,page.id)
        FROM page JOIN data.document d ON d.workspace_id=${s.site} AND d.id=page.id),'[]') AS items`)
  return Listed.parse(rows[0])
}
// Stored measurements that have to stay in the app. None for a person.
export async function withheld(tx: Tx, s: Scope, id: string | null) {
  const { rows } = await tx.execute(sql`SELECT data.grids_withheld(${s.site},${id}::uuid) AS value`)
  return z.int().parse(rows[0]?.value)
}

// The newest measurement of each keyword and device of this grid since then. One with a point
// that never got its results replaces no new one.
export async function recent(tx: Tx, s: Scope, config: AreaGridConfig, since: number) {
  const { center, radiusM, grid, depth, market, language, location, business } = config
  // Two kinds of grids have nine points. Only the first one tells them apart.
  const [first] = buildAreaPoints(center, radiusM, grid)
  const same = {
    ...{ source: 'Local Tracking', domain: s.domain, center, radiusM, depth },
    market: { market, language, location },
    ...(business && { business: { id: business.id } }),
  }
  const { rows } = await tx.execute(sql`SELECT d.body->>'phrase' AS phrase,
      d.body#>>'{market,device}' AS device,max(${at}) AS at
    FROM data.document d WHERE d.workspace_id=${s.site}
      AND d.kind=${business ? 'mapsMeasurement' : 'areaMeasurement'} AND ${at}>=${since}
      AND d.body @> ${JSON.stringify(same)}::jsonb
      AND jsonb_array_length(d.body->'points')=${gridPointCount(grid)}
      AND d.body#>'{points,0}' @> ${JSON.stringify(first)}::jsonb
      AND NOT EXISTS(SELECT FROM jsonb_array_elements(d.body->'points') p
        WHERE jsonb_typeof(p->'urls') IS DISTINCT FROM 'array'
          AND jsonb_typeof(p->'result') IS DISTINCT FROM 'object')
    GROUP BY 1,2`)
  return z
    .array(z.object({ phrase: z.string(), device: z.string(), at: z.coerce.number().int() }))
    .parse(rows)
}

// The measurement of the same series before this one.
export async function before(tx: Tx, s: Scope, id: string) {
  const { rows } =
    await tx.execute(sql`SELECT x.id FROM data.document d JOIN data.document x ON x.workspace_id=d.workspace_id
      AND x.kind=d.kind AND x.id<>d.id AND (x.body->>'observedAt')::bigint<${at}
      AND CASE WHEN ${maps} THEN data.maps_scope(x.body)=data.maps_scope(d.body)
        ELSE data.area_scope(x.body)=data.area_scope(d.body) END
    WHERE d.workspace_id=${s.site} AND d.kind IN ${kinds} AND d.id=${id}
    ORDER BY (x.body->>'observedAt')::bigint DESC,x.updated_at DESC,x.id LIMIT 1`)
  return z.object({ id: z.uuid() }).optional().parse(rows[0])?.id
}
