import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { Cents, WorkspaceId, type OrganizationId } from '@crawlfoundry/contracts/access'
import { ScheduleId, ScheduleRhythm } from '@crawlfoundry/contracts/automation'
import { AgentArea } from '@crawlfoundry/contracts/agent/common'
import {
  ConnectionBudget,
  PurchasePayer,
  type Budget,
  type ConfirmBudget,
  type LowerBudget,
} from '@crawlfoundry/contracts/agent/budgets'
import {
  ApprovalReason,
  Payer,
  PurchaseKind,
  PurchaseState,
} from '@crawlfoundry/contracts/agent/purchases'
import { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import type { Tx } from './connection.ts'

// Purchases of programs (grant_mandates.sql, agent_offers.sql). SQL decides who may
// buy, what the budget allows and what the preview was. Nothing here is trusted there.
const millis = z.int().nonnegative()
const Left = z.strictObject({
  perPurchaseCents: Cents,
  periodLeftCents: Cents,
  periodEndsAt: millis,
  totalLeftCents: Cents,
  endsAt: millis,
  paused: z.boolean(),
})
export type StoredLeft = z.infer<typeof Left>
const Refused = z.strictObject({
  error: z.enum(['not_found', 'expired', 'conflict', 'limit_reached', 'not_shared']),
  // With not_shared: whose consent is missing (supplier_consent.sql).
  supplier: DataSupplier.optional(),
})
export type Refused = z.infer<typeof Refused>
const view = {
  id: z.uuid(),
  workspaceId: WorkspaceId,
  kind: PurchaseKind,
  payer: Payer,
  maximumCents: Cents,
  reason: ApprovalReason.nullable(),
  state: PurchaseState,
  number: z.int().positive().nullable(),
  openUntil: millis.nullable(),
  note: z.string().nullable(),
  chargedCents: Cents.nullable(),
  runs: z.array(z.uuid()),
  scheduleId: ScheduleId.nullable(),
}
const View = z.strictObject({ ...view, budget: Left.nullable() })
export type StoredPurchase = z.infer<typeof View>
const Taken = z.strictObject({ take: z.unknown(), input: z.unknown(), kind: PurchaseKind })
const Place = z.strictObject({
  ...{ area: AgentArea, workspaceId: WorkspaceId, kind: PurchaseKind },
  input: z.unknown(),
})
export type StoredPlace = z.infer<typeof Place>
const Plan = z.strictObject({
  perRunCents: Cents,
  perMonthCents: Cents,
  totalCents: Cents,
  endsAt: millis,
})
export type PurchasePlan = z.infer<typeof Plan>
const Approval = z.strictObject({
  ...view,
  number: z.int().positive(),
  openUntil: millis,
  budget: Left.nullable(),
  shown: z.unknown(),
  expiresAt: millis,
  requestedAt: millis,
  supplierUsd: DecimalAmount.nullable(),
  plan: Plan.nullable(),
  connection: z.strictObject({ id: z.uuid(), label: z.string() }),
  person: z.string().nullable(),
  decides: z.boolean(),
  // Only with a single question.
  input: z.unknown().optional(),
})
export type StoredApproval = z.infer<typeof Approval>

const value = async (tx: Tx, query: SQL): Promise<unknown> => (await tx.execute(query)).rows[0]?.value
const json = (input: unknown) => sql`${JSON.stringify(input)}::jsonb`

export type Offer = {
  kind: string
  fingerprint: string
  input: unknown
  order: unknown
  quotes: { source: string; id: string }[]
  needs: { supplier: string; product: string; account: string }[]
  shown: unknown
  payer: Payer
  maximumCents: number
  supplierUsd: string | null
  fresh: boolean
  plan: PurchasePlan | null
  expiresAt: number
}
const Saved = z.union([
  Refused,
  z.strictObject({
    id: z.uuid(),
    reason: ApprovalReason.nullable(),
    expiresAt: millis,
    budget: Left.nullable(),
  }),
  // Nothing to buy: only what the budget has left.
  z.strictObject({ budget: Left.nullable() }),
])
// Named, because the inferred union would drop the case with an ID.
export async function save(tx: Tx, site: WorkspaceId, offer: Offer): Promise<z.infer<typeof Saved>> {
  if (
    offer.kind === 'ai_visibility.lab' &&
    offer.order !== null &&
    (offer.payer !== 'supplier' || offer.plan !== null || offer.supplierUsd === null)
  ) {
    return Refused.parse({ error: 'conflict' })
  }
  return Saved.parse(await value(tx, sql`SELECT jobs.save_agent_offer(${site},${json(offer)}) AS value`))
}
// What the calling connection may still spend here. Null without a budget.
export async function leftHere(tx: Tx, site: WorkspaceId) {
  return Left.nullable().parse(await value(tx, sql`SELECT jobs.agent_budget(${site}) AS value`))
}
const PlansMonth = z.strictObject({
  perPeriodCents: Cents,
  plans: z.array(
    z.strictObject({
      rhythm: ScheduleRhythm,
      perRunCents: Cents,
      perMonthCents: Cents.nullable(),
    }),
  ),
})
// The budget of one period and the other schedules that run on it. Null without a budget.
export async function plansMonth(tx: Tx, site: WorkspaceId, except: ScheduleId | null) {
  const query = sql`SELECT jobs.agent_plans_month(${site},${except}::uuid) AS value`
  return PlansMonth.nullable().parse(await value(tx, query))
}
// The same without a website, for the connection that calls. Null without a budget in force.
export async function ownBudget(tx: Tx) {
  return Left.nullable().parse(await value(tx, sql`SELECT app.own_budget() AS value`))
}
// Whether this installation buys its data through Connect. It then has rates like an
// installation with an account of its own, but the connected organization pays.
export async function throughConnect(tx: Tx, area: 'data' | 'answers' = 'data') {
  return (await value(tx, sql`SELECT app.supply_source(${area}) AS value`)) === 'connect'
}
export async function place(tx: Tx, id: string) {
  return Place.nullable().parse(
    await value(tx, sql`SELECT jobs.agent_offer_place(${id}::uuid) AS value`),
  )
}
export async function take(tx: Tx, site: WorkspaceId, id: string) {
  return z
    .union([Refused, Taken, View])
    .parse(await value(tx, sql`SELECT jobs.take_agent_offer(${site},${id}::uuid) AS value`))
}
export async function done(tx: Tx, site: WorkspaceId) {
  return View.parse(await value(tx, sql`SELECT jobs.agent_purchase_done(${site}) AS value`))
}
const Answered = z.union([Refused, View])
export async function ask(tx: Tx, site: WorkspaceId, id: string, words: string) {
  return Answered.parse(
    await value(tx, sql`SELECT jobs.ask_agent_approval(${site},${id}::uuid,${words}) AS value`),
  )
}
export async function withdraw(tx: Tx, site: WorkspaceId, id: string) {
  return Answered.parse(
    await value(tx, sql`SELECT jobs.withdraw_agent_approval(${site},${id}::uuid) AS value`),
  )
}

// The questions of programs on one website, for the people who answer them.
export async function approvals(tx: Tx, site: WorkspaceId, number: number | null) {
  return z
    .array(Approval)
    .parse(await value(tx, sql`SELECT jobs.agent_approvals(${site},${number}::integer) AS value`))
}
export async function price(tx: Tx, site: WorkspaceId, number: number, offer: Offer) {
  return z
    .union([Refused, z.strictObject({ id: z.uuid().nullable(), expiresAt: millis.optional() })])
    .parse(
      await value(
        tx,
        sql`SELECT jobs.price_agent_approval(${site},${number}::integer,${json(offer)}) AS value`,
      ),
    )
}
export async function takeApproval(
  tx: Tx,
  site: WorkspaceId,
  number: number,
  consent: { offerId: string; maximumCents: number; supplierUsd: string | null },
) {
  return z
    .union([Refused, z.strictObject({ done: z.literal(true) }), Taken.extend({ id: z.uuid() })])
    .parse(
      await value(
        tx,
        sql`SELECT jobs.take_agent_approval(${site},${number}::integer,${consent.offerId}::uuid,${consent.maximumCents}::integer,${consent.supplierUsd}) AS value`,
      ),
    )
}
const Outcome = z.enum(['ok', 'not_found', 'conflict'])
export async function decline(tx: Tx, site: WorkspaceId, number: number) {
  return Outcome.parse(
    await value(tx, sql`SELECT jobs.decline_agent_approval(${site},${number}::integer) AS value`),
  )
}

// This installation has only example data, see budget_payer.sql.
export async function exampleSupply(tx: Tx) {
  await tx.execute(sql`SELECT set_config('cf.supply','example',true)`)
}
// The budget of a connection. Every function asks for an owner in the browser.
export async function payer(tx: Tx, team: OrganizationId) {
  return PurchasePayer.parse(await value(tx, sql`SELECT app.payer_now(${team}) AS value`))
}
export async function confirmBudget(
  tx: Tx,
  team: OrganizationId,
  id: string,
  budget: ConfirmBudget,
  wording: string,
) {
  return Outcome.parse(
    await value(
      tx,
      sql`SELECT app.confirm_mandate(${team},${id}::uuid,${json(budget)},${wording}) AS value`,
    ),
  )
}
export async function lowerBudget(tx: Tx, team: OrganizationId, id: string, budget: LowerBudget) {
  return Outcome.parse(
    await value(tx, sql`SELECT app.lower_mandate(${team},${id}::uuid,${json(budget)}) AS value`),
  )
}
export async function setBudget(
  tx: Tx,
  team: OrganizationId,
  id: string,
  budgetId: Budget['id'],
  action: 'pause' | 'resume' | 'end',
) {
  return Outcome.parse(
    await value(
      tx,
      sql`SELECT app.set_mandate(${team},${id}::uuid,${budgetId}::uuid,${action}) AS value`,
    ),
  )
}
export async function budget(tx: Tx, team: OrganizationId, id: string) {
  return ConnectionBudget.nullable().parse(
    await value(tx, sql`SELECT app.connection_budget(${team},${id}::uuid) AS value`),
  )
}
const Listed = z.strictObject({
  ...view,
  at: millis,
  site: z.strictObject({ id: WorkspaceId, domain: z.string() }),
  person: z.string().nullable(),
  allowedBy: z.enum(['budget', 'person']).nullable(),
})
export async function purchases(
  tx: Tx,
  team: OrganizationId,
  id: string,
  { before, limit }: { before: { at: number; id: string } | null; limit: number },
) {
  return z
    .array(Listed)
    .nullable()
    .parse(
      await value(
        tx,
        sql`SELECT jobs.connection_purchases(${team},${id}::uuid,${before?.at ?? null}::bigint,${before?.id ?? null}::uuid,${limit}::integer) AS value`,
      ),
    )
}
// Buying is one right, changing what the website keeps is another. A person of the app has both.
export async function mayChange(tx: Tx, site: WorkspaceId, area: AgentArea) {
  const { rows } = await tx.execute(
    sql`SELECT app.channel()='app' OR app.grant_allows(${site},${area},'write') IS TRUE AS ok`,
  )
  return rows[0]?.ok === true
}

export const OwnBudget = ConnectionBudget.pick({ connectionId: true, daily: true }).extend({
  budget: ConnectionBudget.shape.budget
    .unwrap()
    .omit({ wording: true, confirmedBy: true })
    .strip()
    .nullable(),
})
export async function ownConnectionBudget(tx: Tx, team: OrganizationId, id: string) {
  return OwnBudget.nullable().parse(
    await value(tx, sql`SELECT app.connection_budget(${team},${id}::uuid) AS value`),
  )
}
