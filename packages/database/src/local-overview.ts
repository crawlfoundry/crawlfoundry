import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import {
  areaMaxRadiusM,
  AreaDeviceList,
  AreaPosition,
  buildAreaPoints,
  mapsZoom,
  type AreaSchedule,
  DocumentId,
  localHoldDays,
  localOverviewCourse,
  localOverviewRows,
  LocalOverviewPlace,
  LocalOverviewRow,
  MapsBusiness,
  type LocalSurface,
} from '@crawlfoundry/contracts/documents'
import { Market } from '@crawlfoundry/contracts/keywords'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// The places of the local rankings and the keywords of one of them. The figures come from
// data.local_figure, documents are only opened where their points are shown or compared.

const Spot = z.object({
  market: Market.shape.market,
  location: z.string(),
  business: z.uuid().nullable(),
  devices: AreaDeviceList,
  // The newest measurement.
  document: DocumentId,
})
// Same fingerprints as data.local_figure_of, including all points in any order.
export async function fingerprints(tx: Tx, schedules: readonly AreaSchedule[]) {
  if (!schedules.length) return []
  const grids = schedules.flatMap(({ id, config }) => {
    const { market, location, language, engine, center, radiusM, depth, business } = config
    const points = buildAreaPoints(center, radiusM, config.grid)
    return config.devices.map((device) => ({
      id,
      market: { market, location, language, engine, device },
      business: business?.id,
      center,
      radiusM,
      depth,
      zoom: business && mapsZoom(config, device),
      points,
    }))
  })
  const { rows } = await tx.execute(sql`SELECT id,market->>'device' AS device,
      md5(jsonb_build_array(market,business)::text) ||
      md5(jsonb_build_array(center,"radiusM",depth,zoom)::text ||
        (SELECT string_agg(lat||' '||lon,',' ORDER BY lat COLLATE "C",lon COLLATE "C")
         FROM jsonb_to_recordset(points) p(lat text,lon text))) AS fingerprint
    FROM jsonb_to_recordset(${JSON.stringify(grids)}::jsonb)
      g(id text,market jsonb,business jsonb,center jsonb,"radiusM" jsonb,depth jsonb,zoom jsonb,points jsonb)`)
  const Grid = z.object({ id: z.uuid(), device: Market.shape.device, fingerprint: z.string() })
  return z.array(Grid).parse(rows)
}
// Keep measurements outside active grids together at their original place.
export async function spots(tx: Tx, s: Scope, surface: LocalSurface, active: string[]) {
  const { rows } = await tx.execute(sql`SELECT market,location,business,
      array_agg(DISTINCT device ORDER BY device DESC) AS devices,
      (array_agg(document_id ORDER BY observed_at DESC,document_id))[1] AS document
    FROM data.local_figure WHERE workspace_id=${s.site} AND surface=${surface}
      AND (place||grid)<>ALL(${sql.param(active)}::text[])
    GROUP BY market,location,business ORDER BY location,market,business`)
  return z.array(Spot).parse(rows)
}

// Where a measurement belongs to.
export async function spotOf(tx: Tx, s: Scope, surface: LocalSurface, id: string) {
  const { rows } =
    await tx.execute(sql`SELECT market,location,business,device,term,place||grid AS fingerprint
    FROM data.local_figure WHERE workspace_id=${s.site} AND surface=${surface} AND document_id=${id}`)
  return Spot.omit({ devices: true, document: true })
    .extend({ device: Market.shape.device, term: z.string(), fingerprint: z.string() })
    .optional()
    .parse(rows[0])
}

const Head = z.object({
  id: DocumentId,
  language: Market.shape.language,
  center: AreaPosition,
  radiusM: z.int().positive().max(areaMaxRadiusM),
  depth: z.int().positive(),
  points: z.int().positive(),
  business: MapsBusiness.nullable(),
})
export async function heads(tx: Tx, s: Scope, ids: readonly string[]) {
  if (!ids.length) return []
  const { rows } = await tx.execute(sql`SELECT d.id,d.body#>>'{market,language}' AS language,
      d.body->'center' AS center,d.body->'radiusM' AS "radiusM",d.body->'depth' AS depth,
      jsonb_array_length(d.body->'points') AS points,d.body->'business' AS business
    FROM data.document d WHERE d.workspace_id=${s.site} AND d.id=ANY(${sql.param(ids)}::uuid[])`)
  return z.array(Head).parse(rows)
}

export type OverviewCard = {
  key: string
  market: string
  location: string
  business: string | null
  device: string
  // The keywords of the grid, null for everything measured there.
  terms: string[] | null
  // How deep the grid looks. Ten is the first page, however many organic results Google shows there.
  depth: number
  // Imported measurements of other keywords belong here too.
  imports: boolean
  fingerprint: string | null
  excluded: string[]
}

// Page one of the organic results, any place on the list of Google Maps.
const goal = (surface: LocalSurface) => {
  if (surface === 'maps') return { hits: sql`f.found`, eligible: sql`f.measured`, depth: 1000 }
  // Lists of a deeper reading at the same place are long enough and counted as they are.
  const page = sql`c.depth<=10 AND f.deep10<f.measured`
  return {
    hits: sql`CASE WHEN ${page} THEN f.found ELSE f.hits10 END`,
    eligible: sql`CASE WHEN ${page} THEN f.measured ELSE f.deep10 END`,
    depth: 10,
  }
}

// pos 1 is the newest reading of a keyword. turn counts within one grid, so 2 is the one before it.
function kept(s: Scope, surface: LocalSurface, cards: readonly OverviewCard[]) {
  const { hits, eligible } = goal(surface)
  return sql`card AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(${JSON.stringify(cards)}::jsonb)
      c(key text,market text,location text,business text,device text,terms text[],depth integer,imports boolean,
        fingerprint text,excluded text[])),
    stored AS MATERIALIZED (SELECT c.key,c.terms,c.imports,c.depth,f.*,${hits} AS hits,${eligible} AS eligible,
        row_number() OVER (PARTITION BY c.key,f.term ORDER BY f.observed_at DESC,f.updated_at DESC,f.document_id) AS pos
      FROM card c JOIN data.local_figure f ON f.market=c.market AND f.location=c.location AND f.device=c.device
        AND f.business IS NOT DISTINCT FROM c.business
        AND CASE WHEN c.fingerprint IS NULL THEN (f.place||f.grid)<>ALL(c.excluded)
          ELSE (f.place||f.grid)=c.fingerprint END
      WHERE f.workspace_id=${s.site} AND f.surface=${surface}),
    shown AS MATERIALIZED (SELECT key,term FROM stored n WHERE pos=1 AND (terms IS NULL OR term=ANY(terms) OR imports
      AND EXISTS(SELECT FROM data.document d WHERE d.workspace_id=${s.site} AND d.id=n.document_id
        AND d.body->>'source'<>'Local Tracking'))),
    kept AS MATERIALIZED (SELECT stored.*,
        row_number() OVER (PARTITION BY key,term,place,grid ORDER BY pos) AS turn,
        lead(day) OVER (PARTITION BY key,term ORDER BY pos DESC) AS replaced
      FROM stored JOIN shown USING (key,term))`
}
const figures = (alias: SQL, total = false) => {
  const of = (name: string) =>
    total ? sql`sum(${alias}.${sql.raw(name)})` : sql`${alias}.${sql.raw(name)}`
  return sql`jsonb_build_object('planned',${of('planned')},'measured',${of('measured')},'found',${of('found')},
    'top3',jsonb_build_object('hits',${of('hits3')},'eligible',${of('deep3')}),
    'top10',jsonb_build_object('hits',${of('hits10')},'eligible',${of('deep10')}),
    'average',(${of('ranks')}::numeric/nullif(${of('found')},0))::float8)`
}
const readings = (doc: SQL) => sql`data.local_readings(${doc}.kind,${doc}.body,${doc}.body->>'domain')`
// Points of both dates whose lists tell. A gap or a shorter list is never a loss, unless it is the
// whole first page.
const known = (depth: number) =>
  depth > 100
    ? sql`p.checked IS NOT NULL AND o.checked IS NOT NULL`
    : sql`least(p.checked,o.checked)>=CASE WHEN n.depth<=10 THEN 1 ELSE ${depth}::integer END
        AND p.checked IS NOT NULL AND o.checked IS NOT NULL`
const moved = (depth: number) => sql`(count(*) FILTER (WHERE ${known(depth)} AND p.rank<=${depth})
  -count(*) FILTER (WHERE ${known(depth)} AND o.rank<=${depth}))::integer`

const CardFigures = LocalOverviewPlace.pick({
  key: true,
  measured: true,
  observedAt: true,
  figures: true,
  change: true,
  course: true,
}).extend({
  terms: z.array(z.string()),
})
export async function cards(tx: Tx, s: Scope, surface: LocalSurface, all: readonly OverviewCard[]) {
  if (!all.length) return []
  const { depth } = goal(surface)
  const { rows } = await tx.execute(sql`WITH ${kept(s, surface, all)},
    newest AS (SELECT n.key,count(*)::integer AS measured,max(n.observed_at) AS at,${figures(sql`n`, true)} AS figures,
        jsonb_agg(n.term) AS terms
      FROM kept n WHERE n.pos=1 GROUP BY n.key),
    pair AS (SELECT n.key,CASE WHEN n.eligible=n.planned AND e.eligible=e.planned THEN n.hits-e.hits ELSE (
          SELECT ${moved(depth)} FROM data.document x CROSS JOIN LATERAL ${readings(sql`x`)} p
            JOIN data.document y ON y.workspace_id=x.workspace_id AND y.id=e.document_id
            JOIN LATERAL ${readings(sql`y`)} o ON o.lat=p.lat AND o.lon=p.lon
          WHERE x.workspace_id=${s.site} AND x.id=n.document_id) END AS points
      FROM kept n JOIN kept e USING (key,term,place,grid)
      WHERE n.pos=1 AND e.turn=2 AND e.observed_at<n.observed_at),
    change AS (SELECT key,jsonb_build_object('series',count(*),'points',sum(points)) AS change FROM pair GROUP BY key),
    dates AS (SELECT key,day FROM (SELECT key,day,row_number() OVER (PARTITION BY key ORDER BY day DESC) AS n
      FROM (SELECT DISTINCT key,day FROM kept) x) y WHERE n<=${localOverviewCourse}),
    course AS (SELECT key,jsonb_agg(jsonb_build_object('day',day,'share',share) ORDER BY day) AS course FROM (
      SELECT d.key,d.day,sum(k.hits)::float8/nullif(sum(k.eligible),0) AS share FROM dates d JOIN kept k ON k.key=d.key
        AND k.day<=d.day AND d.day-k.day<${localHoldDays}::integer AND (k.replaced IS NULL OR k.replaced>d.day)
      GROUP BY d.key,d.day) x GROUP BY key)
    SELECT key,measured,terms,at::float8 AS "observedAt",figures,change,course
    FROM newest JOIN course USING (key) LEFT JOIN change USING (key)`)
  return z.array(CardFigures).parse(rows)
}

const Row = LocalOverviewRow.omit({ planned: true }).extend({ term: z.string() })
// The keywords of one place by name. The caller puts those of the grid in their own order.
export async function rows(
  tx: Tx,
  s: Scope,
  surface: LocalSurface,
  card: OverviewCard,
  page: { limit: number; offset: number } = { limit: localOverviewRows, offset: 0 },
) {
  const { depth } = goal(surface)
  const result = await tx.execute(sql`WITH ${kept(s, surface, [card])},
    chosen AS (SELECT n.*,o.document_id AS base,o.observed_at AS base_at
      FROM kept n LEFT JOIN kept o ON o.term=n.term AND o.place=n.place AND o.grid=n.grid AND o.turn=2
        AND o.observed_at<n.observed_at
      WHERE n.pos=1 ORDER BY n.term<>ALL(coalesce(n.terms,'{}')),array_position(n.terms,n.term),n.term
      LIMIT ${page.limit} OFFSET ${page.offset})
    SELECT n.term,d.body->>'phrase' AS phrase,n.document_id AS id,n.observed_at::float8 AS "observedAt",
      ${figures(sql`n`)} AS figures,
      (SELECT jsonb_agg(jsonb_build_object('checked',p.checked,'rank',p.rank) ORDER BY p.n)
        FROM ${readings(sql`d`)} WITH ORDINALITY p(lat,lon,whole,checked,rank,n)) AS points,
      CASE WHEN n.base IS NOT NULL THEN (SELECT jsonb_build_object('id',n.base,'observedAt',n.base_at,
          'matched',count(*) FILTER (WHERE p.rank IS NOT NULL AND o.rank IS NOT NULL),
          'current',avg(p.rank) FILTER (WHERE o.rank IS NOT NULL),
          'previous',avg(o.rank) FILTER (WHERE p.rank IS NOT NULL),'points',${moved(depth)})
        FROM ${readings(sql`d`)} p JOIN data.document b ON b.workspace_id=d.workspace_id AND b.id=n.base
          JOIN LATERAL ${readings(sql`b`)} o ON o.lat=p.lat AND o.lon=p.lon) END AS change,
      (SELECT jsonb_build_object('name',name,'own',own,'points',points) FROM (
        SELECT min(name) AS name,bool_or(rank=1) IS TRUE AS own,count(*)::integer AS points FROM (
          SELECT ${
            surface === 'maps'
              ? sql`entry->>'name' AS name,coalesce('c'||(entry->>'cid'),'p'||(entry->>'placeId'),
                  'i'||(p#>>'{result,places,0}')) AS identity,(p#>>'{result,rank}')::integer AS rank`
              : sql`regexp_replace(host,'^www\\.','') AS name,
                CASE WHEN host=d.body->>'domain' OR right(host,length(d.body->>'domain')+1)='.'||(d.body->>'domain')
                  THEN 1 END AS rank`
          } FROM jsonb_array_elements(d.body->'points') p ${
            surface === 'maps'
              ? sql`CROSS JOIN LATERAL (SELECT d.body->'places'->((p#>>'{result,places,0}')::int) AS entry) listing`
              : sql`CROSS JOIN LATERAL split_part(p->'urls'->>0,'/',3) host`
          }) first
        WHERE name IS NOT NULL GROUP BY ${surface === 'maps' ? sql`identity` : sql`name`} ORDER BY points DESC,own DESC,name LIMIT 1) most) AS leader,
      (SELECT jsonb_agg(jsonb_build_object('day',day,'average',average) ORDER BY day) FROM (
        SELECT DISTINCT ON (k.day) k.day,(k.ranks::numeric/nullif(k.found,0))::float8 AS average FROM kept k
        WHERE k.term=n.term AND k.place=n.place AND k.grid=n.grid ORDER BY k.day DESC,k.turn
        LIMIT ${localOverviewCourse}) x) AS course
    FROM chosen n JOIN data.document d ON d.workspace_id=${s.site} AND d.id=n.document_id
    ORDER BY n.term<>ALL(coalesce(n.terms,'{}')),array_position(n.terms,n.term),n.term`)
  return z.array(Row).parse(result.rows)
}
