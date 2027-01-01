import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { AgentRunId } from '@crawlfoundry/contracts/agents'
import {
  Computer,
  ComputerBeatReply,
  type ComputerId,
  ComputerModel,
  ComputerProblem,
  ComputerProgram,
  ComputerReply,
  ComputerResult,
  PairedComputer,
  type ComputerBeat,
  type ComputerOrder,
  type IssueComputerCode,
  type PairComputer,
} from '@crawlfoundry/contracts/computer'
import type { Lease } from './agents.ts'
import type { Tx } from './connection.ts'

// The own computer (agent_computer.sql). Device calls carry only the SHA-256
// of the key. SQL checks key, installation epoch and organization every time.

async function value<T extends z.ZodType>(tx: Tx, schema: T, query: ReturnType<typeof sql>) {
  const result = await tx.execute(sql`SELECT ${query} AS value`)
  return schema.parse(result.rows[0]?.value)
}
const time = z.int().nonnegative()

export const ComputerRecord = z.strictObject({
  organizationId: OrganizationId,
  canManage: z.boolean(),
  computer: Computer.omit({ state: true })
    .extend({ problem: ComputerProblem.nullable(), working: z.boolean() })
    .nullable(),
})
export type ComputerRecord = z.infer<typeof ComputerRecord>
export function view(tx: Tx, team: OrganizationId) {
  return value(tx, ComputerRecord, sql`app.computer_view(${team})`)
}
export function issueCode(
  tx: Tx,
  team: OrganizationId,
  hash: string,
  input: IssueComputerCode,
  at: number,
) {
  return value(
    tx,
    time,
    sql`app.computer_code(${team},${hash},${input.program},${input.language},
      ${at}::bigint,${input.allowScheduled ?? false}::boolean)`,
  )
}
export function remove(tx: Tx, team: OrganizationId, computer: ComputerId) {
  return value(tx, z.boolean(), sql`app.computer_remove(${team},${computer})`)
}

const Pairing = PairedComputer.omit({ key: true, subscription: true }).nullable()
export function pair(
  tx: Tx,
  codeHash: string,
  keyHash: string,
  input: Pick<PairComputer, 'platform' | 'release'>,
  at: number,
) {
  return value(
    tx,
    Pairing,
    sql`app.computer_pair(${codeHash},${keyHash},${input.platform},${input.release},${at}::bigint)`,
  )
}
const Beat = z
  .strictObject({ renewed: z.boolean(), stop: z.boolean(), run: ComputerBeatReply.shape.run })
  .nullable()
export function beat(tx: Tx, keyHash: string, nextHash: string, input: ComputerBeat, at: number) {
  return value(
    tx,
    Beat,
    sql`app.computer_beat(${keyHash},${nextHash},${JSON.stringify(input)}::jsonb,${at}::bigint)`,
  )
}
const Called = z.discriminatedUnion('status', [
  z.strictObject({ status: z.enum(['denied', 'gone', 'waiting']) }),
  z.strictObject({ status: z.literal('answered'), reply: ComputerReply }),
])
type Call = { runId: AgentRunId; generation: number; callId: string; name: string; arguments: string }
export function call(tx: Tx, keyHash: string, c: Call, at: number) {
  return value(
    tx,
    Called,
    sql`app.computer_call(${keyHash},${c.runId},${c.generation}::integer,${c.callId}::uuid,${c.name},
      ${c.arguments},${at}::bigint)`,
  )
}
export function end(tx: Tx, keyHash: string, lease: Lease, result: ComputerResult, at: number) {
  return value(
    tx,
    z.enum(['ok', 'gone', 'denied']),
    sql`app.computer_end(${keyHash},${lease.runId},${lease.generation}::integer,
      ${JSON.stringify(result)}::jsonb,${at}::bigint)`,
  )
}

// Agent service --------------------------------------------------------------------

const Admitted = z.strictObject({
  runId: AgentRunId,
  generation: z.int().positive(),
  model: ComputerModel.shape.id.nullable(),
  program: ComputerProgram,
  models: z.array(ComputerModel),
})
export type Admitted = z.infer<typeof Admitted>
export function admit(
  tx: Tx,
  versions: { subscription: boolean; playbook: string; knowledge: string },
  at: number,
) {
  return value(
    tx,
    z.array(Admitted),
    sql`jobs.computer_admit(${versions.subscription}::boolean,${versions.playbook},${versions.knowledge},
      ${at}::bigint)`,
  )
}
export function offer(tx: Tx, lease: Lease, order: ComputerOrder) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.computer_offer(${lease.runId},${lease.generation}::integer,${JSON.stringify(order)}::jsonb)`,
  )
}
// The database itself ends a run without a computer, then only with a reason.
const Ended = ComputerResult.partial({ summary: true, tokens: true })
const Mail = z.strictObject({
  stop: z.boolean(),
  end: Ended.nullable(),
  calls: z.array(z.strictObject({ callId: z.uuid(), name: z.string(), arguments: z.string() })),
})
export type Mail = z.infer<typeof Mail>
export function poll(tx: Tx, lease: Lease, at: number) {
  return value(
    tx,
    Mail,
    sql`jobs.computer_poll(${lease.runId},${lease.generation}::integer,${at}::bigint)`,
  )
}
export function answer(tx: Tx, lease: Lease, callId: string, reply: ComputerReply) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.computer_answer(${lease.runId},${lease.generation}::integer,${callId}::uuid,
      ${JSON.stringify(reply)}::jsonb)`,
  )
}
export async function sweep(tx: Tx, at: number) {
  await tx.execute(sql`SELECT jobs.computer_sweep(${at}::bigint)`)
}

export * as starter from './starter.ts'
