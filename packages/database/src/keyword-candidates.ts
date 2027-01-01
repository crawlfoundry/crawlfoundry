// The keywords of a selection for a purchase of search volume.
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { BulkFilter, Keyword, KeywordId } from '@crawlfoundry/contracts/keywords'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { buildFilter, recent, recentCtes, roomy, volume } from './keyword-library.ts'

// Each text once, the most searched in the country first. fits: same country and language.
export async function volumeCandidates(
  tx: Tx,
  s: Scope,
  chosen: { ids: KeywordId[] } | { filter: BulkFilter },
  { market, language }: Pick<Keyword, 'market' | 'language'>,
) {
  await roomy(tx)
  const filter = 'filter' in chosen ? chosen.filter : {}
  const picked =
    'filter' in chosen
      ? await buildFilter(tx, s, chosen.filter)
      : sql`k.workspace_id=${s.site} AND k.id=ANY(${sql.param(chosen.ids)}::uuid[])`
  const result =
    await tx.execute(sql`WITH ${sql.join([...recentCtes(s, filter), sql`picked AS (`], sql`,`)}
     SELECT k.normalized AS key,min(k.phrase) AS phrase,max(${volume}) AS volume,
       bool_or(k.market=${market} AND k.language=${language}) AS fits
     FROM data.keyword k ${recent(s, filter)} WHERE ${picked} GROUP BY k.normalized)
   SELECT key,phrase,fits FROM picked ORDER BY volume DESC NULLS LAST,key`)
  return z
    .array(z.strictObject({ key: z.string(), phrase: z.string(), fits: z.boolean() }))
    .parse(result.rows)
}
