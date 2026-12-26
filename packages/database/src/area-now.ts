import { sql } from 'drizzle-orm'
import { AreaNow, type AreaScheduleId, type DocumentId } from '@crawlfoundry/contracts/documents'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// By a measurement of the grid, or by the grid itself.
export async function read(tx: Tx, s: Scope, by: { document: DocumentId } | { grid: AreaScheduleId }) {
  const document = 'document' in by ? by.document : null
  const grid = 'grid' in by ? by.grid : null
  const result = await tx.execute(
    sql`SELECT jobs.area_now(${s.site},${document}::uuid,${grid}::uuid) AS value`,
  )
  return AreaNow.parse(result.rows[0]?.value)
}
