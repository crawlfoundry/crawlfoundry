import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import type { AutomationRunId } from '@crawlfoundry/contracts/automation'
import type { Tx } from './connection.ts'
import { Pair, Voice } from './visibility-summary.ts'

// What the limits in core/src/measurement-alerts.ts compare. Null: nothing comparable was measured.
const n = z.int().nonnegative()

export const VisibilityFacts = z.strictObject({
  // The run before.
  at: n,
  domain: z.string(),
  // Answers that are not counted yet. Until then nothing is certain.
  waiting: n,
  pairs: z.array(Pair),
  voices: z.array(Voice),
  questions: z.array(z.strictObject({ id: DocumentId, text: z.string(), brand: z.string() })),
  spelling: z.strictObject({ names: z.array(z.string()), excludes: z.array(z.string()) }).nullable(),
  rivals: z.array(z.strictObject({ id: DocumentId, domain: z.string(), brand: z.string().nullable() })),
  // Pages of the own website the assistants no longer link to, the most cited ones by name.
  lost: n,
  pages: z.array(z.string()).max(3),
})
export type VisibilityFacts = z.infer<typeof VisibilityFacts>
export async function visibility(tx: Tx, run: AutomationRunId) {
  const { rows } = await tx.execute(sql`SELECT jobs.visibility_alert_facts(${run}) AS value`)
  return VisibilityFacts.nullable().parse(rows[0]?.value ?? null)
}

const Share = z.strictObject({ eligible: n, now: n, before: n })
export const LocalFacts = z.array(
  z.strictObject({ phrase: z.string(), device: z.string(), at: n, found: Share, top3: Share }),
)
export type LocalFacts = z.infer<typeof LocalFacts>
export async function local(tx: Tx, run: string) {
  const { rows } = await tx.execute(sql`SELECT jobs.area_alert_facts(${run}) AS value`)
  return LocalFacts.nullable().parse(rows[0]?.value ?? null)
}

export const TargetFacts = z.strictObject({
  at: n,
  count: z.int().positive(),
  keywords: z.array(z.strictObject({ phrase: z.string(), target: z.string(), now: z.string() })).max(3),
})
export type TargetFacts = z.infer<typeof TargetFacts>
export async function targets(tx: Tx, run: AutomationRunId) {
  const { rows } = await tx.execute(sql`SELECT jobs.target_alert_facts(${run}) AS value`)
  return TargetFacts.nullable().parse(rows[0]?.value ?? null)
}
