import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { AutomationRunId } from '@crawlfoundry/contracts/automation'
import { ActionEvent } from '@crawlfoundry/contracts/task-work'
import type { Tx } from './connection.ts'
import { stored } from './measured-reports.ts'

// What a schedule that only watches finds stored (schedule_watch.sql). Null: no source is connected,
// its module is off or no rule asks for it.
export const WatchFacts = z.strictObject({
  googleSearch: stored.googleSearch.nullable(),
  monitoring: stored.monitoring.nullable(),
  // Local measurements that ended since the date before.
  local: z.array(z.uuid()),
  tasks: z.array(ActionEvent),
  // The rules that already reported a state that was still going on.
  raised: z.array(z.string()),
})
export type WatchFacts = z.infer<typeof WatchFacts>
export async function facts(tx: Tx, run: AutomationRunId) {
  const { rows } = await tx.execute(sql`SELECT jobs.watch_facts(${run}) AS value`)
  return WatchFacts.nullable().parse(rows[0]?.value ?? null)
}
export async function note(tx: Tx, run: AutomationRunId, raised: string[]) {
  await tx.execute(sql`SELECT jobs.note_watch(${run},${JSON.stringify(raised)}::jsonb)`)
}
