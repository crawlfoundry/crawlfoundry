import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId, PackageId, Site, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ChangeImpact,
  ImpactContext,
  ImpactMeasurement,
  SearchMetrics,
  SearchTerm,
  TaskImpact,
  impactDays,
} from '@crawlfoundry/contracts/agents'
import { SourceId, type SourceFailure } from '@crawlfoundry/contracts/sources'
import { identifier, type Database, type Tx } from './connection.ts'
import type { Scope } from './access.ts'

// What one implemented task brought (impact.sql). Triggers start and end a
// measurement. The web server reads Search Console in the background, without a
// session: take, continue while a request is open, finish.

export async function task(tx: Tx, s: Scope, id: PackageId) {
  const result = await tx.execute(sql`SELECT data.task_impact(${s.site},${id}) AS value`)
  return TaskImpact.omit({ connection: true }).nullable().parse(result.rows[0]?.value)
}
export async function change(tx: Tx, s: Scope, id: PackageId, input: ChangeImpact) {
  const body = ChangeImpact.parse(input)
  const pages = 'pages' in body ? JSON.stringify(body.pages) : '[]'
  const result = await tx.execute(
    sql`SELECT data.change_impact(${s.site},${id},${body.action},ARRAY(SELECT jsonb_array_elements_text(${pages}::jsonb))) AS value`,
  )
  return z.enum(['changed', 'same', 'conflict', 'invalid', 'not_found']).parse(result.rows[0]?.value)
}

export const Ticket = z.strictObject({
  identity: z.strictObject({
    site: WorkspaceId,
    org: OrganizationId,
    customer: z.uuid(),
    domain: Site.shape.domain,
    // The manager who owns the Google account.
    actor: identifier,
  }),
  id: SourceId,
  provider: z.literal('gsc'),
  target: z.string().min(1).max(500),
  sealed: z.string(),
  google: z.strictObject({ id: z.uuid(), sealed: z.string() }),
  packageId: PackageId,
  pages: ImpactMeasurement.shape.pages.min(1),
  windows: ImpactMeasurement.shape.windows,
  lease: z.uuid(),
  stamp: z.string().regex(/^[0-9a-f]{64}$/),
})
export type Ticket = z.infer<typeof Ticket>

const part = z
  .strictObject({ days: z.int().min(0).max(impactDays), metrics: SearchMetrics.nullable() })
  .refine((row) => row.days > 0 === (row.metrics !== null))
export const Reading = z.strictObject({
  before: part,
  after: part,
  context: ImpactContext.omit({ others: true }),
  terms: z.array(SearchTerm).max(100).nullable(),
})
export type Reading = z.infer<typeof Reading>

export function take(db: Database, at: number) {
  return db.entry(async (tx) => {
    const result = await tx.execute(sql`SELECT data.take_impact(${at}::bigint) AS value`)
    return Ticket.nullable().parse(result.rows[0]?.value)
  })
}
const key = (t: Ticket) => sql`${t.identity.site},${t.packageId},${t.lease},${t.stamp}`
export function active(db: Database, ticket: Ticket) {
  return db.entry(async (tx) => {
    const result = await tx.execute(sql`SELECT data.continue_impact(${key(ticket)}) AS ok`)
    return result.rows[0]?.ok === true
  })
}
export function finish(db: Database, ticket: Ticket, outcome: Reading | SourceFailure, at: number) {
  const failed = typeof outcome === 'string'
  const reading = failed ? null : JSON.stringify(Reading.parse(outcome))
  return db.entry(async (tx) => {
    const result = await tx.execute(
      sql`SELECT data.finish_impact(${key(ticket)},${reading}::jsonb,${failed ? outcome : null},${at}::bigint) AS value`,
    )
    return z.enum(['done', 'measuring', 'not_measurable', 'failed', 'gone']).parse(result.rows[0]?.value)
  })
}
