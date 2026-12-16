import { and, eq, ne, sql } from 'drizzle-orm'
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
