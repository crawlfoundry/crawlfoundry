import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { type KeywordId, Reading, type KeywordRow } from '@crawlfoundry/contracts/keywords'
import { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// What the second supplier measured for keywords (data_suppliers.sql). Reading it follows the rules of
// the table: nothing of it leaves for a program before its operator allows that.

// A reading names its supplier only when it is the second one.
export const secondName = sql`CASE WHEN supplier IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('supplier',supplier) END`

const leads = (s: Scope) => sql`(SELECT app.leading_supplier(${s.site},'keywordMetrics'))`
// The latest answer with data for each keyword, whichever device it was asked for, also from a research
// (supplier_ideas.sql). history: all of them. places: also for keywords with a place, which rankings
// show with national figures.
export function secondMetrics(s: Scope, ids: SQL, { history = false, places = false } = {}) {
  const wanted = sql`k.workspace_id=${s.site} AND (${ids} IS NULL OR k.id=ANY(${ids}))${places ? sql`` : sql` AND k.location=''`}`
  return sql`SELECT ${history ? sql`` : sql`DISTINCT ON (keyword_id)`} * FROM (
   SELECT k.id AS keyword_id,v.observed_at,v.supplier,v.value
   FROM data.keyword k JOIN data.keyword o ON o.workspace_id=k.workspace_id AND o.normalized=k.normalized AND o.market=k.market
     AND o.language=k.language AND o.engine=k.engine AND o.location=k.location
   JOIN data.supplier_metric v ON v.workspace_id=o.workspace_id AND v.keyword_id=o.id AND v.value IS NOT NULL
   WHERE ${wanted}
   UNION ALL
   SELECT k.id,i.measured_at,i.supplier,jsonb_build_object('volume',i.volume,'difficulty',i.difficulty,
     'competition',i.competition,'cpc',NULL,'intent',i.intent,'trend',i.trend)
     || CASE WHEN i.additional_intents IS NULL THEN '{}'::jsonb
       ELSE jsonb_build_object('additionalIntents',i.additional_intents) END
   FROM data.keyword k JOIN data.supplier_idea i ON i.workspace_id=k.workspace_id AND i.market=k.market
     AND i.language=k.language AND i.key=data.rank_fold(k.normalized) AND i.volume IS NOT NULL
   WHERE ${wanted}) answers
   ORDER BY keyword_id,observed_at DESC`
}

// Its answers over time, newest first.
export const secondSeries = (s: Scope, ids: SQL) =>
  sql`SELECT 'metrics'::text AS kind,observed_at,'provider'::text AS source,value,supplier
   FROM (${secondMetrics(s, ids, { history: true })}) v ORDER BY observed_at DESC LIMIT 24`

// Its answer (x) beats the known volume where none is known or where it leads and nobody entered one later.
const beats = (s: Scope, volume: SQL) => sql`x.keyword_id IS NOT NULL AND (${volume} IS NULL
       OR (${leads(s)}=x.supplier AND NOT EXISTS(SELECT FROM data.keyword_reading r
         WHERE r.workspace_id=${s.site} AND r.keyword_id=x.keyword_id AND r.kind='metrics' AND r.source<>'provider'
           AND r.observed_at>x.observed_at))) IS TRUE`

// Its answer counts as a whole where it leads or where no other source knows a volume. Figures of
// two suppliers never mix in one reading, and what a person entered later stays. Where it leads and
// may not leave for a program, there is no value at all (supplier_consent.sql).
function withSecond(s: Scope, ids: SQL, first: SQL) {
  return sql`SELECT keyword_id,'metrics'::text AS kind,
   CASE WHEN wins THEN second_at ELSE observed_at END AS observed_at,
   CASE WHEN wins THEN 'provider' ELSE source END AS source,
   CASE WHEN NOT wins THEN volume_at WHEN second->>'volume' IS NOT NULL THEN second_at END AS volume_at,
   CASE WHEN NOT wins THEN value WHEN value ? 'serpTypes'
     THEN second || jsonb_build_object('serpTypes',value->'serpTypes') ELSE second END AS value,
   CASE WHEN wins THEN supplier END AS supplier,
   -- The difficulty of both suppliers is measured differently, so only one scale counts at a time.
   coalesce(CASE WHEN wins THEN second->>'difficulty' IS NOT NULL AND ${leads(s)}<>supplier
       AND bool_or(NOT wins AND value->>'difficulty' IS NOT NULL) OVER ()
     ELSE value->>'difficulty' IS NOT NULL AND ${leads(s)}<>'dataforseo' AND bool_or(wins) OVER () END,false) AS other_scale
  FROM (SELECT coalesce(f.keyword_id,x.keyword_id) AS keyword_id,f.observed_at,f.source,f.volume_at,f.value,
     x.observed_at AS second_at,x.supplier,x.value AS second,
     ${beats(s, sql`f.value->>'volume'`)} AS wins
    FROM (${first}) f FULL JOIN (${secondMetrics(s, ids)}) x ON x.keyword_id=f.keyword_id) both_sources
  WHERE keyword_id NOT IN (SELECT w.keyword_id FROM data.withheld_supplied_keywords(${s.site}) w WHERE w.leads)`
}

// Only its answers, for the choice of a person.
const onlySecond = (s: Scope, ids: SQL) =>
  sql`SELECT keyword_id,'metrics'::text AS kind,observed_at,'provider'::text AS source,
   CASE WHEN value->>'volume' IS NOT NULL THEN observed_at END AS volume_at,value,supplier,false AS other_scale
  FROM (${secondMetrics(s, ids)}) x`

// What was measured, bought or entered for the keyword itself.
const ownMetrics = (s: Scope, ids: SQL) =>
  sql`SELECT keyword_id,observed_at,source,value,
     CASE WHEN value->>'volume' IS NOT NULL THEN observed_at END AS volume_at
   FROM data.keyword_metrics(${s.site},${ids})`
// The same with the second supplier, without figures from research or the domain profile.
export const comparedMetrics = (s: Scope, ids: SQL) => withSecond(s, ids, ownMetrics(s, ids))
// Volumes for rankings, each with its source and day. first: keyword_id, volume, cpc_minor,
// cpc_currency and for both figures _source and _at. The second supplier names no currency for its
// click price, so that one stays with the first.
export const withSecondVolume = (s: Scope, ids: SQL, first: SQL) =>
  sql`SELECT keyword_id,cpc_minor,cpc_currency,cpc_source,cpc_at,
    CASE WHEN (SELECT data.second_volumes_held(${s.site})) THEN NULL WHEN wins THEN second ELSE volume END AS volume,
    CASE WHEN wins THEN 'provider' ELSE volume_source END AS volume_source,
    CASE WHEN wins THEN second_at ELSE volume_at END AS volume_at,CASE WHEN wins THEN supplier END AS volume_supplier
  FROM (SELECT coalesce(f.keyword_id,x.keyword_id) AS keyword_id,f.volume,f.volume_source,f.volume_at,
      f.cpc_minor,f.cpc_currency,f.cpc_source,f.cpc_at,(x.value->>'volume')::bigint AS second,
      x.observed_at AS second_at,x.supplier,${beats(s, sql`f.volume`)} AS wins
    FROM (${first}) f FULL JOIN (${secondMetrics(s, ids, { places: true })}) x ON x.keyword_id=f.keyword_id) both_volumes`

// The displayed source and time belong to the same primary reading. Smart lists
// need a separate timestamp for the volume, which may come from a fallback.
function fillMetrics(primary: SQL, fallback: SQL) {
  return sql`SELECT coalesce(p.keyword_id,f.keyword_id) AS keyword_id,'metrics'::text AS kind,
   coalesce(p.observed_at,f.observed_at) AS observed_at,coalesce(p.source,f.source) AS source,
   coalesce(p.volume_at,CASE WHEN f.value->>'volume' IS NOT NULL THEN f.observed_at END) AS volume_at,
   CASE WHEN f.keyword_id IS NULL THEN p.value WHEN p.keyword_id IS NULL THEN f.value
     ELSE f.value || jsonb_strip_nulls(p.value - 'trend') || jsonb_build_object('trend',
       CASE WHEN jsonb_array_length(p.value->'trend')>0 THEN p.value->'trend' ELSE f.value->'trend' END)
   END AS value
  FROM (${primary}) p FULL JOIN (${fallback}) f ON f.keyword_id=p.keyword_id`
}
// Fill gaps from research of the same website, market and language, then from
// the customer's domain profile. A known value (including zero) always wins.
// Both sources are national, so a keyword with a place gets neither.
// supplier: only the figures of this one.
export function knownMetrics(s: Scope, ids: SQL, supplier?: DataSupplier) {
  if (supplier === 'seranking') return onlySecond(s, ids)
  const research = sql`SELECT k.id AS keyword_id,d.measured_at AS observed_at,'file'::text AS source,jsonb_build_object(
     'volume',d.volume,'difficulty',d.difficulty,'competition',d.competition,
     'cpc',CASE WHEN d.cpc_minor IS NULL THEN NULL ELSE jsonb_build_object('minor',d.cpc_minor,'currency',d.cpc_currency) END,
     'intent',d.intent,'trend',d.trend)
     || CASE WHEN d.serp_links IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('serpLinks',d.serp_links) END AS value
   FROM data.keyword k JOIN data.discovery_metric d ON d.workspace_id=k.workspace_id AND d.market=k.market
     AND d.language=k.language AND d.key=data.rank_fold(k.normalized)
   WHERE k.workspace_id=${s.site} AND k.location='' AND (${ids} IS NULL OR k.id=ANY(${ids}))
     AND (d.volume IS NOT NULL OR d.difficulty IS NOT NULL OR d.competition IS NOT NULL
       OR d.cpc_minor IS NOT NULL OR d.intent IS NOT NULL OR d.serp_links IS NOT NULL OR jsonb_array_length(d.trend)>0)`
  const domain = sql`SELECT keyword_id::uuid AS keyword_id,observed_at,'provider'::text AS source,
     jsonb_build_object('volume',value->'volume','difficulty',value->'difficulty','competition',value->'competition',
       'cpc',value->'cpc','intent',value->'intent','trend',coalesce(value->'trend','[]'::jsonb))
     || CASE WHEN jsonb_typeof(value->'serpTypes')='array' THEN jsonb_build_object('serpTypes',value->'serpTypes') ELSE '{}'::jsonb END
     || CASE WHEN jsonb_typeof(value->'serpLinks')='object' THEN jsonb_build_object('serpLinks',value->'serpLinks') ELSE '{}'::jsonb END AS value
   FROM data.domain_keyword_stats(${s.site},${ids})`
  const first = fillMetrics(fillMetrics(ownMetrics(s, ids), research), domain)
  return supplier === 'dataforseo'
    ? sql`SELECT f.*,NULL::text AS supplier,false AS other_scale FROM (${first}) f`
    : withSecond(s, ids, first)
}

const Metrics = Reading.options[0]
const reading = sql`jsonb_build_object('kind','metrics','observedAt',observed_at,'source',source,
 'costCents',CASE WHEN source='provider' THEN NULL ELSE 0 END,'value',value)||${secondName}`
const listed = (ids: string[]) => sql`${sql.param(ids)}::uuid[]`
async function readings(tx: Tx, known: SQL) {
  const { rows } = await tx.execute(sql`SELECT keyword_id AS id,${reading} AS obs FROM (${known}) known`)
  return new Map(
    z
      .array(z.object({ id: z.string(), obs: Metrics }))
      .parse(rows)
      .map(({ id, obs }) => [id, obs]),
  )
}

// What stands beside the figures on the screen, once both suppliers measured keywords here. With one
// supplier nothing is added and everything stays as it was.
export async function supplied(tx: Tx, s: Scope, items: Pick<KeywordRow, 'id' | 'metrics'>[]) {
  const found = await tx.execute(sql`SELECT ${leads(s)} AS leading
   WHERE (EXISTS(SELECT FROM data.supplier_metric WHERE workspace_id=${s.site} AND value IS NOT NULL)
     OR EXISTS(SELECT FROM data.supplier_idea i JOIN data.keyword k ON k.workspace_id=i.workspace_id AND k.market=i.market
       AND k.language=i.language AND data.rank_fold(k.normalized)=i.key AND k.location=''
       WHERE i.workspace_id=${s.site} AND i.volume IS NOT NULL))
    AND (EXISTS(SELECT FROM data.keyword_reading WHERE workspace_id=${s.site} AND kind='metrics')
     OR EXISTS(SELECT FROM data.discovery_metric WHERE workspace_id=${s.site}))`)
  if (!found.rows.length) return undefined
  const { leading } = z.object({ leading: DataSupplier }).parse(found.rows[0])
  const ids = listed(items.map(({ id }) => id))
  const first = await readings(tx, knownMetrics(s, ids, 'dataforseo'))
  const second = await readings(tx, onlySecond(s, ids))
  const asked =
    await tx.execute(sql`SELECT DISTINCT ON (k.id) k.id,v.observed_at::float8 AS at,v.value IS NULL AS silent
   FROM data.keyword k JOIN data.keyword o ON o.workspace_id=k.workspace_id AND o.normalized=k.normalized AND o.market=k.market
     AND o.language=k.language AND o.engine=k.engine AND o.location=k.location
   JOIN data.supplier_metric v ON v.workspace_id=o.workspace_id AND v.keyword_id=o.id
   WHERE k.workspace_id=${s.site} AND k.id=ANY(${ids}) ORDER BY k.id,v.observed_at DESC`)
  const silent = new Map(
    z
      .array(z.object({ id: z.string(), at: z.int(), silent: z.boolean() }))
      .parse(asked.rows)
      .filter((row) => row.silent)
      .map(({ id, at }) => [id, at]),
  )
  return {
    leading,
    rows: new Map(
      items.map(({ id, metrics }) => {
        const other = metrics?.source === 'provider' && metrics.supplier ? first : second
        return [id, { other: other.get(id) ?? null, silentAt: silent.get(id) ?? null }] as const
      }),
    ),
  }
}

// The course of the figures that count for one keyword, and both courses once two suppliers
// measured it. own: the stored readings of the first one, newest first.
export async function suppliedSeries(
  tx: Tx,
  s: Scope,
  id: KeywordId,
  used: KeywordRow['metrics'],
  own: z.infer<typeof Metrics>[],
) {
  const ids = listed([id])
  const { rows } = await tx.execute(sql`SELECT ${reading} AS obs
   FROM (SELECT observed_at,'provider'::text AS source,value,supplier
     FROM (${secondMetrics(s, ids, { history: true })}) v ORDER BY observed_at DESC LIMIT 24) series ORDER BY observed_at DESC`)
  const second = rows.map((row) => Metrics.parse(row.obs))
  const history = used?.source === 'provider' && used.supplier ? second : own
  const first = second.length
    ? (await readings(tx, knownMetrics(s, ids, 'dataforseo'))).get(id)
    : undefined
  if (!first) return { history }
  const { rows: lead } = await tx.execute(sql`SELECT ${leads(s)} AS leading`)
  return {
    history,
    suppliers: {
      leading: DataSupplier.parse(lead[0]?.leading),
      dataforseo: [first, ...own.filter((v) => v.observedAt !== first.observedAt)].slice(0, 24),
      seranking: second,
    },
  }
}
