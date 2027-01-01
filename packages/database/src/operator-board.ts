import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  OperatorAttention,
  OperatorCauses,
  OperatorChanged,
  OperatorFigures,
  OperatorOrganization,
  OperatorQueue,
  OperatorRuns,
  OperatorStopped,
  OperatorTotals,
  type OperatorRunQuery,
  type OperatorStopSales,
} from '@crawlfoundry/contracts/operator-board'
import type { Tx } from './connection.ts'

async function read<S extends z.ZodType>(tx: Tx, schema: S, statement: SQL): Promise<z.output<S>> {
  return schema.parse((await tx.execute(statement)).rows[0]?.value ?? null)
}

export const attention = (tx: Tx) =>
  read(tx, OperatorAttention.nullable(), sql`SELECT app.operator_attention() AS value`)
export const figures = (tx: Tx, from: number, until: number) =>
  read(tx, OperatorFigures.nullable(), sql`SELECT billing.operator_month(${from},${until}) AS value`)
export const causes = (tx: Tx, since: number) =>
  read(
    tx,
    OperatorCauses.or(z.strictObject({ error: z.literal('invalid_request') })).nullable(),
    sql`SELECT jobs.operator_causes(${since}) AS value`,
  )
export const runs = (tx: Tx, { state, since, cursor, reason }: OperatorRunQuery) =>
  read(
    tx,
    OperatorRuns.nullable(),
    sql`SELECT jobs.operator_runs(${state},${since},
    ${cursor?.startedAt ?? null},${cursor?.id ?? null},${cursor?.kind ?? null},${reason ?? null}) AS value`,
  )
export const queues = (tx: Tx) =>
  read(tx, OperatorQueue.nullable(), sql`SELECT jobs.operator_queue() AS value`)
export const organization = (tx: Tx, id: OrganizationId) =>
  read(tx, OperatorOrganization.nullable(), sql`SELECT app.operator_organization(${id}) AS value`)

export const stop = (tx: Tx, input: z.infer<typeof OperatorStopSales>) =>
  read(
    tx,
    OperatorChanged,
    sql`SELECT billing.operator_stop_sales(${input.channel},${input.supplier}) AS value`,
  )
export const stopAll = (tx: Tx) =>
  read(tx, OperatorStopped, sql`SELECT billing.operator_stop_all() AS value`)
export const daily = (tx: Tx, enabled: boolean) =>
  read(tx, OperatorChanged, sql`SELECT app.operator_daily(${enabled}) AS value`)

const change = OperatorChanged.or(z.strictObject({ error: z.enum(['conflict', 'forbidden']) }))
export const limit = (
  tx: Tx,
  cents: number,
  expected: number | null,
  proof: string | null,
  verified: string | null,
) =>
  read(
    tx,
    change,
    sql`SELECT billing.operator_connect_limit(${cents},${expected},${proof},${verified}) AS value`,
  )

const count = z.int().nonnegative()
const report = z.strictObject({
  key: z.string(),
  to: z.string(),
  day: count,
  figures: OperatorTotals,
  deposits: z.int(),
  credits: count,
  failed: count,
  accounts: count,
})
export const dailyReport = (tx: Tx) =>
  read(tx, report.nullable(), sql`SELECT app.operator_report() AS value`)
