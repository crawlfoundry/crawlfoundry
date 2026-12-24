import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { CreateRun } from '@crawlfoundry/contracts/keyword-discovery'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import type { ProviderReceipt } from '@crawlfoundry/contracts/provider-settings'
import type { Tx } from './connection.ts'

export async function markLost(tx: Tx, id: string, lease: string, step: number) {
  const result = await tx.execute(sql`SELECT data.discovery_loss(${id},${lease},${step}) AS ok`)
  return result.rows[0]?.ok === true
}

const review = CreateRun.pick({ market: true, language: true }).extend({
  customerId: z.uuid(),
  sentAt: z.int().positive(),
  tag: z.uuid(),
  binding: z.record(z.string(), z.unknown()),
  request: z.record(z.string(), z.unknown()),
  maximumUsd: DecimalAmount,
})

type Stage = 'start' | 'read' | 'missing' | 'conflict' | { costEur: string; proof: ProviderReceipt }
export async function reviewReceipt(
  tx: Tx,
  job: KeywordDelivery,
  token: string,
  stage: 'start',
): Promise<z.infer<typeof review> | null>
export async function reviewReceipt(
  tx: Tx,
  job: KeywordDelivery,
  token: string,
  stage: Exclude<Stage, 'start'>,
): Promise<boolean>
export async function reviewReceipt(tx: Tx, job: KeywordDelivery, token: string, stage: Stage) {
  const write = typeof stage === 'object'
  const result =
    await tx.execute(sql`SELECT data.review_discovery(${job.id},${job.workspaceId},${job.organizationId},
   ${token},${write ? 'confirm' : stage},${write ? stage.costEur : null}::numeric,${write ? JSON.stringify(stage.proof) : null}::jsonb) AS value`)
  const value = result.rows[0]?.value
  return stage === 'start' ? review.nullable().parse(value) : value === true
}
