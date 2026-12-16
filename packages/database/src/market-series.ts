import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { MarketPlan } from '@crawlfoundry/contracts/market-library'
import {
  MarketSeries,
  MarketSeriesPage,
  type MarketSeriesCommand,
  type QuoteMarketSeries,
} from '@crawlfoundry/contracts/market-series'
import type { Database, Tx } from './connection.ts'
import type { Scope } from './access.ts'
import { enqueue, Message } from './market-orders.ts'

export async function list(tx: Tx, s: Scope, page: number, profile: string | null) {
  const result = await tx.execute(
    sql`SELECT jobs.market_series_page(${s.site},${page},${profile}) AS item`,
  )
  return MarketSeriesPage.parse(result.rows[0]?.item)
}

const answer = z.union([MarketSeries, z.enum(['invalid_request', 'conflict', 'limit_reached'])])

export async function preview(
  tx: Tx,
  s: Scope,
  request: QuoteMarketSeries,
  plan: MarketPlan,
  profile: string,
) {
  const result = await tx.execute(sql`SELECT jobs.quote_market_series(
    ${s.site},${JSON.stringify(request)}::jsonb,${JSON.stringify(plan)}::jsonb,${profile}) AS item`)
  return answer.parse(result.rows[0]?.item)
}

export async function change(tx: Tx, s: Scope, cmd: MarketSeriesCommand, profile: string | null) {
  const result = await tx.execute(sql`SELECT jobs.change_market_series(
    ${s.site},${JSON.stringify(cmd)}::jsonb,${profile}) AS item`)
  return answer.parse(result.rows[0]?.item)
}

// A false JSON result advanced a missed or blocked slot. SQL NULL means idle.
export function admitDue(db: Database, site: string, team: string, client: string, profile: string) {
  return db.entry(async (tx) => {
    const result = await tx.execute(
      sql`SELECT jobs.next_market_series(${site},${team},${client},${profile}) AS item`,
    )
    const value = result.rows[0]?.item
    if (value === null) return false
    if (value !== false) {
      const job = Message.parse(value)
      if (job.workspaceId !== site || job.organizationId !== team)
        throw new Error('Invalid market schedule')
      await enqueue(tx, db.queue, { site: job.workspaceId, org: job.organizationId }, job.id)
    }
    return true
  })
}
