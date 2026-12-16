import { sql } from 'drizzle-orm'
import { KeywordDelivery, type OrderId, type RateCard } from '@crawlfoundry/contracts/keyword-orders'
import {
  RankCampaigns,
  RankCampaign,
  RankHistory,
  type CampaignCommand,
} from '@crawlfoundry/contracts/rank-campaigns'
import type { Scope } from './access.ts'
import type { Database, Tx } from './connection.ts'
import { enqueue } from './keyword-orders.ts'

export async function list(tx: Tx, s: Scope, page: number, rates?: RateCard) {
  const result = await tx.execute(
    sql`SELECT jobs.rank_campaigns(${s.site},${page},${JSON.stringify(rates) ?? null}::jsonb) AS value`,
  )
  return RankCampaigns.parse(result.rows[0]?.value)
}

export async function history(tx: Tx, s: Scope, id: OrderId) {
  const result = await tx.execute(sql`SELECT jobs.rank_history(${s.site},${id}) AS value`)
  return RankHistory.nullable().parse(result.rows[0]?.value) ?? undefined
}

export async function change(tx: Tx, s: Scope, command: CampaignCommand, rates?: RateCard) {
  const result = await tx.execute(
    sql`SELECT jobs.change_campaign(${s.site},${JSON.stringify(command)}::jsonb,${JSON.stringify(rates) ?? null}::jsonb) AS value`,
  )
  const value = result.rows[0]?.value
  if (value === 'invalid_start') return 'invalid_start' as const
  return RankCampaign.nullable().parse(value)
}

// Claiming the UTC slot, reserving funds, recording the order and enqueueing
// are one transaction. A lost response cannot spend the same slot again.
export async function admitDue(db: Database, rates: RateCard) {
  return db.entry(async (tx) => {
    const result = await tx.execute(
      sql`SELECT jobs.next_campaign(${JSON.stringify(rates)}::jsonb) AS value`,
    )
    const value = result.rows[0]?.value
    if (value === null) return false
    if (value !== false) await enqueue(tx, db.queue, KeywordDelivery.parse(value))
    return true
  })
}
