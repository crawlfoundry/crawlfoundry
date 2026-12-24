import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { Tx } from './connection.ts'

// One checked result of a definer function.
export async function value<T extends z.ZodType>(tx: Tx, schema: T, query: ReturnType<typeof sql>) {
  const result = await tx.execute(sql`SELECT ${query} AS value`)
  return schema.parse(result.rows[0]?.value)
}
