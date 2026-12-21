import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { MarketEntry, MarketKind } from '@crawlfoundry/contracts/reader'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

export async function kinds(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.market_kinds(${s.site}) AS kinds`)
  return z.array(MarketKind).max(2).parse(result.rows[0]?.kinds)
}

export async function allowed(tx: Tx, s: Scope, kind: MarketKind, ids: string[]) {
  const result = await tx.execute(sql`SELECT data.market_page_allowed(${s.site},${kind},
    ARRAY[${sql.join(
      ids.map((id) => sql`${id}`),
      sql`,`,
    )}]::uuid[]) AS permitted`)
  return result.rows[0]?.permitted === true
}

const page = z.array(MarketEntry.extend({ items: z.array(z.unknown()).max(10) })).max(11)
export async function read(
  tx: Tx,
  s: Scope,
  kind: MarketKind,
  id: DocumentId | null,
  offset: number,
  limit: number,
) {
  const result = await tx.execute(sql`SELECT id,version,snapshot,observed,items
    FROM data.market_page(${s.site},${kind},${id},${offset},${limit})`)
  return page.parse(result.rows)
}
