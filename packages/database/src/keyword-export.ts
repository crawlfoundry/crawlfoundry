// Which stored rows an export may carry. The rules are SQL functions of the database.
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Restrict both the filter and the rows, before any measurements are read.
export async function exportingQuestions(tx: Tx) {
  await tx.execute(sql`SET LOCAL cf.question_export = 'yes'`)
}

export async function rankingExportAllowed(tx: Tx, s: Scope, ids: string[]) {
  const result = await tx.execute(
    sql`SELECT data.keyword_csv(${s.site},${sql.param(ids)}::uuid[]) AS permitted`,
  )
  return result.rows[0]?.permitted === true
}

export async function discoveryExportKeys(tx: Tx, s: Scope, run: string, keys: string[]) {
  const result = await tx.execute(
    sql`SELECT data.discovery_csv(${s.site},${run},${sql.param(keys)}::text[]) AS key`,
  )
  return new Set(z.array(z.string()).parse(result.rows.map((row) => row.key)))
}
