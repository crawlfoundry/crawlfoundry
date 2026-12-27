import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { Statistics } from '@crawlfoundry/contracts/keywords'
import type { Tx } from './connection.ts'

// Keywords the second supplier found for a research (supplier_ideas.sql). Its figures stay under its
// name beside those of the first one.

// The figures of one term from the research of a market, whole from one supplier: the one that
// measured a volume, and of two the leading one. As a lateral join with one row or none.
export const researched = (
  site: string | SQL,
  { market, language }: { market: string | SQL; language: string | SQL },
  key: SQL,
) => sql`SELECT volume,difficulty,competition,cpc_minor,cpc_currency,intent,trend,measured_at,supplier,
      serp_links,additional_intents,max(received) OVER () AS fetched_at
    FROM (SELECT volume,difficulty,competition,cpc_minor,cpc_currency,intent,trend,measured_at,NULL::text AS supplier,
        serp_links,NULL::text[] AS additional_intents,coalesce(fetched_at,measured_at) AS received
      FROM data.discovery_metric WHERE workspace_id=${site} AND market=${market} AND language=${language} AND key=${key}
    UNION ALL SELECT volume,difficulty,competition,NULL::int,NULL::text,intent,trend,measured_at,supplier,
        NULL::jsonb,additional_intents,CASE WHEN volume IS NOT NULL THEN measured_at END
      FROM data.supplier_idea WHERE workspace_id=${site} AND market=${market} AND language=${language} AND key=${key}) either
    ORDER BY volume IS NULL,CASE WHEN supplier IS NOT NULL THEN supplier IS DISTINCT FROM (SELECT app.leading_supplier(${site},'keywordMetrics'))
      ELSE false END,supplier NULLS LAST LIMIT 1`

export type SupplierIdea = Omit<Statistics, 'cpc'> & { key: string }
// False when the buyer lost access or the research is gone. Then nothing of the answer may be published.
export async function save(tx: Tx, task: string, lease: string, ideas: readonly SupplierIdea[]) {
  const { rows } = await tx.execute(
    sql`SELECT data.save_supplier_ideas(${task},${lease},${JSON.stringify(ideas)}::jsonb) AS saved`,
  )
  return z.boolean().parse(rows[0]?.saved)
}
