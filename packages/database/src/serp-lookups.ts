import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { newest as readingOrder, resultReadings } from './keyword-library.ts'
import { KeywordId } from '@crawlfoundry/contracts/keywords'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Result pages bought for any phrase, and their course over months (serp_lookups.sql). What
// arrived is never changed. A page measured again is a row of its own.
export type LookupPlace = { market: string; language: string; device: string; location: string }
export type LookupKind = 'page' | 'history'
const at = z.coerce.number()
const Place = z.object({
  market: z.string(),
  language: z.string(),
  device: z.string(),
  location: z.string(),
})

// Worker side, inside the lease of the purchase. False: this measurement is stored already.
export async function insert(
  tx: Tx,
  site: string,
  order: string,
  place: LookupPlace,
  row: {
    kind: LookupKind
    phrase: string
    normalized: string
    measuredAt: number
    asked: number
    depth: number
    position: number | null
    url: string | null
    types: readonly string[]
    value: object | null
  },
  now: number,
) {
  const result =
    await tx.execute(sql`INSERT INTO data.serp_lookup(workspace_id,order_id,kind,phrase,normalized,
      market,language,device,location,measured_at,asked,depth,position,url,types,value,created_at)
    VALUES(${site},${order},${row.kind},${row.phrase},${row.normalized},${place.market},${place.language},
      ${place.device},${place.location},${row.measuredAt},${row.asked},${row.depth},${row.position},${row.url},
      ${sql.param([...row.types])}::text[],${row.value && JSON.stringify(row.value)}::jsonb,${now})
    ON CONFLICT ON CONSTRAINT serp_lookup_measured DO NOTHING`)
  return result.rowCount === 1
}

export const samePlace = (place: LookupPlace, row: string) => {
  const column = (name: keyof LookupPlace) => sql`${sql.raw(row + '.' + name)}=${place[name]}`
  return sql`${column('market')} AND ${column('language')} AND ${column('device')} AND ${column('location')}`
}
// Phrases with a current result: looked up, or measured as a saved keyword.
export async function current(
  tx: Tx,
  s: Scope,
  q: { kind: LookupKind; place: LookupPlace; keys: string[]; since: number; depth: number },
) {
  const { rows } = await tx.execute(sql`SELECT x.key,max(x.at) AS at FROM (
      SELECT l.normalized AS key,l.measured_at AS at FROM data.serp_lookup l
      WHERE l.workspace_id=${s.site} AND l.kind=${q.kind} AND l.normalized=ANY(${sql.param(q.keys)}::text[])
        AND ${samePlace(q.place, 'l')} AND l.measured_at>=${q.since} AND l.asked>=${q.depth}
      UNION ALL
      SELECT k.normalized,r.observed_at FROM data.keyword k JOIN ${resultReadings(s)} r
        ON r.keyword_id=k.id AND r.source='provider'
      WHERE ${q.kind}='page' AND k.workspace_id=${s.site} AND k.normalized=ANY(${sql.param(q.keys)}::text[])
        AND ${samePlace(q.place, 'k')} AND k.engine='google' AND r.observed_at>=${q.since}
        -- A page can hold fewer results than places. It is whole all the same.
        AND ((r.value->>'depth')::int>=${q.depth} OR (r.value->>'whole'='true' AND (r.value->>'depth')::int>${q.depth}-10))
    ) x GROUP BY x.key`)
  const found = z.array(z.object({ key: z.string(), at })).parse(rows)
  return new Map(found.map((row) => [row.key, row.at]))
}

// What the organization can still spend. Null for whoever does not see it.
export async function spendable(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(
    sql`SELECT (billing.available(${s.org})->>'availableCents')::bigint AS cents`,
  )
  return z.coerce.number().int().nullable().parse(rows[0]?.cents)
}

const Row = z.object({
  id: z.uuid(),
  // The saved keyword with the same phrase and place.
  keyword: z.uuid().nullable(),
  phrase: z.string(),
  market: z.string(),
  language: z.string(),
  device: z.enum(['mobile', 'desktop']),
  location: z.string(),
  at,
  asked: z.int(),
  depth: z.int(),
  position: z.int().nullable(),
  url: z.string().nullable(),
  types: z.array(z.string()),
  unreadable: z.array(z.int()).nullish(),
})
export type LookupRow = z.infer<typeof Row>
const columns = (s: Scope) => sql`l.id,(SELECT k.id FROM data.keyword k WHERE k.workspace_id=${s.site}
    AND k.normalized=l.normalized AND k.market=l.market AND k.language=l.language AND k.device=l.device
    AND k.location=l.location AND k.engine='google') AS keyword,
  l.phrase,l.market,l.language,l.device,l.location,l.measured_at AS at,l.asked,l.depth,l.position,l.url,l.types,
  l.value->'unknown' AS unreadable`
export type LookupFilter = Partial<Record<keyof LookupPlace, string | undefined>> & {
  // Exactly this phrase, or phrases that contain these words.
  normalized?: string | undefined
  q?: string | undefined
  type?: string | undefined
  // Only the last measurement of each phrase and place.
  newest?: boolean | undefined
}
// Newest first, every measurement of its own unless newest is set. values: with the stored results.
export async function list(
  tx: Tx,
  s: Scope,
  { q, normalized, type, newest = false, ...place }: LookupFilter,
  {
    limit,
    offset,
    values = false,
    saved = false,
  }: {
    limit: number
    offset: number
    values?: boolean
    saved?: boolean
  },
) {
  const given = <T>(value: T | undefined) => sql`${value ?? null}::text`
  const where = sql`l.workspace_id=${s.site} AND l.kind='page'
    AND (${given(normalized)} IS NULL OR l.normalized=${given(normalized)})
    AND (${given(q)} IS NULL OR strpos(l.normalized,${given(q)})>0)
    AND (${given(type)} IS NULL OR ${given(type)}=ANY(l.types))
    AND l.market=coalesce(${given(place.market)},l.market) AND l.language=coalesce(${given(place.language)},l.language)
    AND l.device=coalesce(${given(place.device)},l.device) AND l.location=coalesce(${given(place.location)},l.location)
    AND (NOT ${newest} OR NOT EXISTS(SELECT FROM data.serp_lookup n WHERE n.workspace_id=l.workspace_id AND n.kind='page'
      AND n.normalized=l.normalized AND n.market=l.market AND n.language=l.language AND n.device=l.device
      AND n.location=l.location AND n.measured_at>l.measured_at))`
  // Compare before pagination, so a newer saved reading also determines the order.
  const source = saved
    ? sql`SELECT p.*,r.observed_at AS saved_at,r.value
        FROM (SELECT ${columns(s)},l.compacted_at IS NOT NULL AS expired
          FROM data.serp_lookup l WHERE ${where}) p
        LEFT JOIN LATERAL (SELECT observed_at,value FROM ${resultReadings(s)} reading
          WHERE keyword_id=p.keyword AND observed_at>p.at
          ORDER BY ${readingOrder} LIMIT 1) r ON true`
    : sql`SELECT ${columns(s)}${values ? sql`,l.value` : sql``} FROM data.serp_lookup l WHERE ${where}`
  const order = saved ? sql`coalesce(saved_at,at)` : sql`at`
  const { rows } = await tx.execute(sql`SELECT pages.*,count(*) OVER ()::int AS total
    FROM (${source}) pages ORDER BY ${order} DESC,id LIMIT ${limit} OFFSET ${offset}`)
  const found = z
    .array(
      Row.extend({
        value: z.unknown().optional(),
        saved_at: at.nullish(),
        expired: z.boolean().optional(),
      }),
    )
    .parse(rows)
  const known = z.object({ total: z.int() }).optional()
  const total = known.parse(rows[0])?.total
  if (total !== undefined || !offset) return { total: total ?? 0, rows: found }
  const all = await tx.execute(sql`SELECT count(*)::int AS total FROM data.serp_lookup l WHERE ${where}`)
  return { total: known.parse(all.rows[0])?.total ?? 0, rows: found }
}
export async function get(tx: Tx, s: Scope, id: string) {
  const { rows } = await tx.execute(
    sql`SELECT ${columns(s)},l.value,l.compacted_at IS NOT NULL AS compacted FROM data.serp_lookup l
      WHERE l.workspace_id=${s.site} AND l.kind='page' AND l.id=${id}`,
  )
  // compacted: only the place is left (market_retention.sql).
  return Row.extend({ value: z.unknown(), compacted: z.boolean() }).optional().parse(rows[0])
}
export type Subject = { normalized: string; place: LookupPlace }
// The phrase and place of a saved keyword, or the saved keyword of a phrase and place.
export async function subjectOf(tx: Tx, s: Scope, id: string) {
  const { rows } = await tx.execute(sql`SELECT phrase,normalized,
      jsonb_build_object('market',market,'language',language,'device',device,'location',location) AS place
    FROM data.keyword WHERE workspace_id=${s.site} AND id=${id} AND engine='google'`)
  return z.object({ phrase: z.string(), normalized: z.string(), place: Place }).optional().parse(rows[0])
}
export async function savedAs(tx: Tx, s: Scope, { normalized, place }: Subject) {
  const { rows } = await tx.execute(sql`SELECT k.id FROM data.keyword k
    WHERE k.workspace_id=${s.site} AND k.normalized=${normalized} AND ${samePlace(place, 'k')} AND k.engine='google'`)
  return z.object({ id: KeywordId }).optional().parse(rows[0])?.id
}
// Whether purchases exist that may not leave on this way.
export async function withheld(tx: Tx) {
  const { rows } = await tx.execute(sql`SELECT cardinality(data.withheld_serps())>0 AS withheld`)
  return rows[0]?.withheld === true
}
// Everything known about one phrase in a period: pages with their results, and bought courses.
export async function course(
  tx: Tx,
  s: Scope,
  place: LookupPlace,
  normalized: string,
  { from, until }: { from: number; until: number },
) {
  const { rows } = await tx.execute(sql`SELECT l.kind,l.measured_at AS at,l.value FROM data.serp_lookup l
    WHERE l.workspace_id=${s.site} AND l.normalized=${normalized} AND l.value IS NOT NULL
      AND l.market=${place.market} AND l.language=${place.language}
      AND ((l.kind='history' AND l.location='') OR
        (l.kind='page' AND l.location=${place.location} AND l.device=${place.device}
          AND l.measured_at>=${from} AND l.measured_at<${until}))
    ORDER BY l.measured_at DESC LIMIT 500`)
  return z.array(z.object({ kind: z.enum(['page', 'history']), at, value: z.unknown() })).parse(rows)
}
