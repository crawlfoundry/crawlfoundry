import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { BacklinkTableName } from '@crawlfoundry/contracts/backlinks'
import { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import { marketNames } from '@crawlfoundry/contracts/market-domain'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { Document, documents, named, observations } from './domain-profile.ts'
export { alsoFirst, directLinkExport, saveSupplierLinks, supplierPage } from './supplier-links.ts'

export type LinkDocument = Omit<Document, 'kind'> & {
  kind: 'linkReport' | 'marketLinks'
  // The body holds only the rows a filter left, the columns describe the whole list.
  thinned?: true
}

// The latest saved link observations of the given domains up to a day: per domain,
// module and rival at most `per` of them, newest first, from every website of the
// customer through the domain profile. A long list spreads over several documents.
export async function linkDocuments(
  tx: Tx,
  s: Scope,
  domains: readonly string[],
  to: string,
  per: number,
  pages?: { depth?: number; part?: number | undefined },
) {
  const rows = await documents(tx, s, domains, ['linkReport', 'marketLinks'], to, per, pages)
  return rows as LinkDocument[]
}

const nameList = (domain: string) =>
  sql.join(
    marketNames(domain).map((name) => sql`${name}`),
    sql`,`,
  )
export async function listVersion(
  tx: Tx,
  s: Scope,
  domain: string,
  day: string,
  table: BacklinkTableName,
) {
  const { rows } = await tx.execute(
    sql`SELECT data.backlink_version(${s.site},${s.org},ARRAY[${nameList(domain)}]::text[],${day},${table}) AS version`,
  )
  return z.string().parse(rows[0]?.version)
}
const others = ['anchors', 'referrers', 'lostLinks', 'bestLinks', 'sourceLinks']
const linkModule = (module: string) => module.startsWith('link') || others.includes(module)

const savedDocuments = (rows: unknown) =>
  z
    .array(Document)
    .parse(rows)
    .map((row) => ({ ...row, body: named(row.body) }))
// The newest bought selections of single links: the strongest one per domain and those of single
// referring domains. They name links and prove nothing about others, so no other view reads them.
export async function linkSelections(tx: Tx, s: Scope, domain: string, day: string) {
  const found = await tx.execute(
    sql`SELECT * FROM data.backlink_selections(${s.site},ARRAY[${nameList(domain)}]::text[],${day})`,
  )
  return savedDocuments(found.rows) as LinkDocument[]
}

// The lost links and the selections beside a long list, for an export in parts. newer: only lists
// after the long one. Otherwise without the links it names itself, unless the list is newer.
export async function linksBeside(tx: Tx, s: Scope, domain: string, day: string, newer: boolean) {
  const found = await tx.execute(
    sql`SELECT * FROM data.backlinks_beside(${s.site},ARRAY[${nameList(domain)}]::text[],${day},${newer})`,
  )
  return savedDocuments(found.rows).map((row) => ({ ...row, thinned: true as const })) as LinkDocument[]
}
export async function savedTargets(tx: Tx, s: Scope, domain: string, day: string) {
  const result = await tx.execute(sql`SELECT url FROM data.backlink_targets(
    ${s.site},ARRAY[${nameList(domain)}]::text[],${day})
    UNION SELECT p.item->>'url' FROM data.search_link_import i
    CROSS JOIN LATERAL jsonb_array_elements(i.body->'pages') p(item)
    WHERE i.workspace_id=${s.site} AND i.day<=${day} AND p.item->>'links'<>'0'
      AND p.item->>'url' IS NOT NULL`)
  return z.array(z.object({ url: z.string() })).parse(result.rows)
}

// Which of these domains the newest list of referring domains names on any of its pages.
export async function namedDomains(
  tx: Tx,
  s: Scope,
  domain: string,
  day: string,
  hosts: readonly string[],
) {
  const found = await tx.execute(
    sql`SELECT host FROM data.backlink_named(${s.site},ARRAY[${nameList(domain)}]::text[],${day},${JSON.stringify(hosts)}::jsonb)`,
  )
  return new Set(
    z
      .array(z.object({ host: z.string() }))
      .parse(found.rows)
      .map(({ host }) => host),
  )
}

export type ExactLinks = {
  // The registrable domain.
  referrer?: string | undefined
  // Null: links without text.
  anchor?: string | null | undefined
  to?: string | undefined
}
// Every saved list with the links that may match, from all of its pages. How long the whole lists
// are stays in the columns.
export async function matchingLinks(
  tx: Tx,
  s: Scope,
  domain: string,
  day: string,
  { referrer, anchor, to }: ExactLinks,
) {
  const found = await tx.execute(sql`SELECT * FROM data.backlink_exact(
    ${s.site},ARRAY[${nameList(domain)}]::text[],${day},${referrer ?? null},
    ${anchor !== undefined},${anchor ?? null},${to ?? null})`)
  return savedDocuments(found.rows).map((row) => ({ ...row, thinned: true as const })) as LinkDocument[]
}

// Days with a saved link observation of one domain and the modules of each day.
export async function linkDays(tx: Tx, s: Scope, domain: string) {
  const days = new Map<string, Set<string>>()
  for (const o of await observations(tx, s, domain, 2000)) {
    if (o.erased || !linkModule(o.module)) continue
    const set = days.get(o.state_day) ?? new Set<string>()
    set.add(o.module)
    days.set(o.state_day, set)
  }
  return [...days]
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, 60)
    .map(([date, modules]) => ({ date, modules: [...modules].sort() }))
}

// Every saved fetch of the customer's profiles: one state per domain and day with
// its modules, documents and charged cents (null without the right to see amounts),
// newest first. A repeated fetch of the same day is the same state. Everything one check
// brought along is one state too, on its newest day.
export async function linkStates(tx: Tx, s: Scope, limit: number) {
  type State = {
    domain: string
    date: string
    modules: Set<string>
    at: number
    cents: number | null
  }
  const states = new Map<string, State>()
  for (const o of await observations(tx, s, null, 2000)) {
    if (o.erased || !linkModule(o.module)) continue
    const key = o.domain + '\n' + o.state_day
    const state = states.get(key) ?? {
      domain: o.domain,
      date: o.state_day,
      modules: new Set<string>(),
      at: 0,
      cents: o.charged_cents === null ? null : 0,
    }
    state.modules.add(o.module)
    state.at = Math.max(state.at, o.fetched_at)
    if (state.cents !== null && o.charged_cents !== null) state.cents += o.charged_cents
    states.set(key, state)
  }
  return [...states.values()]
    .sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at)
    .slice(0, limit)
    .map((state) => ({ ...state, modules: [...state.modules] }))
}

// The lists of one saved day as the trash names them. With a key only those of that part of
// the domain, else those of the whole day.
export async function linkStateItems(
  tx: Tx,
  s: Scope,
  domain: string,
  date: string,
  key: string | null = null,
) {
  const answer = await tx.execute(
    sql`SELECT item,documents FROM data.link_state_items(${s.site},ARRAY[${nameList(domain)}]::text[],${date},${key}::text)`,
  )
  return z.array(z.strictObject({ item: z.string(), documents: z.int() })).parse(answer.rows)
}

const SearchImportRow = z.object({ day: z.string(), body: z.unknown(), created_at: z.coerce.number() })
export async function searchImportDay(tx: Tx, s: Scope, day: string) {
  const result =
    await tx.execute(sql`SELECT app.in_trash(${s.site},'backlinks.import',${day}) AS trashed,
    (SELECT body FROM data.search_link_import WHERE workspace_id=${s.site} AND day=${day}) AS body`)
  return z.object({ trashed: z.boolean(), body: z.unknown() }).parse(result.rows[0])
}
// Saved Search Console link exports of the website, newest day first.
export async function searchImports(tx: Tx, s: Scope, limit: number) {
  const result = await tx.execute(sql`SELECT day,body,created_at FROM data.search_link_import
    WHERE workspace_id=${s.site} ORDER BY day DESC LIMIT ${limit}`)
  return z.array(SearchImportRow).parse(result.rows)
}
// The saved exports without their rows.
export async function searchImportList(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT day,domains,jsonb_array_length(body->'links') AS links,
      jsonb_array_length(body->'pages') AS pages,created_at
    FROM data.search_link_import WHERE workspace_id=${s.site} ORDER BY day DESC LIMIT 400`)
  return z
    .array(
      z.object({
        day: z.string(),
        domains: z.int(),
        links: z.int(),
        pages: z.int(),
        created_at: z.coerce.number(),
      }),
    )
    .parse(result.rows)
}
export async function saveSearchImport(tx: Tx, s: Scope, day: string, body: unknown, domains: number) {
  await tx.execute(
    sql`SELECT data.save_link_import(${s.site},${day},${JSON.stringify(body)}::jsonb,${domains})`,
  )
}

const Referrers = z.object({
  kind: z.literal('traffic'),
  groupMetric: z.enum(['visitors', 'visits', 'views']),
  current: z.object({ period: z.object({ from: z.string(), to: z.string() }) }),
  groups: z.object({
    referrer: z.array(z.object({ name: z.string(), value: z.number().int().nonnegative() })).optional(),
  }),
})
// Link parts of one domain whose newest order failed in the last 30 days.
export async function linkFailures(tx: Tx, s: Scope, domain: string) {
  const result = await tx.execute(
    sql`SELECT module,failure,at,supplier FROM unnest(ARRAY[${nameList(domain)}]::text[]) AS target(name)
      CROSS JOIN LATERAL jobs.market_link_failures(${s.site},target.name)`,
  )
  return z
    .array(
      z.object({
        module: z.string(),
        failure: z.string().nullable(),
        supplier: DataSupplier.nullable(),
        at: z.coerce.number(),
      }),
    )
    .parse(result.rows)
}

// Modules of one domain whose saved list would be free again today, but may not be shown.
export async function linksWithheld(tx: Tx, s: Scope, domain: string) {
  const result = await tx.execute(
    sql`SELECT module FROM data.domain_withheld(${s.site},ARRAY[${nameList(domain)}]::text[]) ORDER BY module`,
  )
  return z.array(z.object({ module: z.string() })).parse(result.rows)
}

// Whether the website has a connected source for a module, such as Search Console.
export async function sourceConnected(tx: Tx, s: Scope, feature: 'googleSearch' | 'monitoring') {
  try {
    return await tx.transaction(async (sp) => {
      const status = await sp.execute(
        sql`SELECT data.source_status(${s.site},${feature}) IS NOT NULL AS connected`,
      )
      return status.rows[0]?.connected === true
    })
  } catch {
    return false
  }
}
// Referring hosts of the stored visitor report and its period. null: the module is
// off, nothing is connected or the person has no access. Runs in a savepoint.
export async function visitorReferrers(tx: Tx, s: Scope) {
  try {
    return await tx.transaction(async (sp) => {
      const status = await sp.execute(
        sql`SELECT s->'snapshot' AS snapshot FROM (SELECT data.source_status(${s.site},'monitoring') AS s) x`,
      )
      const parsed = Referrers.safeParse(status.rows[0]?.snapshot ?? null)
      if (!parsed.success) return null
      const { groupMetric, current, groups } = parsed.data
      return { metric: groupMetric, period: current.period, rows: groups.referrer ?? [] }
    })
  } catch {
    return null
  }
}
