import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Readers of the enriching domain profile (domain_profile.sql). Each SQL
// function derives organization and customer from the website itself and
// checks the module of the requesting website again.

const list = (values: readonly string[]) =>
  sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`,`,
  )}]::text[]`
const number = z.coerce.number()

const Figure = z.object({
  metric: z.string(),
  market_key: z.string(),
  day: z.string(),
  value: number,
  module: z.string(),
  source: z.string(),
  observed_day: z.string(),
  fetched_at: number,
  own: z.boolean(),
})
export async function latest(tx: Tx, s: Scope, domain: string) {
  const result = await tx.execute(
    sql`SELECT * FROM data.domain_latest(${s.site},${domain}) ORDER BY metric,market_key LIMIT 2000`,
  )
  return z.array(Figure).parse(result.rows)
}

const Point = z.object({
  metric: z.string(),
  market_key: z.string(),
  day: z.string(),
  value: number,
  module: z.string(),
})
export async function series(
  tx: Tx,
  s: Scope,
  domain: string,
  metrics: readonly string[],
  market: string | null,
) {
  const result = await tx.execute(
    sql`SELECT * FROM data.domain_series(${s.site},${domain},${list(metrics)},${market}) LIMIT 20000`,
  )
  return z.array(Point).parse(result.rows)
}

const Entity = z.object({
  market_key: z.string(),
  scope: z.string(),
  key: z.string(),
  first_seen: z.string(),
  last_seen: z.string(),
  seen_count: number,
  state: z.string(),
  lost_day: z.string().nullable(),
  value: z.record(z.string(), z.unknown()),
  total: number,
})
export async function entities(
  tx: Tx,
  s: Scope,
  query: {
    domain: string
    kind: string
    market: string | null
    scope: string | null
    size: number
    skip: number
  },
) {
  const result = await tx.execute(
    sql`SELECT * FROM data.domain_entities(${s.site},${query.domain},${query.kind},${query.market},
      ${query.scope},${query.size}::integer,${query.skip}::integer)`,
  )
  return z.array(Entity).parse(result.rows)
}

const Observation = z.object({
  id: z.string(),
  domain: z.string(),
  module: z.string(),
  market_key: z.string(),
  rival: z.string().nullable(),
  observed_day: z.string(),
  fetched_at: number,
  source: z.string(),
  rows: number,
  total: number.nullable(),
  partial: z.boolean(),
  charged_cents: number.nullable(),
  own: z.boolean(),
  document_id: z.string().nullable(),
  kind: z.string(),
  erased: z.boolean(),
  compacted: z.boolean(),
})
export type Observation = z.infer<typeof Observation>
// Dated fetches of one domain, or of the own domain and every domain this
// website fetched, from every website of the customer. Newest first.
export async function observations(tx: Tx, s: Scope, domain: string | null, size = 500) {
  const result = await tx.execute(
    sql`SELECT * FROM data.domain_observations(${s.site},${domain},${size}::integer)`,
  )
  return z.array(Observation).parse(result.rows)
}

const Document = z.object({
  workspace_id: z.string(),
  id: z.string(),
  kind: z.string(),
  body: z.unknown(),
  updated_at: number,
})
// The newest saved documents per domain, module and rival up to a day.
export async function documents(
  tx: Tx,
  s: Scope,
  domains: readonly string[],
  kinds: readonly string[],
  to: string,
  per: number,
) {
  if (!domains.length) return []
  const result = await tx.execute(
    sql`SELECT * FROM data.domain_documents(${s.site},${list(domains)},${list(kinds)},${to},${per}::integer)`,
  )
  return z.array(Document).parse(result.rows)
}

// The first and last stored month (YYYY-MM) of a monthly history, or undefined.
export async function months(
  tx: Tx,
  s: Scope,
  domain: string,
  module: 'history' | 'linkHistory',
  market: string,
  simulated: boolean,
) {
  const result = await tx.execute(
    sql`SELECT first_month,last_month FROM data.domain_months(${s.site},${domain},${module},${market},${simulated})`,
  )
  const row = z
    .object({ first_month: z.string().nullable(), last_month: z.string().nullable() })
    .optional()
    .parse(result.rows[0])
  return row?.first_month && row.last_month
    ? { first: row.first_month, last: row.last_month }
    : undefined
}

const Stored = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  body: z.unknown(),
  version: number,
  created_at: number,
  updated_at: number,
})
// A saved market document of another website of the customer, by its ID.
export async function document(tx: Tx, s: Scope, id: string, kind: string) {
  const result = await tx.execute(
    sql`SELECT * FROM data.domain_document_of(${s.site},${id}::uuid,${kind})`,
  )
  return z.array(Stored).parse(result.rows)[0]
}

// Market figures of saved keywords: volume, difficulty, intent and result page types.
export async function keywordStats(tx: Tx, s: Scope, ids: readonly string[] | null) {
  const array = ids
    ? sql`ARRAY[${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`,`,
      )}]::uuid[]`
    : sql`NULL::uuid[]`
  const result = await tx.execute(
    sql`SELECT keyword_id::text AS id,observed_at,value FROM data.domain_keyword_stats(${s.site},${array})`,
  )
  return z
    .array(z.object({ id: z.string(), observed_at: number, value: z.unknown() }))
    .parse(result.rows)
}
