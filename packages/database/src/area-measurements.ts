import { and, eq, ne, sql, desc, inArray, type SQL } from 'drizzle-orm'
import type { AreaMeasurement, DocumentId } from '@crawlfoundry/contracts/documents'
import { documents as d } from './schema.ts'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Keep result URLs out of the catalogue, including the database round trip.
// Match only complete host labels and preserve both source array orders.
export const areaProjection = sql<unknown>`(
  WITH domains AS MATERIALIZED (
    SELECT host,idx FROM jsonb_array_elements_text(jsonb_build_array(${d.body}->'domain') || (${d.body}->'rivals'))
    WITH ORDINALITY AS domain(host,idx)
  )
  SELECT jsonb_build_object(
    'domain',${d.body}->'domain','rivals',${d.body}->'rivals','phrase',${d.body}->'phrase',
    'market',jsonb_build_object(
      'market',${d.body}#>'{market,market}','location',${d.body}#>'{market,location}',
      'language',${d.body}#>'{market,language}','device',${d.body}#>'{market,device}',
      'engine',${d.body}#>'{market,engine}'),
    'center',jsonb_build_object('lat',${d.body}#>'{center,lat}','lon',${d.body}#>'{center,lon}'),
    'observedAt',${d.body}->'observedAt','radiusM',${d.body}->'radiusM','depth',${d.body}->'depth',
    'source',${d.body}->'source','sourceVersion',${d.body}->'sourceVersion',
    'points',(
    SELECT jsonb_agg(jsonb_build_object(
      'lat',p->'lat','lon',p->'lon',
      'checked',coalesce(jsonb_array_length(nullif(p->'urls','null'::jsonb)),0),
      'ranks',(
        SELECT jsonb_agg(best ORDER BY idx) FROM (
          SELECT domains.idx,min(hits.pos) best FROM domains
          LEFT JOIN (
            SELECT split_part(url,'/',3) AS host,pos
            FROM jsonb_array_elements_text(nullif(p->'urls','null'::jsonb)) WITH ORDINALITY AS results(url,pos)
          ) hits ON hits.host=domains.host OR right(hits.host,length(domains.host)+1)='.'||domains.host
          GROUP BY domains.idx
        ) ranks
      )
    ) ORDER BY n) FROM jsonb_array_elements(${d.body}->'points') WITH ORDINALITY AS locations(p,n)
  ))
)`

// The listings stay out of the catalogue. Every other field is the header itself.
export const mapsProjection = sql<unknown>`(
  ${d.body}-ARRAY['kind','places','points'] || jsonb_build_object('points',(
    SELECT jsonb_agg(jsonb_build_object('lat',p->'lat','lon',p->'lon',
      'checked',p#>'{result,checked}','rank',p#>'{result,rank}') ORDER BY n)
    FROM jsonb_array_elements(${d.body}->'points') WITH ORDINALITY AS locations(p,n)
  ))
)`

// Rank only the visible page's series. Inspect URLs for at most six samples
// per series and keep gaps distinct from observations with no top-ten hits.
export async function areaTrends(
  tx: Tx,
  s: Scope,
  ids: string[],
  filters: SQL | undefined,
  scope: SQL,
  at: SQL,
) {
  const seeds = tx
    .select({ scope: scope.as('series') })
    .from(d)
    .where(and(eq(d.workspaceId, s.site), eq(d.kind, 'areaMeasurement'), inArray(d.id, ids)))
  const window = sql`partition by ${scope} order by ${at} desc, ${d.updatedAt} desc, ${d.id}`
  const ranked = tx
    .select({
      id: d.id,
      series: sql<string>`first_value(${d.id}) over (${window})`.as('series'),
      pos: sql<number>`row_number() over (${window})`.as('pos'),
    })
    .from(d)
    .where(and(filters, inArray(scope, seeds)))
    .as('ranked')
  const host = sql`(${d.body}->>'domain')`
  const top10 = sql<number | null>`(
    SELECT round(avg(CASE WHEN EXISTS (
      SELECT FROM jsonb_array_elements_text(nullif(p->'urls','null'::jsonb)) WITH ORDINALITY AS r(url,n)
      WHERE n<=10 AND (split_part(url,'/',3)=${host} OR right(split_part(url,'/',3),length(${host})+1)='.'||${host})
    ) THEN 100 ELSE 0 END))::int
    FROM jsonb_array_elements(${d.body}->'points') p
    WHERE jsonb_array_length(nullif(p->'urls','null'::jsonb))>=10
  )`
  const rows = await tx
    .select({ series: ranked.series, share: top10 })
    .from(d)
    .innerJoin(ranked, eq(d.id, ranked.id))
    .where(and(eq(d.workspaceId, s.site), eq(d.kind, 'areaMeasurement'), sql`${ranked.pos}<=6`))
    .orderBy(desc(ranked.pos))
  const trends = new Map<string, (number | null)[]>()
  for (const { series, share } of rows) {
    const values = trends.get(series) ?? []
    values.push(share)
    trends.set(series, values)
  }
  return trends
}

export async function duplicateArea(tx: Tx, s: Scope, id: DocumentId, body: AreaMeasurement) {
  const header = JSON.stringify({ ...body, points: undefined })
  const match = await tx
    .select({ id: d.id })
    .from(d)
    .where(
      and(
        eq(d.workspaceId, s.site),
        eq(d.kind, 'areaMeasurement'),
        ne(d.id, id),
        sql`${d.body}->'observedAt'=${String(body.observedAt)}::jsonb
        AND data.area_scope(${d.body})=data.area_scope(${header}::jsonb)`,
      ),
    )
    .limit(1)
  return match.length > 0
}
