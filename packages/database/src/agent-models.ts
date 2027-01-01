import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AgentModelCatalog,
  ModelPriceProof,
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
export const Desk = z.strictObject({
  catalog: AgentModelCatalog,
  rules: ModelRules,
  revision: z.int().nonnegative(),
  selection: ModelSelection,
})

const View = Desk.extend({ canManage: z.boolean(), used: z.array(ModelName) })
// A missing or empty list cannot authorize a catalog order.
const listed = <T extends z.infer<typeof Desk>>(desk: T | null) =>
  desk?.catalog.models.length ? desk : null

export async function comparisonDesk(tx: Tx, site: WorkspaceId) {
  return listed(await value(tx, Desk.nullable(), sql`jobs.comparison_models(${site})`))
}
export async function knowledgeDesk(tx: Tx, site: WorkspaceId) {
  return listed(await value(tx, Desk.nullable(), sql`jobs.knowledge_models(${site})`))
}
const Remote = Desk.extend({ catalog: z.null(), connectGrant: z.uuid().nullable() })
const RemoteView = Remote.extend({ canManage: z.boolean(), used: z.array(ModelName) })
export function source(tx: Tx, team: OrganizationId) {
  return value(tx, z.union([View, RemoteView]).nullable(), sql`app.agent_model_view(${team})`)
}
export async function view(tx: Tx, team: OrganizationId) {
  const desk = await source(tx, team)
  return desk && !('connectGrant' in desk) ? listed(desk) : null
}
export function relayCatalog(tx: Tx) {
  return value(
    tx,
    z.strictObject({ catalog: AgentModelCatalog, rules: ModelRules, eurPerUsd: z.string() }).nullable(),
    sql`app.relay_agent_models()`,
  )
}
export function select(tx: Tx, team: OrganizationId, selection: ModelSelection, revision: number) {
  const models = selection.policy === 'chosen' ? list(selection.models) : sql`NULL::text[]`
  const stored = list(selection.stored ?? [])
  return value(tx, Changed, sql`app.set_agent_models(${team},${models},${stored},${revision}::integer)`)
}

const Control = z.strictObject({
  rules: ModelRules,
  catalog: AgentModelCatalog.nullable(),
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

// Worker ----------------------------------------------------------------------

const State = z.strictObject({
  catalog: AgentModelCatalog.nullable(),
  excluded: z.array(ModelName),
  used: z.array(ModelName),
})
export function state(tx: Tx) {
  return value(tx, State, sql`jobs.agent_model_state()`)
}
export function claimPriceCheck(tx: Tx) {
  return value(
    tx,
    z.strictObject({ claimed: z.boolean(), at: z.int().positive() }).nullable(),
    sql`jobs.agent_model_price_check()`,
  )
}
export function save(tx: Tx, catalog: AgentModelCatalog, expected: number | null) {
  return value(
    tx,
    z.boolean(),
    sql`jobs.save_agent_models(${JSON.stringify(catalog)}::jsonb,${expected}::bigint)`,
  )
}
const RunDesk = Desk.extend({ approved: ModelPriceProof.nullable() })
export type RunDesk = z.infer<typeof RunDesk>
export async function runDesk(tx: Tx, workspaceId: WorkspaceId, wake: WakeId | null) {
  const desk = await runSource(tx, workspaceId, wake)
  return desk && !('connectGrant' in desk) ? listed(desk) : null
}
export function runSource(tx: Tx, workspaceId: WorkspaceId, wake: WakeId | null) {
  return value(
    tx,
    z.union([RunDesk, Remote.extend({ approved: z.null() })]).nullable(),
    sql`jobs.agent_models(${workspaceId},${wake}::uuid)`,
  )
}
// Call it in the transaction that admits the run and roll back on false.
export function keepPrice(tx: Tx, run: AgentRunId, proof: ModelPriceProof) {
  return value(tx, z.boolean(), sql`jobs.keep_run_price(${run},${JSON.stringify(proof)}::jsonb)`)
}
