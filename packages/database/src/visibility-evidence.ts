import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, Prompt } from '@crawlfoundry/contracts/documents'
import { AnswerOrigin, BrandSpelling, type AnswerFindings } from '@crawlfoundry/contracts/visibility'
import type { Tx } from './connection.ts'

const Waiting = z.strictObject({
  workspaceId: WorkspaceId,
  domain: z.string(),
  own: BrandSpelling.nullable(),
  rivals: z.array(
    z.strictObject({ domain: z.string(), brand: z.string().nullable(), names: z.array(z.string()) }),
  ),
  answers: z.array(
    z.strictObject({
      id: DocumentId,
      version: z.int().nonnegative(),
      // Read by the caller. One unreadable answer must not hold up the others.
      body: z.unknown(),
      origin: AnswerOrigin,
      cut: z.boolean(),
      brand: Prompt.shape.brand.nullable(),
    }),
  ),
})
export type Count = { id: DocumentId; version: number } & (AnswerFindings | { unreadable: true })

// Marks the next answers of a website whose competitors or spellings changed. False when none waits.
export async function reset(tx: Tx, most: number) {
  const { rows } = await tx.execute(sql`SELECT data.reset_answer_counts(${most}) AS more`)
  return rows[0]?.more === true
}

// Answers whose stored counts are missing or come from an older rule, for each website.
export async function uncounted(tx: Tx, rule: number, most: number) {
  const { rows } = await tx.execute<{ waiting: unknown }>(
    sql`SELECT data.uncounted_answers(${rule},${most}) AS waiting`,
  )
  return z.array(Waiting).parse(rows[0]?.waiting)
}

// How many were stored. Answers that changed in the meantime wait for the next time.
export async function record(tx: Tx, site: WorkspaceId, rule: number, counts: readonly Count[]) {
  const items = counts.map((count) =>
    'unreadable' in count
      ? { id: count.id, version: count.version, mentioned: null, cited: null, links: [], brands: [] }
      : count,
  )
  const { rows } = await tx.execute(
    sql`SELECT data.record_answer_counts(${site}::uuid,${rule},${JSON.stringify(items)}::jsonb) AS stored`,
  )
  return z.object({ stored: z.int().nonnegative() }).parse(rows[0]).stored
}
