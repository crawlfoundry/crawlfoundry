import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { type KeywordRow, RankDoubt } from '@crawlfoundry/contracts/keywords'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// The newest held back measurement per keyword, an undecided loss first.
export async function doubts(tx: Tx, s: Scope, ids: string[]) {
  const result = await tx.execute(sql`SELECT DISTINCT ON (keyword_id) keyword_id AS id,
      jsonb_strip_nulls(jsonb_build_object('state',state,'observedAt',observed_at,'depth',greatest(hits,1),
        'searched',value->'searched')) AS doubt
    FROM data.rank_doubt WHERE workspace_id=${s.site} AND keyword_id=ANY(${sql.param(ids)}::uuid[])
      AND state IN ('shallow','checking','open')
    ORDER BY keyword_id,(state='shallow'),observed_at DESC`)
  const rows = z.array(z.object({ id: z.string(), doubt: RankDoubt })).parse(result.rows)
  return new Map(rows.map((row) => [row.id, row.doubt]))
}
// Only a note on the position that is shown.
export function doubted(row: KeywordRow, held: Map<string, RankDoubt>): KeywordRow {
  const doubt = held.get(row.id)
  return doubt && row.position?.organic && doubt.observedAt > row.position.observedAt
    ? { ...row, doubt }
    : row
}
