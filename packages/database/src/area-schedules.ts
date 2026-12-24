import { sql } from 'drizzle-orm'
import {
  AnyAreaSchedule,
  AreaQuote,
  AreaSchedulePage,
  AreaScheduleResult,
  type AreaConfig,
  type AreaScheduleCommand,
  type AreaScheduleId,
  type Coordinate,
} from '@crawlfoundry/contracts/documents'
import type { Scope } from './access.ts'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import type { Tx } from './connection.ts'

export type VerifiedAreaPricing = {
  offerStamp: string
  rates: RateCard
  points: (Coordinate | { place: number })[]
  // Per device, only for a Maps grid.
  zoom: Partial<Record<AreaConfig['devices'][number], number>> | null
  priceVersion: number
  maximumCents: number
  totalCents: number
  exposureCents: number
  externalUsd: string | null
  totalExternalUsd: string | null
  validUntil: number
  channel: 'cloud' | 'connect' | 'selfhost'
  simulated: boolean
}

export async function offer(tx: Tx, s: Scope, stamp: string, expiresAt: number) {
  const result = await tx.execute(
    sql`SELECT jobs.quote_area_schedule(${s.site},${stamp},${expiresAt}) AS id`,
  )
  const id = result.rows[0]?.id
  return typeof id === 'string' ? id : undefined
}

// The rule that starts a run also answers the preview.
export async function start(tx: Tx, points: number, units: number) {
  const result = await tx.execute(sql`SELECT jobs.area_start(${points},${units}) AS value`)
  return AreaQuote.shape.start.parse(result.rows[0]?.value ?? undefined)
}

// Whether an installation that buys through Crawl Foundry gets this product there.
export async function offered(tx: Tx, s: Scope, product: 'areaMaps') {
  const result = await tx.execute(sql`SELECT jobs.area_product_open(${s.site},${product}) AS ok`)
  return result.rows[0]?.ok === true
}

export async function list(tx: Tx, s: Scope, page: number) {
  const result = await tx.execute(sql`SELECT jobs.area_schedules(${s.site},${page}) AS value`)
  return AreaSchedulePage.parse(result.rows[0]?.value)
}

export async function read(tx: Tx, s: Scope, id: AreaScheduleId) {
  const result = await tx.execute(sql`SELECT jobs.area_schedule_row(${s.site},${id}) AS value`)
  return AnyAreaSchedule.nullable().parse(result.rows[0]?.value) ?? undefined
}

export async function change(
  tx: Tx,
  s: Scope,
  command: AreaScheduleCommand,
  pricing: VerifiedAreaPricing | null,
) {
  const verified = pricing
    ? sql`jsonb_set(${JSON.stringify(pricing)}::jsonb,'{rates}',jobs.area_rates(${JSON.stringify(pricing.rates)}::jsonb))`
    : null
  const result = await tx.execute(
    sql`SELECT jobs.change_area_schedule(${s.site},${JSON.stringify(command)}::jsonb,${verified}) AS value`,
  )
  const value = result.rows[0]?.value
  if (
    value === 'invalid_start' ||
    value === 'limit_reached' ||
    value === 'rates_unavailable' ||
    value === 'cap_exceeded' ||
    value === 'conflict'
  )
    return value
  return AreaScheduleResult.nullable().parse(value)
}
