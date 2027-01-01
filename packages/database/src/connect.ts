import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import {
  ConnectOverview,
  type Challenge,
  type Consent,
  type ConnectAgentCall,
  type ConnectAgentProfile,
  type RelayRequest,
} from '@crawlfoundry/contracts/connect'
import { sqlState, StorageError, type Tx } from './connection.ts'

export async function cleanup(tx: Tx) {
  await tx.execute(sql`SELECT billing.connect_cleanup()`)
}

export function relayError(error: unknown): never {
  if (sqlState(error) === '42501') throw new StorageError('forbidden')
  throw error
}

// Assigned to this organization, whether or not its rights can be confirmed right now.
export async function assigned(tx: Tx, team: OrganizationId, grant: string) {
  const result = await tx.execute(sql`SELECT billing.connect_enabled(${team},${grant}) AS ok`)
  return result.rows[0]?.ok === true
}

export async function active(tx: Tx, team: OrganizationId, grant: string) {
  const result = await tx.execute(sql`SELECT billing.connect_enabled(${team},${grant})
    AND billing.connect_access(${grant},true) AS ok`)
  return result.rows[0]?.ok === true
}

const projection = ConnectOverview.omit({
  kind: true,
  cloudBalance: true,
  service: true,
  disclosure: true,
})
export async function overview(
  tx: Tx,
  team: OrganizationId,
  stamp: string,
  grant: string | null,
  priceVersion: number,
  permit: { reference: string; validUntil: number; accountHash?: string },
) {
  const result = await tx.execute(sql`SELECT billing.connect_overview(
    ${team},${stamp},${grant},${priceVersion},${JSON.stringify(permit)}::jsonb) AS view`)
  return projection.nullable().parse(result.rows[0]?.view)
}

export async function allocate(
  tx: Tx,
  team: OrganizationId,
  stamp: string,
  revision: number,
  grant: string,
  limit: number | null,
) {
  const result = await tx.execute(
    sql`SELECT billing.connect_allocate(${team},${stamp},${revision},${grant},${limit}) AS ok`,
  )
  return result.rows[0]?.ok === true
}

export async function manage(
  tx: Tx,
  team: OrganizationId,
  stamp: string,
  revision: number,
  side: 'local' | 'cloud',
  action: string,
  terms: Challenge | Consent | { id: string },
) {
  if (action === 'issue') {
    const result = await tx.execute(
      sql`SELECT billing.connect_issue(${team},${stamp},${revision},${JSON.stringify(terms)}::jsonb)::float8 AS issued`,
    )
    return z.int().positive().nullable().parse(result.rows[0]?.issued)
  }
  const result = await tx.execute(
    sql`SELECT billing.connect_manage(${team},${stamp},${revision},${side},${action},${JSON.stringify(terms)}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}

export async function control(
  tx: Tx,
  request: RelayRequest,
  keyHash: string,
  tariff?: Pick<RateCard, 'priceVersion' | 'eurPerUsd' | 'metricsBase' | 'metricsEach'> & {
    payer: string
    reference: string
    validUntil: number
    accountHash: string
  },
) {
  const call = request.call.action === 'redeem' && tariff ? { ...request.call, tariff } : request.call
  const result = await tx.execute(
    sql`SELECT billing.connect_control(${request.grant},${request.installation},${keyHash},${JSON.stringify(call)}::jsonb) AS reply`,
  )
  return result.rows[0]?.reply
}

export async function balanceStatus(
  tx: Tx,
  request: RelayRequest,
  keyHash: string,
  profile: {
    payer: string
    priceVersion: number
    agreement: { reference: string }
    approvedLoginHash: string
  },
) {
  const result = await tx.execute(sql`SELECT billing.connect_balance_status(
    ${request.grant},${request.installation},${keyHash},${profile.payer},${profile.priceVersion},
    ${profile.agreement.reference},${profile.approvedLoginHash}) AS reply`)
  return result.rows[0]?.reply
}

export async function start(
  tx: Tx,
  request: RelayRequest,
  keyHash: string,
  fingerprint: string,
  price: number,
  exposure: number,
  live?: { payer: string; riskLimit: number; accountHash: string },
) {
  if (request.call.action !== 'metrics') throw new Error('Expected metrics')
  const sale = sql`${request.grant},${request.installation},${keyHash},${request.call.operation},${fingerprint},${price},${exposure}`
  const result = await tx.execute(
    live
      ? sql`SELECT billing.connect_remote(${sale},${request.call.priceVersion},${live.payer},${live.riskLimit},${live.accountHash}) AS sale`
      : sql`SELECT billing.connect_start(${sale}) AS sale`,
  )
  return z.uuid().nullable().parse(result.rows[0]?.sale)
}

// Agent runs. The profile hash binds every round to the opened order.
type AgentOrder = { request: RelayRequest; keyHash: string; operation: string }
const pairing = ({ request, keyHash }: AgentOrder) =>
  sql`${request.grant},${request.installation},${keyHash}`
export async function agentOpen(
  tx: Tx,
  order: AgentOrder,
  call: Extract<ConnectAgentCall, { action: 'agent-open' }>,
  hash: { body: string; profile: string },
  model: Pick<ConnectAgentProfile, 'model'> & { eurPerUsd: string },
) {
  const result =
    await tx.execute(sql`SELECT billing.connect_agent_open(${pairing(order)},${order.operation},
    ${hash.body},${call.maximumCents}::integer,${hash.profile},${model.model},${model.eurPerUsd}) AS reply`)
  return result.rows[0]?.reply
}
export async function agentBegin(
  tx: Tx,
  order: AgentOrder,
  round: number,
  hash: { body: string; profile: string },
  maximumUsd: string,
) {
  const result =
    await tx.execute(sql`SELECT billing.connect_agent_begin(${pairing(order)},${order.operation},
    ${round}::integer,${hash.body},${hash.profile},${maximumUsd}::numeric) AS started`)
  return result.rows[0]?.started === true
}
export async function agentEnd(
  tx: Tx,
  order: AgentOrder,
  round: number,
  outcome:
    | { state: 'failed' | 'lost'; reason?: 'model_price' }
    | { state: 'ready'; usd: string; inputTokens: number; outputTokens: number; reply: unknown },
) {
  await tx.execute(sql`SELECT billing.connect_agent_end(${order.request.grant},${order.operation},
    ${round}::integer,${JSON.stringify(outcome)}::jsonb)`)
}
// Keep the seller's recorded rate out of the signed status reply.
export async function agentTurnView(tx: Tx, order: AgentOrder, round: number | null, close = false) {
  const result = await tx.execute(sql`SELECT v-'eurPerUsd' AS reply,v->>'eurPerUsd' AS rate
      FROM billing.connect_agent_control(${pairing(order)},${order.operation},${round}::integer,${close}) AS v`)
  const row = result.rows[0]
  return { reply: row?.reply, eurPerUsd: z.string().nullable().parse(row?.rate) }
}
export async function agentControl(tx: Tx, order: AgentOrder, round: number | null, close = false) {
  return (await agentTurnView(tx, order, round, close)).reply
}

export async function allowed(tx: Tx, sale: string, grant: string) {
  const result = await tx.execute(sql`SELECT billing.connect_dispatch(${sale},${grant}) AS allowed`)
  return result.rows[0]?.allowed === true
}

export async function finish(tx: Tx, sale: string, values: unknown) {
  await tx.execute(sql`SELECT billing.connect_finish(${sale},${JSON.stringify(values)}::jsonb)`)
}

export async function mark(
  tx: Tx,
  sale: string,
  grant: string,
  tag: string,
  metadata: string,
  charges: number[],
) {
  const result = await tx.execute(
    sql`SELECT billing.connect_mark(${sale},${grant},${tag},${metadata},${JSON.stringify(charges)}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}

const pending = z.strictObject({
  sale: z.uuid(),
  tag: z.string(),
  metadata: z.string(),
  sentAt: z.int().positive(),
  eurPerUsd: RateCard.shape.eurPerUsd.nullable(),
})
export type Pending = z.infer<typeof pending>
export async function reviewAllowed(
  tx: Tx,
  sale: string,
  payer: string,
  agreement: string,
  account: string,
  version: number,
) {
  const result = await tx.execute(
    sql`SELECT billing.connect_review_allowed(${sale},${payer},${agreement},${account},${version}) AS ok`,
  )
  return result.rows[0]?.ok === true
}

export async function review(
  tx: Tx,
  payer: string,
  agreement: string,
  account: string,
  version: number,
) {
  const result = await tx.execute(
    sql`SELECT billing.connect_review_next(${payer},${agreement},${account},${version}) AS line`,
  )
  return pending.nullable().parse(result.rows[0]?.line)
}
