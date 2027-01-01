import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import type { MarketExport } from '@crawlfoundry/contracts/domain-profile'
import { marketDomain, marketNames } from '@crawlfoundry/contracts/market-domain'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { Intent } from '@crawlfoundry/contracts/keywords'

export * as supplied from './supplier-domains.ts'

// Readers of the enriching domain profile (domain_profile.sql). Each SQL
// function derives organization and customer from the website itself and
// checks the module of the requesting website again.

const list = (values: readonly string[]) =>
  sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`,`,
  )}]::text[]`
const number = z.coerce.number()
// A target is read under both of its names, the current one first (marketNames).
const names = (domain: string) =>
  sql`unnest(${list(marketNames(domain))}) WITH ORDINALITY AS target(name,place)`

export async function exportDecision(tx: Tx, s: Scope, query: MarketExport) {
  if (query.kind === 'suppliedKeywords') {
    const { rows } = await tx.execute(sql`SELECT app.service_mode()='selfhost' AND EXISTS (
      SELECT FROM data.supplied_domain(${s.site},${s.org},${query.domain},${query.market})
      WHERE part='keywords' AND observed_at=${query.observedAt}) AS allowed`)
    return { allowed: rows[0]?.allowed === true }
  }
  // A list is read under both names of its domain, so its export is too.
  const asked = query.kind === 'backlinks' ? { ...query, names: marketNames(query.domain) } : query
  const result = await tx.execute(
    query.kind === 'linkGaps'
      ? sql`SELECT data.link_gap_export(${s.site},${list(marketNames(s.domain))},
          ${JSON.stringify(query.rivals.map(marketNames))}::jsonb) AS allowed`
      : sql`SELECT data.market_export(${s.site},${JSON.stringify(asked)}::jsonb) AS allowed`,
  )
  return { allowed: result.rows[0]?.allowed === true }
}

// Whether every one of these saved lists may leave in a file (market_insights.sql).
export async function released(tx: Tx, s: Scope, documents: readonly string[]) {
  const result = await tx.execute(
    sql`SELECT data.lists_released(${s.site},${sql.param(documents)}::uuid[]) AS allowed`,
  )
  return result.rows[0]?.allowed === true
}

const SavedRow = z.object({
  item: z.string(),
  domain: z.string(),
  modules: z.array(z.string()),
  market_key: z.string(),
  rival: z.string().nullable(),
  target_key: z.string().nullable(),
  day: z.string(),
  rows: number,
  fetched_at: number,
})
export type SavedList = z.infer<typeof SavedRow>
// The lists this website fetched itself, newest first. An item is what the trash takes.
export async function savedLists(tx: Tx, s: Scope, kinds: readonly string[]) {
  const result = await tx.execute(sql`SELECT * FROM data.saved_lists(${s.site},${list(kinds)})`)
  return z.array(SavedRow).parse(result.rows)
}

const ListRow = z.object({ n: number, total: number, module: z.string(), value: z.unknown() })
export async function savedListRows(
  tx: Tx,
  s: Scope,
  item: string,
  kinds: readonly string[],
  skip: number,
  size: number,
) {
  const result = await tx.execute(
    sql`SELECT * FROM data.saved_list_rows(${s.site},${item},${list(kinds)},${skip}::integer,${size}::integer)`,
  )
  return z.array(ListRow).parse(result.rows)
}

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
    sql`SELECT DISTINCT ON (x.metric,x.market_key) x.* FROM ${names(domain)}
      CROSS JOIN LATERAL data.domain_latest(${s.site},target.name) x
      ORDER BY x.metric,x.market_key,x.day DESC,x.fetched_at DESC LIMIT 2000`,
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
    sql`SELECT DISTINCT ON (x.metric,x.market_key,x.day) x.* FROM ${names(domain)}
      CROSS JOIN LATERAL data.domain_series(${s.site},target.name,${list(metrics)},${market}) x
      ORDER BY x.metric,x.market_key,x.day,target.place LIMIT 20000`,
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
// The list under the earlier name is read while the current one is empty.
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
  for (const name of marketNames(query.domain)) {
    const result = await tx.execute(
      sql`SELECT * FROM data.domain_entities(${s.site},${name},${query.kind},${query.market},
        ${query.scope},${query.size}::integer,${query.skip}::integer)`,
    )
    if (result.rows.length) return z.array(Entity).parse(result.rows)
  }
  return []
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
  // The newest day of everything one check brought along, else the day of the list.
  state_day: z.string(),
  // The folder, page or host name a list was fetched for (targetKey). Null: the domain.
  target_key: z.string().nullable(),
})
export type Observation = z.infer<typeof Observation>
// Dated lists of one domain, each with all its pages, or of the own domain and every domain this
// website fetched, from every website of the customer. Newest first.
export async function observations(tx: Tx, s: Scope, domain: string | null, size = 500) {
  const result = await tx.execute(
    domain === null
      ? sql`SELECT * FROM data.domain_observations(${s.site},NULL,${size}::integer)`
      : sql`SELECT x.* FROM ${names(domain)}
          CROSS JOIN LATERAL data.domain_observations(${s.site},target.name,${size}::integer) x
          ORDER BY x.observed_day DESC,x.fetched_at DESC,x.id LIMIT ${size}::integer`,
  )
  return z
    .array(Observation)
    .parse(result.rows)
    .map((row) => ({ ...row, domain: marketDomain(row.domain) }))
}

const Named = z.looseObject({ domain: z.string() })
export const named = (body: unknown) => {
  const known = Named.safeParse(body).data
  return known ? { ...known, domain: marketDomain(known.domain) } : body
}
export const Document = z.object({
  workspace_id: z.string(),
  id: z.string(),
  kind: z.string(),
  body: z.unknown(),
  updated_at: number,
  // The list the document is a page of, and that whole list: its newest day, its saved
  // pages and rows, the size the supplier stated and whether nothing is missing.
  list: z.string(),
  page: number,
  day: z.string(),
  parts: number,
  stored: number,
  total: number.nullable(),
  whole: z.boolean(),
})
export type Document = z.infer<typeof Document>
// The newest saved lists per domain, module and rival up to a day, newest first. The newest
// one comes with up to `depth` pages, or with the one page `part`.
// Each body names its domain the way it was asked for.
export async function documents(
  tx: Tx,
  s: Scope,
  domains: readonly string[],
  kinds: readonly string[],
  to: string,
  per: number,
  { depth = 1, part }: { depth?: number; part?: number | undefined } = {},
) {
  if (!domains.length) return []
  // One call takes 20 names. Both names of a domain stay in the same call and in order.
  const found: z.infer<typeof Document>[] = []
  for (let i = 0; i < domains.length; i += 10) {
    const targets = [...new Set(domains.slice(i, i + 10).flatMap(marketNames))]
    const result = await tx.execute(
      sql`SELECT * FROM data.domain_documents(${s.site},${list(targets)},${list(kinds)},${to},${per}::integer,
        ${depth}::integer,${part ?? null}::integer)`,
    )
    found.push(...z.array(Document).parse(result.rows))
  }
  return found.map((row) => ({ ...row, body: named(row.body) }))
}

const RankBatch = z.object({
  ids: z.array(z.string()),
  list: z.string(),
  day: z.string(),
  parts: number,
  whole: z.boolean(),
  matches: z.array(z.string()),
  rows: z.array(
    z.object({
      phrase: z.string(),
      own: z.number().int().positive(),
      volume: z.number().int().nonnegative().nullable(),
      difficulty: z.number().min(0).max(100).nullable(),
      intent: Intent.nullable(),
    }),
  ),
})

// Keep the result of a rival scan to the intersection. Never load its full list in memory.
export async function rankBatch(
  tx: Tx,
  s: Scope,
  domain: string,
  market: string,
  to: string,
  offset: number,
  candidates?: string[],
) {
  const own = marketDomain(s.domain)
  const parent = candidates && own.endsWith('.' + domain)
  const result = await tx.execute(sql`WITH pages AS MATERIALIZED (
      SELECT * FROM data.competitor_rank_pages(${s.site},${domain},${market},${to},${offset}::integer)
    ), hits AS MATERIALIZED (
      SELECT r->>'phrase' AS phrase,h.valid,h.pos,
        ${candidates ? sql`NULL::jsonb` : sql`r->'stats'`} AS stats
      FROM pages p CROSS JOIN LATERAL jsonb_array_elements(p.items) r
      CROSS JOIN LATERAL (
        SELECT count(*)>0 AS valid,min((item->>'position')::integer)
          FILTER (WHERE ${parent ? sql`NOT data.rank_is_own(host,${own})` : sql`true`}) AS pos
        FROM (SELECT item,data.rank_host(item->>'url') AS host
          FROM jsonb_array_elements(r->'organic') item) urls
        WHERE data.rank_is_own(host,${domain}) AND item->>'position' IS NOT NULL
      ) h
    )
    SELECT array_agg(id) AS ids,list,day,parts,
      bool_and(whole) AND NOT EXISTS (SELECT FROM hits WHERE NOT valid OR phrase IS NULL) AS whole,
      ${
        candidates
          ? sql`ARRAY(SELECT c.key FROM unnest(${sql.param(candidates)}::text[]) c(key)
            WHERE c.key IN (SELECT lower(phrase) FROM hits WHERE pos IS NOT NULL)) AS matches,
            '[]'::jsonb AS rows`
          : sql`ARRAY[]::text[] AS matches,
            (SELECT coalesce(jsonb_agg(jsonb_build_object('phrase',phrase,'own',pos,
              'volume',stats->'volume','difficulty',stats->'difficulty','intent',stats->'intent')),'[]')
             FROM hits WHERE pos IS NOT NULL) AS rows`
      }
    FROM pages GROUP BY list,day,parts`)
  return RankBatch.optional().parse(result.rows[0])
}

// The first and last stored month (YYYY-MM) of a monthly history, or undefined. Only the
// current name counts, because the next fetch adds its months to that history.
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

const TargetDocument = z.object({
  id: z.uuid(),
  kind: z.enum(['targetReport', 'targetLinkReport']),
  body: z.unknown(),
  module: z.string(),
  market_key: z.string(),
  day: z.string(),
  fetched_at: number,
  own: z.boolean(),
})
// The newest saved list per module and market for one part of a domain, from every website
// of the customer (market_targets.sql).
export async function targetDocuments(
  tx: Tx,
  s: Scope,
  query: { domain: string; kind: 'targetReport' | 'targetLinkReport'; key: string; to: string },
) {
  const result = await tx.execute(
    sql`SELECT DISTINCT ON (x.module,x.market_key) x.*
      FROM data.target_documents(${s.site},${list(marketNames(query.domain))},${query.kind},${query.key},${query.to}) x
      ORDER BY x.module,x.market_key,x.day DESC,x.own DESC,x.id`,
  )
  return z
    .array(TargetDocument)
    .parse(result.rows)
    .map((row) => ({ ...row, body: named(row.body) }))
}

// Lists of one part of a domain that would be free again today, but may not be shown
// (target_withheld.sql). Only their names.
export async function targetWithheld(tx: Tx, s: Scope, query: { domain: string; key: string }) {
  const result = await tx.execute(
    sql`SELECT * FROM data.target_withheld(${s.site},${list(marketNames(query.domain))},${query.key})`,
  )
  return z.array(z.object({ module: z.string(), market_key: z.string() })).parse(result.rows)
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

// The same figures of any phrase, by its folded key (brief_figures.sql). Lists leave out what the
// supplier did not deliver.
export async function phraseStats(
  tx: Tx,
  s: Scope,
  { market, language, key }: { market: string; language: string; key: string },
) {
  const result = await tx.execute(
    sql`SELECT observed_at,jsonb_build_object('volume',value->'volume','difficulty',value->'difficulty',
       'competition',value->'competition','cpc',value->'cpc','intent',value->'intent',
       'trend',coalesce(value->'trend','[]'::jsonb)) AS value
     FROM data.domain_phrase_stats(${s.site},${market},${language},${key})`,
  )
  return z.object({ observed_at: number, value: z.unknown() }).optional().parse(result.rows[0])
}

const Order = z.object({
  module: z.string(),
  market_key: z.string().nullable(),
  rival: z.string().nullable(),
  state: z.string(),
  failure: z.string().nullable(),
  supplier: DataSupplier.nullable(),
  created_at: number,
  accepted_at: number,
  expires_at: number,
  sent_at: number.nullable(),
  settled_at: number.nullable(),
  own: z.boolean(),
  // Own website only (paid_cancel.sql).
  id: z.uuid().nullable(),
  charged: z.int().nonnegative().nullable(),
  price: z.int().nonnegative().nullable(),
  // Not sent yet, and started by this person or stopped by a manager.
  cancellable: z.boolean(),
  target_key: z.string().nullable(),
})
export type Order = z.infer<typeof Order>
// The newest accepted order per module, market and rival of a domain from every
// website of the customer in the last 30 days (domain_states.sql). With a key the orders
// of that part of the domain, else those of the whole domain.
export async function orders(tx: Tx, s: Scope, domain: string, key: string | null = null) {
  const result = await tx.execute(sql`SELECT DISTINCT ON (x.module,x.market_key,x.rival) x.*
    FROM ${names(domain)} CROSS JOIN LATERAL data.domain_orders(${s.site},target.name) x
    WHERE x.target_key IS NOT DISTINCT FROM ${key}::text
    ORDER BY x.module,x.market_key,x.rival,x.accepted_at DESC`)
  return z.array(Order).parse(result.rows)
}

const EntityRow = Entity.omit({ total: true })
// One sorted and filtered page of a merged list with the count of all matches.
export async function entityPage(
  tx: Tx,
  s: Scope,
  query: {
    domain: string
    kind: string
    market: string | null
    scope: string | null
    search: string | null
    state: string | null
    field: 'key' | 'first' | 'last' | null
    path: readonly string[] | null
    descending: boolean
    size: number
    skip: number
  },
) {
  const path = query.path ? list(query.path) : sql`NULL::text[]`
  const Page = z.object({ total: number, rows: z.array(EntityRow) })
  for (const name of marketNames(query.domain)) {
    const result = await tx.execute(
      sql`SELECT data.domain_entity_page(${s.site},${name},${query.kind},${query.market},${query.scope},
      ${query.search},${query.state},${query.field},${path},${query.descending},${query.size}::integer,
      ${query.skip}::integer) AS page`,
    )
    const page = Page.nullish().parse(result.rows[0]?.page)
    if (page?.total) return page
  }
  return { total: 0, rows: [] }
}

// Records that a surface of the website started its own fetch of a domain.
export async function open(tx: Tx, s: Scope, domain: string, surface: string) {
  await tx.execute(sql`SELECT data.domain_open(${s.site},${domain},${surface})`)
}
export async function recent(tx: Tx, s: Scope, limit: number | null) {
  const result = await tx.execute(sql`SELECT domain,last_at FROM data.domain_visit
    WHERE workspace_id=${s.site} AND organization_id=${s.org} AND user_id=${s.actor}
    ORDER BY last_at DESC,domain LIMIT ${limit}`)
  return z.array(z.object({ domain: z.string(), last_at: number })).parse(result.rows)
}

// First and last own fetch per surface of a domain, from every website of the customer.
export async function opened(tx: Tx, s: Scope, domain: string) {
  const result =
    await tx.execute(sql`SELECT x.surface,min(x.first_at) AS first_at,max(x.last_at) AS last_at
    FROM ${names(domain)} CROSS JOIN LATERAL data.domain_opened(${s.site},target.name) x GROUP BY x.surface`)
  return z.array(z.object({ surface: z.string(), first_at: number, last_at: number })).parse(result.rows)
}
