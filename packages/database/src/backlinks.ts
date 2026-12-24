import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { marketNames } from '@crawlfoundry/contracts/market-domain'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { documents, observations } from './domain-profile.ts'

const Row = z.object({
  id: z.string(),
  kind: z.enum(['linkReport', 'marketLinks']),
  body: z.unknown(),
  updated_at: z.coerce.number(),
})
export type LinkDocument = z.infer<typeof Row>

// The latest saved link observations of the given domains up to a day: per domain,
// module and rival at most `per` of them, newest first, from every website of the
// customer through the domain profile. Each is one dated purchase.
export async function linkDocuments(
  tx: Tx,
  s: Scope,
  domains: readonly string[],
  to: string,
  per: number,
) {
  const rows = await documents(tx, s, domains, ['linkReport', 'marketLinks'], to, per)
  return z.array(Row).parse(rows)
}

const nameList = (domain: string) =>
  sql.join(
    marketNames(domain).map((name) => sql`${name}`),
    sql`,`,
  )
const linkModule = (module: string) =>
  module === 'links' || module.startsWith('link') || module === 'anchors' || module === 'referrers'

// Days with a saved link observation of one domain and the modules of each day.
export async function linkDays(tx: Tx, s: Scope, domain: string) {
  const days = new Map<string, Set<string>>()
  for (const o of await observations(tx, s, domain, 2000)) {
    if (o.erased || !linkModule(o.module)) continue
    const set = days.get(o.observed_day) ?? new Set<string>()
    set.add(o.module)
    days.set(o.observed_day, set)
  }
  return [...days]
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, 60)
    .map(([date, modules]) => ({ date, modules: [...modules].sort() }))
}

// Every saved fetch of the customer's profiles: one state per domain and day with
// its modules, documents and charged cents (null without the right to see amounts),
// newest first. A repeated fetch of the same day is the same state.
export async function linkStates(tx: Tx, s: Scope, limit: number) {
  type State = {
    domain: string
    date: string
    modules: Set<string>
    ids: string[]
    at: number
    cents: number | null
  }
  const states = new Map<string, State>()
  for (const o of await observations(tx, s, null, 2000)) {
    if (o.erased || !linkModule(o.module)) continue
    const key = o.domain + '\n' + o.observed_day
    const state = states.get(key) ?? {
      domain: o.domain,
      date: o.observed_day,
      modules: new Set<string>(),
      ids: [],
      at: 0,
      cents: o.charged_cents === null ? null : 0,
    }
    state.modules.add(o.module)
    if (o.document_id && o.own) state.ids.push(o.document_id)
    state.at = Math.max(state.at, o.fetched_at)
    if (state.cents !== null && o.charged_cents !== null) state.cents += o.charged_cents
    states.set(key, state)
  }
  return [...states.values()]
    .sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at)
    .slice(0, limit)
    .map((state) => ({ ...state, modules: [...state.modules] }))
}

// Deletes the saved documents of one fetch. Each needs the right to manage the website.
export async function removeLinkState(tx: Tx, s: Scope, domain: string, date: string) {
  const docs = z.array(z.object({ id: z.string(), kind: z.string(), version: z.coerce.number() })).parse(
    (
      await tx.execute(sql`SELECT id::text AS id,kind,version FROM data.document
          WHERE workspace_id=${s.site} AND kind IN ('linkReport','marketLinks')
            AND body->>'domain' IN (${nameList(domain)}) AND body->>'date'=${date} ORDER BY id`)
    ).rows,
  )
  let removed = 0
  for (const doc of docs) {
    const answer = await tx.execute(
      sql`SELECT data.erase_document(${s.site},${doc.id}::uuid,${doc.kind},${doc.version}) AS result`,
    )
    if (/^[a-f0-9]{64}$/u.test(String(answer.rows[0]?.result))) removed++
  }
  return removed
}

const SearchImportRow = z.object({ day: z.string(), body: z.unknown(), created_at: z.coerce.number() })
// Saved Search Console link exports of the website, newest day first.
export async function searchImports(tx: Tx, s: Scope, limit: number) {
  const result = await tx.execute(sql`SELECT day,body,created_at FROM data.search_link_import
    WHERE workspace_id=${s.site} ORDER BY day DESC LIMIT ${limit}`)
  return z.array(SearchImportRow).parse(result.rows)
}
export async function saveSearchImport(tx: Tx, s: Scope, day: string, body: unknown, domains: number) {
  const at = Date.now()
  await tx.execute(sql`INSERT INTO data.search_link_import(workspace_id,day,body,domains,created_at,created_by)
    VALUES (${s.site},${day},${JSON.stringify(body)}::jsonb,${domains},${at},${s.actor})
    ON CONFLICT ON CONSTRAINT search_link_import_pk DO UPDATE SET body=excluded.body,
      domains=excluded.domains,created_at=excluded.created_at,created_by=excluded.created_by`)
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
    sql`SELECT module,failure,at FROM unnest(ARRAY[${nameList(domain)}]::text[]) AS target(name)
      CROSS JOIN LATERAL jobs.market_link_failures(${s.site},target.name)`,
  )
  return z
    .array(z.object({ module: z.string(), failure: z.string().nullable(), at: z.coerce.number() }))
    .parse(result.rows)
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
