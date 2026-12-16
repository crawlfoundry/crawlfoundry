import { sql } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import { WorkspaceId, OrganizationId, Site } from '@crawlfoundry/contracts/access'
import {
  DailyState,
  type DailyChange,
  type Disconnect,
  SourceId,
  Provider,
  SourceFeature,
  type SourceFailure,
} from '@crawlfoundry/contracts/sources'
import type { ReportData } from '@crawlfoundry/contracts/monitoring'
import { identifier, type Database, type Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { dailyQueue } from './queue.ts'
import { files } from './history.ts'

export const supported = files.includes('daily_execution.sql')
export async function status(tx: Tx, s: Scope, q: Disconnect) {
  if (!supported) return null
  const r = await tx.execute(sql`SELECT data.daily_status(${s.site},${q.feature},${q.id}) AS value`)
  return DailyState.nullable().parse(r.rows[0]?.value)
}
export async function change(tx: Tx, s: Scope, q: Exclude<DailyChange, { action: 'status' }>) {
  if (!supported) return false
  const r = await tx.execute(
    sql`SELECT data.set_daily(${s.site},${q.feature},${q.id},${q.version},${q.action === 'enable'}) AS ok`,
  )
  return r.rows[0]?.ok === true
}

const Delivery = z.strictObject({ v: z.literal(1), id: z.uuid() })
export async function dispatch(db: Database) {
  if (!supported) return
  await db.process(async (tx) => {
    const rows = await tx.execute(sql`SELECT delivery_id FROM data.due_reports()`)
    for (const row of rows.rows) {
      const id = z.uuid().parse(row.delivery_id)
      const job = await db.queue.send(dailyQueue, Delivery.parse({ v: 1, id }), {
        id,
        db: fromDrizzle(tx, sql),
      })
      if (job !== id) throw new Error('Daily report delivery was not recorded')
    }
  })
}
export async function consume(db: Database, signal: AbortSignal) {
  if (!supported) return
  await db.queue.work(
    dailyQueue,
    { batchSize: 10, pollingIntervalSeconds: 2, burstWhenBatchFull: true },
    async (jobs) => {
      for (const job of jobs) {
        const entry = Delivery.parse(job.data)
        if (job.id !== entry.id) throw new Error('Unexpected daily delivery identity')
        if (!signal.aborted)
          await db.process(async (tx) => {
            await tx.execute(sql`SELECT data.deliver_report(${entry.id})`)
          })
      }
    },
  )
}
export const Ticket = z.strictObject({
  identity: z.strictObject({
    site: WorkspaceId,
    org: OrganizationId,
    customer: z.uuid(),
    domain: Site.shape.domain,
    actor: identifier,
  }),
  id: SourceId,
  feature: SourceFeature,
  provider: Provider,
  target: z.string().min(1).max(500),
  sealed: z.string().nullable(),
  google: z.strictObject({ id: z.uuid(), sealed: z.string() }).nullable(),
  lease: z.uuid(),
  version: z.uuid(),
})
export type Ticket = z.infer<typeof Ticket>
export async function claim(db: Database, providers: Provider[]) {
  if (!supported || !providers.length) return null
  return db.entry(async (tx) => {
    const r = await tx.execute(sql`SELECT data.take_daily(${JSON.stringify(providers)}::jsonb) AS value`)
    return Ticket.nullable().parse(r.rows[0]?.value)
  })
}
const key = (ticket: Ticket) => sql`${ticket.id},${ticket.version},${ticket.lease}`
export function active(db: Database, ticket: Ticket) {
  return db.entry(async (tx) => {
    const r = await tx.execute(sql`SELECT data.continue_daily(${key(ticket)}) AS ok`)
    return r.rows[0]?.ok === true
  })
}
export function finish(db: Database, ticket: Ticket, outcome: ReportData | SourceFailure) {
  return db.entry(async (tx) => {
    const r = await tx.execute(sql`SELECT data.finish_daily(${key(ticket)},
   ${typeof outcome === 'string' ? null : JSON.stringify(outcome)}::jsonb,${typeof outcome === 'string' ? outcome : null}) AS ok`)
    return r.rows[0]?.ok === true
  })
}
