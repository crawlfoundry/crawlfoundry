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
