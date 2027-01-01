import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { Approval, UpdateEvent } from '@crawlfoundry/contracts/updates'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// Entries after this key and before until, oldest first.
export type Window = { after: number; id: string; until: number; size: number }

async function read<S extends z.ZodType>(tx: Tx, schema: S, call: SQL): Promise<z.output<S>> {
  return schema.parse((await tx.execute(sql`SELECT ${call} AS value`)).rows[0]?.value)
}
const Events = z.array(UpdateEvent)
export const siteEvents = (
  tx: Tx,
  scope: Scope,
  w: Window,
  kind: 'task' | 'notification' | null = null,
) =>
  read(
    tx,
    Events,
    sql`app.filtered_site_events(${scope.site},${kind},${w.after},${w.id},${w.until},${w.size})`,
  )
export const organizationEvents = (tx: Tx, org: string, w: Window) =>
  read(tx, Events, sql`app.organization_events(${org},${w.after},${w.id},${w.until},${w.size})`)
const Approvals = z.array(Approval)
export const siteApprovals = (tx: Tx, scope: Scope) =>
  read(tx, Approvals, sql`app.site_approvals(${scope.site})`)
// Purchases a program may not make without a person (agent_plans.sql).
export const purchaseQuestions = (tx: Tx, scope: Scope) =>
  read(tx, Approvals, sql`jobs.purchase_questions(${scope.site})`)
export const organizationApprovals = (tx: Tx, org: string) =>
  read(tx, Approvals, sql`app.organization_approvals(${org})`)
