import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

const Row = z.object({
  id: z.string(),
  kind: z.enum(['linkReport', 'marketLinks']),
  body: z.unknown(),
  updated_at: z.coerce.number(),
})
export type LinkDocument = z.infer<typeof Row>

// The latest saved link observations of the given domains up to a day: per domain,
// kind and module at most `per` of them, newest first. Each is one dated purchase.
export async function linkDocuments(
  tx: Tx,
  s: Scope,
  domains: readonly string[],
  to: string,
  per: number,
) {
  if (!domains.length) return []
  const list = sql.join(
    domains.map((domain) => sql`${domain}`),
    sql`,`,
  )
  const result = await tx.execute(sql`SELECT id,kind,body,updated_at FROM (
      SELECT id,kind,body,updated_at,row_number() OVER (
        PARTITION BY body->>'domain',kind,coalesce(body#>>'{report,type}','')
        ORDER BY body->>'date' DESC,updated_at DESC,id) AS rn
      FROM data.document
      WHERE workspace_id=${s.site} AND kind IN ('linkReport','marketLinks')
        AND body->>'domain' IN (${list}) AND body->>'date'<=${to}) ranked
    WHERE rn<=${per} ORDER BY body->>'date' DESC,updated_at DESC,id`)
  return z.array(Row).parse(result.rows)
}

// Days with a saved link observation of one domain and the modules of each day.
export async function linkDays(tx: Tx, s: Scope, domain: string) {
  const result = await tx.execute(sql`SELECT body->>'date' AS date,
      array_agg(DISTINCT coalesce(body#>>'{report,type}','links') ORDER BY coalesce(body#>>'{report,type}','links')) AS modules
    FROM data.document
    WHERE workspace_id=${s.site} AND kind IN ('linkReport','marketLinks') AND body->>'domain'=${domain}
    GROUP BY body->>'date' ORDER BY body->>'date' DESC LIMIT 60`)
  return z.array(z.object({ date: z.string(), modules: z.array(z.string()) })).parse(result.rows)
}

// Every saved fetch of the website: one per domain and day with its modules and
// documents, newest first.
export async function linkStates(tx: Tx, s: Scope, limit: number) {
  const result = await tx.execute(sql`SELECT body->>'domain' AS domain,body->>'date' AS date,
      array_agg(DISTINCT coalesce(body#>>'{report,type}','links')) AS modules,
      array_agg(id::text) AS ids,max(updated_at) AS at
    FROM data.document
    WHERE workspace_id=${s.site} AND kind IN ('linkReport','marketLinks') AND body->>'domain' IS NOT NULL
    GROUP BY body->>'domain',body->>'date' ORDER BY body->>'date' DESC,max(updated_at) DESC LIMIT ${limit}`)
  return z
    .array(
      z.object({
        domain: z.string(),
        date: z.string(),
        modules: z.array(z.string()),
        ids: z.array(z.string()),
        at: z.coerce.number(),
      }),
    )
    .parse(result.rows)
}

// Charged cents per delivered link document. Empty without the right to see amounts.
export async function linkCharges(tx: Tx, s: Scope) {
  const result = await tx.execute(
    sql`SELECT document_id::text AS id,charged FROM data.link_charges(${s.site})`,
  )
  const rows = z.array(z.object({ id: z.string(), charged: z.coerce.number() })).parse(result.rows)
  const sums = new Map<string, number>()
  for (const row of rows) sums.set(row.id, (sums.get(row.id) ?? 0) + row.charged)
  return sums
}

// Deletes the saved documents of one fetch. Each needs the right to manage the website.
export async function removeLinkState(tx: Tx, s: Scope, domain: string, date: string) {
  const docs = z.array(z.object({ id: z.string(), kind: z.string(), version: z.coerce.number() })).parse(
    (
      await tx.execute(sql`SELECT id::text AS id,kind,version FROM data.document
          WHERE workspace_id=${s.site} AND kind IN ('linkReport','marketLinks')
            AND body->>'domain'=${domain} AND body->>'date'=${date} ORDER BY id`)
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
    sql`SELECT module,failure,at FROM jobs.market_link_failures(${s.site},${domain})`,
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
