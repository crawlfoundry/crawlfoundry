import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AgentModelCatalog,
  AgentModelTest,
  ModelPriceProof,
  ModelProbe,
  ModelRules,
  ModelSelection,
  type SetModelRules,
} from '@crawlfoundry/contracts/agent-model-catalog'
import { ModelName, type AgentRunId, type WakeId } from '@crawlfoundry/contracts/agents'
import type { Tx } from './connection.ts'

// Model list, selection and kept prices of agent runs (agent_model_catalog.sql).
// Every call goes through a definer function that checks the actor again.

async function value<T extends z.ZodType>(tx: Tx, schema: T, query: ReturnType<typeof sql>) {
  const result = await tx.execute(sql`SELECT ${query} AS value`)
  return schema.parse(result.rows[0]?.value)
}
const list = (models: readonly string[]) =>
  sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(models)}::jsonb))`
const Changed = z.strictObject({ status: z.enum(['changed', 'same', 'conflict', 'invalid']) })
const Desk = z.strictObject({
  catalog: AgentModelCatalog,
  rules: ModelRules,
  revision: z.int().nonnegative(),
  selection: ModelSelection,
})

const View = Desk.extend({ canManage: z.boolean(), used: z.array(ModelName) })
// Null until a first model passed its test. The built-in models apply until then.
const listed = <T extends z.infer<typeof Desk>>(desk: T | null) =>
  desk?.catalog.models.length ? desk : null

export async function knowledgeDesk(tx: Tx, site: WorkspaceId) {
  return listed(await value(tx, Desk.nullable(), sql`jobs.knowledge_models(${site})`))
}
export async function view(tx: Tx, team: OrganizationId) {
  return listed(await value(tx, View.nullable(), sql`app.agent_model_view(${team})`))
}
export function select(tx: Tx, team: OrganizationId, selection: ModelSelection, revision: number) {
  const models = selection.policy === 'chosen' ? list(selection.models) : sql`NULL::text[]`
  const stored = list(selection.policy === 'chosen' ? (selection.stored ?? []) : [])
  return value(tx, Changed, sql`app.set_agent_models(${team},${models},${stored},${revision}::integer)`)
}

const Control = z.strictObject({
  rules: ModelRules,
  catalog: AgentModelCatalog.nullable(),
  probes: z.array(ModelProbe),
})
export function control(tx: Tx) {
  return value(tx, Control, sql`app.agent_model_control()`)
}
export function setRules(tx: Tx, rules: SetModelRules) {
  return value(
    tx,
    Changed,
    sql`app.set_agent_model_rules(${list(rules.blocked)},${rules.maximumRunCents}::integer,${rules.allowStorage}::boolean,${rules.revision}::integer,${JSON.stringify(rules.byRole ?? null)}::jsonb)`,
  )
}

// Tests of new models (agent_model_tests.sql) ---------------------------------

const Ordered = z.array(
  z.strictObject({ release: ModelName, name: z.string(), cents: z.int().positive() }),
)
const Tests = z.strictObject({
  monthUsedCents: z.int().nonnegative(),
  last: AgentModelTest.nullable(),
})
export function tests(tx: Tx) {
  return value(tx, Tests, sql`app.agent_model_tests()`)
}
export function requestTest(tx: Tx, id: string, maximumCents: number, models: z.infer<typeof Ordered>) {
  return value(
    tx,
    Changed,
    sql`app.request_agent_model_test(${id}::uuid,${maximumCents}::integer,${JSON.stringify(models)}::jsonb)`,
  )
}
const Taken = z.strictObject({ id: z.uuid(), maximumCents: z.int().positive(), models: Ordered })
// At most one process gets an order, and only once.
export function takeTest(tx: Tx) {
  return value(tx, Taken.nullable(), sql`jobs.take_agent_model_test()`)
}
export function finishTest(
  tx: Tx,
  id: string,
  state: 'done' | 'interrupted',
  chargedCents: number,
  outcomes: AgentModelTest['outcomes'],
) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.finish_agent_model_test(${id}::uuid,${state},${chargedCents}::integer,${JSON.stringify(outcomes)}::jsonb)`,
  )
}

// Worker ----------------------------------------------------------------------

const State = z.strictObject({
  catalog: AgentModelCatalog.nullable(),
  probes: z.array(ModelProbe),
  used: z.array(ModelName),
})
export function state(tx: Tx) {
  return value(tx, State, sql`jobs.agent_model_state()`)
}
export function save(tx: Tx, catalog: AgentModelCatalog, expected: number | null) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.save_agent_models(${JSON.stringify(catalog)}::jsonb,${expected}::bigint)`,
  )
}
export function saveProbe(tx: Tx, probe: ModelProbe) {
  return value(tx, z.boolean(), sql`jobs.save_agent_model_probe(${JSON.stringify(probe)}::jsonb)`)
}
const RunDesk = Desk.extend({ approved: ModelPriceProof.nullable() })
export type RunDesk = z.infer<typeof RunDesk>
export async function runDesk(tx: Tx, workspaceId: WorkspaceId, wake: WakeId | null) {
  return listed(
    await value(tx, RunDesk.nullable(), sql`jobs.agent_models(${workspaceId},${wake}::uuid)`),
  )
}
// Call it in the transaction that admits the run and roll back on false.
export function keepPrice(tx: Tx, run: AgentRunId, proof: ModelPriceProof) {
  return value(tx, z.boolean(), sql`jobs.keep_run_price(${run},${JSON.stringify(proof)}::jsonb)`)
}
