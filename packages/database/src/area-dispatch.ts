import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { WorkspaceId, OrganizationId } from '@crawlfoundry/contracts/access'
import { AreaConfig, AreaGridConfig, AreaScheduleId, MapsPlace } from '@crawlfoundry/contracts/documents'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import type { KeywordDelivery, RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import type { Database } from './connection.ts'

const Target = z.object({ id: AreaScheduleId, workspaceId: WorkspaceId, organizationId: OrganizationId })
type Target = z.infer<typeof Target>
const tag = z.string().regex(/^[0-9a-f]{64}$/)
const Ticket = z.object({
  tag,
  taskId: z.guid(),
  costUsd: DecimalAmount,
  refused: z.literal(true).optional(),
})
const Point = z
  .union([
    z.object({ urls: z.array(z.string()).min(1).max(100) }),
    z.object({
      checked: z.int().min(0).max(20),
      rank: z.int().min(1).max(20).nullable(),
      places: z.array(MapsPlace).max(20),
    }),
  ])
  .nullable()
const Run = z.object({
  run: z.uuid(),
  acceptedAt: z.int().positive(),
  index: z.int().nonnegative(),
  config: AreaConfig,
  // The approved section of the map per device, only for a Maps grid.
  zoom: z.partialRecord(z.enum(['mobile', 'desktop']), z.int().min(3).max(21)).nullable(),
  domain: WebsiteDomain,
  units: z.int().positive(),
  maximumUsd: DecimalAmount,
  // The price of one point in the approval.
  unitUsd: DecimalAmount,
})
const Claim = z.discriminatedUnion('phase', [
  // The next batch that was not sent yet.
  Run.extend({ phase: z.literal('send') }),
  // The oldest batch that was sent.
  Run.extend({
    phase: z.literal('collect'),
    tags: z.array(tag).min(1).max(100),
    sentAt: z.int().positive(),
    tickets: z.array(Ticket).max(100).nullable(),
    answers: z.array(Point).max(225),
    pollStart: z.int().min(0).max(99),
    polled: z
      .array(z.object({ point: Point, confirmedUsd: DecimalAmount.nullish() }).nullable())
      .max(100),
    // Sent an hour ago, so a receipt missing from the list counts as missing.
    aged: z.boolean(),
    // Older than a day and tried for another hour without success.
    overdue: z.boolean(),
    // No other batch is open and none follows, so its order may be closed.
    closable: z.boolean(),
  }),
])
type Action =
  'check' | 'intent' | 'resend' | 'accept' | 'sent' | 'wait' | 'advance' | 'skip' | 'unfit' | 'stop'

export function due(db: Database, scope?: Omit<Target, 'id'>) {
  return db.process(async (tx) => {
    const result =
      await tx.execute(sql`SELECT id,workspace_id AS "workspaceId",organization_id AS "organizationId"
    FROM jobs.area_due(${scope?.workspaceId ?? null},${scope?.organizationId ?? null})`)
    return z.array(Target).parse(result.rows)
  })
}

export async function claim(db: Database, target: Target, card: RateCard | undefined, collects = false) {
  const token = randomUUID()
  const identity = sql`${target.id},${target.workspaceId},${target.organizationId}`
  // An account that only collects names itself but no price, so nothing is approved with it.
  const terms = collects
    ? sql`${JSON.stringify({ accountId: card?.accountId })}::jsonb`
    : sql`jobs.area_rates(${card ? JSON.stringify(card) : null}::jsonb)`
  const data = await db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT jobs.area_claim(${identity},${token},${terms}) AS result`)
    return Claim.nullable().parse(result.rows[0]?.result)
  })
  if (!data) return null
  return {
    ...data,
    step(this: void, action: Action, payload?: unknown) {
      return db.process(async (tx) => {
        const result =
          await tx.execute(sql`SELECT jobs.area_step(${identity},${data.run},${token},${data.index},
     ${action},${JSON.stringify(payload) ?? null}::jsonb) AS ok`)
        return result.rows[0]?.ok === true
      })
    },
  }
}
export type AreaClaim = NonNullable<Awaited<ReturnType<typeof claim>>>
export type OpenBatch = Extract<AreaClaim, { phase: 'collect' }>

const Missing = z.strictObject({
  index: z.int().nonnegative(),
  document: z.uuid(),
  sentAt: z.int().positive(),
  ticket: Ticket.strict(),
  priceOnly: z.boolean(),
  confirmedUsd: DecimalAmount.nullable(),
})
const Recovery = z.strictObject({
  config: AreaGridConfig,
  missing: z.int().nonnegative().max(9000),
  points: z.array(Missing).min(1).max(100),
})
export type RecoveredPoint = z.output<typeof Missing> & { urls?: string[]; finalUsd?: string }

export async function redelivery(db: Database, job: KeywordDelivery, card: RateCard) {
  const token = randomUUID()
  const access = sql`${job.id},${job.workspaceId},${job.organizationId},jobs.area_rates(${JSON.stringify(card)}::jsonb),${token}`
  const claim = await db.process(async (tx) => {
    const r = await tx.execute(sql`SELECT jobs.claim_area_redelivery(${access}) AS value`)
    return Recovery.nullable().parse(r.rows[0]?.value)
  })
  if (!claim) return null
  return {
    ...claim,
    allowed: (point: z.output<typeof Missing>) =>
      db.process(async (tx) => {
        const r = await tx.execute(
          sql`SELECT jobs.area_redelivery_allowed(${access},${JSON.stringify(point)}::jsonb) AS ok`,
        )
        return r.rows[0]?.ok === true
      }),
    save: (points: RecoveredPoint[]) =>
      db.process(async (tx) => {
        const r = await tx.execute(
          sql`SELECT jobs.save_area_redelivery(${access},${JSON.stringify(points)}::jsonb) AS ok`,
        )
        return r.rows[0]?.ok === true
      }),
  }
}
