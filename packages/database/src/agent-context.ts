import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { Device } from '@crawlfoundry/contracts/devices'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { read as businesses } from './local-businesses.ts'

// What a program reads before it works. Nothing here is a store of its own.
const Named = z.strictObject({ id: z.uuid(), name: z.string() })
export const Websites = z.strictObject({
  organization: Named,
  // Without a name the website belongs to no client yet.
  customer: Named.extend({ name: z.string().nullable() }).nullable(),
  sites: z.array(
    z.strictObject({
      id: z.uuid(),
      domain: z.string(),
      name: z.string().nullable(),
      market: z.string(),
      language: z.string(),
      archived: z.boolean(),
      customer: Named.extend({ name: z.string().nullable() }).optional(),
    }),
  ),
})
export type Websites = z.infer<typeof Websites>
export async function websites(tx: Tx) {
  const { rows } = await tx.execute(sql`SELECT app.connection_websites() AS value`)
  return Websites.nullable().parse(rows[0]?.value)
}

export const noteCategories = ['goal', 'rule', 'decision', 'fact'] as const
export const Remark = z.strictObject({
  id: z.uuid(),
  category: z.enum(noteCategories),
  title: z.string(),
  text: z.string(),
  shortened: z.boolean(),
  confirmed: z.boolean(),
  origin: z.string().nullable(),
  validUntil: z.string().nullable(),
  updatedAt: z.coerce.number(),
})
export type Remark = z.infer<typeof Remark>
// The newest entries about the own website that are valid today, per category.
export async function remarks(
  tx: Tx,
  s: Scope,
  most: Record<Remark['category'], number>,
  length: number,
) {
  const { rows } = await tx.execute(sql`
    SELECT id,category,title,left(content,${length}) AS text,length(content)>${length} AS shortened,confirmed,origin,"validUntil","updatedAt"
    FROM (SELECT id,title,body->>'category' AS category,body->>'content' AS content,(body->'reviewed')='true'::jsonb AS confirmed,
        body->>'origin' AS origin,body->>'validUntil' AS "validUntil",updated_at AS "updatedAt",
        row_number() OVER (PARTITION BY body->>'category' ORDER BY updated_at DESC,id) AS place
      FROM data.document WHERE workspace_id=${s.site} AND kind='note' AND body->'reviewed'='true'::jsonb AND body->>'category'=ANY(${sql.param([...noteCategories])}::text[])
        AND coalesce(body->>'chamber','client')='client'
        AND coalesce(body->>'validFrom','')<=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD')
        AND coalesce(body->>'validUntil','9999')>=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD')) entry
    WHERE place<=(${JSON.stringify(most)}::jsonb->>category)::integer ORDER BY category,place`)
  return z.array(Remark).parse(rows)
}
export const BrandProfile = z.strictObject({
  brand: z.string(),
  audience: z.string(),
  offer: z.string(),
  tone: z.string().nullable(),
  shortened: z.boolean(),
  updatedAt: z.coerce.number(),
})
export type BrandProfile = z.infer<typeof BrandProfile>
export async function profile(tx: Tx, s: Scope, length: number) {
  const { rows } = await tx.execute(sql`
    SELECT body->>'brand' AS brand,left(body->>'audience',${length}) AS audience,left(body->>'offer',${length}) AS offer,
      left(body->>'tone',${length}) AS tone,
      greatest(length(body->>'audience'),length(body->>'offer'),length(body->>'tone'))>${length} AS shortened,updated_at AS "updatedAt"
    FROM data.document WHERE workspace_id=${s.site} AND kind='profile' ORDER BY updated_at DESC LIMIT 1`)
  return BrandProfile.optional().parse(rows[0])
}
export const NoteCounts = z.strictObject({
  entries: z.int(),
  confirmed: z.int(),
  newest: z.coerce.number().nullable(),
})
export async function noteCounts(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`
    SELECT count(*)::int AS entries,count(*) FILTER (WHERE body->'reviewed'='true'::jsonb)::int AS confirmed,max(updated_at) AS newest
    FROM data.document WHERE workspace_id=${s.site} AND kind='note' AND body->'reviewed'='true'::jsonb`)
  return NoteCounts.parse(rows[0])
}

// Figures of the keywords that exist but may not leave the app on this way.
export const WithheldData = z.array(z.enum(['metrics', 'serp', 'local']))
const AllWithheld = z.array(z.enum([...WithheldData.element.options, 'second_metrics']))
// second: figures of the second supplier count as metrics. Answers about keywords name them on their
// own, see withheldSecond.
export async function withheldKeywordData(tx: Tx, s: Scope, second = true) {
  const { rows } = await tx.execute(sql`SELECT jobs.withheld_keyword_data(${s.site}) AS value`)
  const kinds = AllWithheld.parse(rows[0]?.value).flatMap((kind) =>
    kind !== 'second_metrics' ? [kind] : second ? ['metrics' as const] : [],
  )
  return [...new Set(kinds)]
}
export const NewestReadings = z.strictObject({
  metrics: z.coerce.number().nullable(),
  serp: z.coerce.number().nullable(),
})
export async function newestReadings(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`
    SELECT max(observed_at) FILTER (WHERE kind='metrics') AS metrics,max(observed_at) FILTER (WHERE kind='serp') AS serp
    FROM data.keyword_reading WHERE workspace_id=${s.site}`)
  return NewestReadings.parse(rows[0])
}
// When something of this kind was measured last.
const last = {
  // Of a keyword: a place or a figure.
  keywords: (site: string) => sql`SELECT max(observed_at) AS at FROM data.keyword_reading
    WHERE workspace_id=${site}`,
  positions: (site: string) => sql`SELECT max(observed_at) AS at FROM data.rank_latest
    WHERE workspace_id=${site}`,
  local: (site: string) => sql`SELECT max((body->>'observedAt')::bigint) AS at FROM data.document
    WHERE workspace_id=${site} AND kind IN ('areaMeasurement','mapsMeasurement')`,
}
export type MeasuredKind = keyof typeof last
export async function lastMeasured(tx: Tx, s: Scope, kind: MeasuredKind) {
  const { rows } = await tx.execute(last[kind](s.site))
  return z.coerce
    .number()
    .nullable()
    .parse(rows[0]?.at ?? null)
}

// Keywords whose figures of the second supplier stay in the app. leads: they would be the ones shown.
export const WithheldSecond = z.array(z.strictObject({ id: z.uuid(), leads: z.boolean() }))
export async function withheldSecond(tx: Tx, s: Scope, ids: readonly string[] | null) {
  const { rows } =
    await tx.execute(sql`SELECT keyword_id AS id,leads FROM data.withheld_supplied_keywords(${s.site})
    WHERE ${ids && sql.param([...ids])}::uuid[] IS NULL OR keyword_id=ANY(${ids && sql.param([...ids])}::uuid[])`)
  return WithheldSecond.parse(rows)
}
// Parts of a domain or of its links that exist but stay in the app. market: only with domainSnapshot.
export async function withheldParts(
  tx: Tx,
  s: Scope,
  kind: 'domainSnapshot' | 'marketLinks',
  { domain, market = null }: { domain: string; market?: string | null },
) {
  const { rows } = await tx.execute(
    sql`SELECT part FROM data.withheld_supplied_parts(${s.site},${s.org},${kind},${domain},${market}) AS r(part)`,
  )
  return rows.map(({ part }) => z.string().parse(part))
}

// Bought values that are stored now, counted per market. since: from when a value of this
// kind is still current. at and oldest name the newest value and the oldest current one.
const Held = z.strictObject({
  // Null for figures that belong to no country, such as those of links.
  market: z.string().nullable(),
  language: z.string().nullable(),
  device: Device.nullable(),
  count: z.int(),
  current: z.int(),
  at: z.coerce.number(),
  oldest: z.coerce.number().nullable(),
  measured: z.coerce.number().optional(),
})
export type Held = z.infer<typeof Held>
const held = (
  since: number,
) => sql`count(*)::int AS count,count(*) FILTER (WHERE at>${since}::bigint)::int AS current,
  max(at) AS at,min(at) FILTER (WHERE at>${since}::bigint) AS oldest`
// watched: only keywords whose rankings are followed, or only the others.
export async function heldReadings(
  tx: Tx,
  s: Scope,
  kind: 'metrics' | 'serp',
  since: number,
  watched?: boolean,
) {
  const { rows } = await tx.execute(sql`
    SELECT market,language,CASE WHEN ${kind}='serp' THEN device END AS device,${held(since)},max(newest.measured) AS measured
    FROM data.keyword k CROSS JOIN LATERAL (
      SELECT coalesce(r.fetched_at,r.observed_at) AS at,r.observed_at AS measured FROM data.keyword_reading r
      WHERE r.workspace_id=k.workspace_id AND r.keyword_id=k.id AND r.kind=${kind} AND r.source='provider'
      ORDER BY r.observed_at DESC LIMIT 1) newest
    WHERE k.workspace_id=${s.site} AND ${watched === undefined ? sql`true` : sql`k.tracked=${watched}`} GROUP BY 1,2,3`)
  return z.array(Held).parse(rows)
}
// Search volumes of the second supplier that this reader may see.
export async function heldSecond(tx: Tx, s: Scope, since: number) {
  const { rows } = await tx.execute(sql`
    SELECT market,language,NULL AS device,${held(since)} FROM (
      SELECT k.market,k.language,max(v.observed_at) AS at FROM data.supplier_metric v
      JOIN data.keyword k ON k.workspace_id=v.workspace_id AND k.id=v.keyword_id
      WHERE v.workspace_id=${s.site} AND v.value IS NOT NULL GROUP BY k.market,k.language,k.normalized) v GROUP BY 1,2`)
  return z.array(Held).parse(rows)
}
// local_volume: search volume of one place. discovery_metric: figures of ideas from research.
export async function heldValues(
  tx: Tx,
  s: Scope,
  table: 'local_volume' | 'discovery_metric',
  since: number,
) {
  const at = table === 'discovery_metric' ? sql`coalesce(fetched_at,measured_at)` : sql`measured_at`
  const { rows } = await tx.execute(sql`
    SELECT market,language,NULL AS device,${held(since)},max(measured_at) AS measured
    FROM (SELECT market,language,measured_at,${at} AS at FROM ${sql.identifier('data')}.${sql.identifier(table)}
      WHERE workspace_id=${s.site}) v GROUP BY 1,2`)
  return z.array(Held).parse(rows)
}
// Grids count once for each phrase, device and way of measuring a place, as previews compare them.
export async function heldGrids(tx: Tx, s: Scope, since: number) {
  const { rows } = await tx.execute(sql`
    SELECT market,language,device,detail,${held(since)} FROM (
      SELECT m->>'market' AS market,m->>'language' AS language,m->>'device' AS device,m->>'location' AS detail,
        max((d.body->>'observedAt')::bigint) AS at
      FROM data.document d CROSS JOIN LATERAL (SELECT d.body->'market' AS m) place
      WHERE d.workspace_id=${s.site} AND d.kind IN ('areaMeasurement','mapsMeasurement') AND d.body->>'source'='Local Tracking'
      GROUP BY d.kind,m,d.body->>'phrase',d.body->'center',d.body->'radiusM',d.body->'depth',
        jsonb_array_length(d.body->'points'),d.body#>>'{business,id}') v GROUP BY 1,2,3,4`)
  return z.array(Held.extend({ detail: z.string().nullable() })).parse(rows)
}
// The market of every saved question.
export async function questionMarkets(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`
    SELECT d.id,d.body->>'market' AS market,d.body->>'language' AS language FROM data.document d
    WHERE d.workspace_id=${s.site} AND d.kind='prompt'`)
  return z
    .array(z.strictObject({ id: DocumentId, market: z.string(), language: z.string() }))
    .parse(rows)
}
// Data that belongs to no research. The newest value of each phrase, target or business counts.
const newestOf = {
  result_pages: sql`market,language,device,max(measured_at) AS at FROM data.serp_lookup
    WHERE kind='page' AND workspace_id=`,
  result_history: sql`market,language,NULL AS device,max(measured_at) AS at FROM data.serp_lookup
    WHERE kind='history' AND workspace_id=`,
  result_comparisons: sql`market,language,device,max(created_at) AS at FROM data.serp_benchmark WHERE workspace_id=`,
  bulk_figures: sql`nullif(market,'') AS market,nullif(language,'') AS language,NULL AS device,max(measured_at) AS at
    FROM data.target_value WHERE workspace_id=`,
  search_trends: sql`market,language,NULL AS device,max(measured_at) AS at FROM data.search_trend WHERE workspace_id=`,
  business_profiles: sql`market,language,NULL AS device,max(measured_at) AS at FROM data.business_measure
    WHERE kind='profile' AND workspace_id=`,
  business_reviews: sql`market,language,NULL AS device,max(measured_at) AS at FROM data.business_measure
    WHERE kind='reviews' AND workspace_id=`,
} as const
const oneThing = {
  result_pages: sql`market,language,device,location,normalized`,
  result_history: sql`market,language,normalized`,
  result_comparisons: sql`market,language,device,location,phrase,own_url`,
  bulk_figures: sql`market,language,figure,target`,
  search_trends: sql`market,language,normalized`,
  business_profiles: sql`market,language,business_id`,
  business_reviews: sql`market,language,business_id`,
} as const satisfies Record<keyof typeof newestOf, unknown>
export type HeldData = keyof typeof newestOf
function heldQuery(s: Scope, kind: HeldData, since: number) {
  return sql`SELECT market,language,device,${held(since)}
    FROM (SELECT ${newestOf[kind]}${s.site} GROUP BY ${oneThing[kind]}) v GROUP BY 1,2,3`
}
export async function heldData(tx: Tx, s: Scope, kind: HeldData, since: number) {
  return z.array(Held).parse((await tx.execute(heldQuery(s, kind, since))).rows)
}
export async function heldGroups(tx: Tx, s: Scope, groups: { kind: HeldData; since: number }[]) {
  if (!groups.length) return []
  const queries = groups.map(
    ({ kind, since }, i) =>
      sql`SELECT ${i}::int AS n,coalesce(json_agg(v),'[]') AS items FROM (${heldQuery(s, kind, since)}) v`,
  )
  const { rows } = await tx.execute(
    sql`SELECT items FROM (${sql.join(queries, sql` UNION ALL `)}) g ORDER BY n`,
  )
  return rows.map(({ items }) => z.array(Held).parse(items))
}
// The newest crawl that cost something.
export async function paidCrawl(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`
    SELECT a.checked_at AS at,a.pages_checked AS pages FROM jobs.operation j
    JOIN data.audit a ON a.workspace_id=j.workspace_id AND a.id=j.result_id
    WHERE j.workspace_id=${s.site} AND j.compute_version IS NOT NULL ORDER BY a.checked_at DESC LIMIT 1`)
  return z.strictObject({ at: z.coerce.number(), pages: z.int() }).optional().parse(rows[0])
}

// Where an ID that narrows an answer can point. Row security hides what was deleted.
const references = {
  keyword: sql`data.keyword WHERE true`,
  list: sql`data.keyword_list WHERE true`,
  // Bought ideas of a research.
  purchase: sql`data.discovery_task WHERE true`,
  lookup: sql`data.serp_lookup WHERE true`,
  question: sql`data.document WHERE kind='prompt'`,
  competitor: sql`data.document WHERE kind='competitor'`,
  measurement: sql`data.document WHERE kind IN ('areaMeasurement','mapsMeasurement')`,
}
export type Reference = keyof typeof references | 'business'
export async function exists(tx: Tx, s: Scope, kind: Reference, ids: readonly string[]) {
  if (kind === 'business') return (await businesses(tx, s)).items.some(({ id }) => ids.includes(id))
  const { rows } = await tx.execute(sql`SELECT EXISTS(SELECT FROM ${references[kind]}
    AND workspace_id=${s.site} AND id=ANY(${sql.param([...ids])}::uuid[])) AS value`)
  return rows[0]?.value === true
}
