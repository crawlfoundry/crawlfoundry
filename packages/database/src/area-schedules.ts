import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  type AreaGridConfig,
  AnyAreaSchedule,
  AreaQuote,
  AreaRunPage,
  AreaSchedulePage,
  AreaScheduleResult,
  AreaSchedule,
  type AreaConfig,
  type AreaScheduleCommand,
  type AreaScheduleId,
  type MeasureGrid,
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
export async function offered(tx: Tx, s: Scope, product: 'area' | 'areaMaps') {
  const result = await tx.execute(sql`SELECT jobs.area_product_open(${s.site},${product}) AS ok`)
  return result.rows[0]?.ok === true
}

// Whether the own account of the installation has room for this amount today.
export async function fits(tx: Tx, s: Scope, dailyCents: number, cents: number) {
  const { rows } = await tx.execute(
    sql`SELECT jobs.area_room(${s.site},${dailyCents}::bigint)>=${cents} AS ok`,
  )
  return rows[0]?.ok === true
}

// Runs that measure this grid or the same place right now. waiting: one is bought and starts soon.
export async function busy(
  tx: Tx,
  s: Scope,
  id: AreaScheduleId | null,
  place: AreaGridConfig | null = null,
) {
  const { rows } = await tx.execute(
    sql`SELECT jobs.area_busy(${s.site},${id}::uuid,${place && JSON.stringify(place)}::jsonb) AS value`,
  )
  return z.strictObject({ runs: z.array(z.uuid()), waiting: z.boolean() }).parse(rows[0]?.value)
}

// A person who manages the website, or a connection whose right was checked for this area.
export async function manages(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT data.measure_manager(${s.site}) AS manages`)
  return rows[0]?.manages === true
}
// Who may confirm a price here: a person who manages the website, or a connection of one.
export async function buys(tx: Tx, s: Scope) {
  const { rows } = await tx.execute(sql`SELECT jobs.area_buyer(${s.site}) AS buys`)
  return rows[0]?.buys === true
}
export async function list(tx: Tx, s: Scope, page: number) {
  const result = await tx.execute(sql`SELECT jobs.area_schedules(${s.site},${page}) AS value`)
  return AreaSchedulePage.parse(result.rows[0]?.value)
}

export async function read(tx: Tx, s: Scope, id: AreaScheduleId) {
  const result = await tx.execute(sql`SELECT jobs.area_schedule_row(${s.site},${id}) AS value`)
  return AnyAreaSchedule.nullable().parse(result.rows[0]?.value) ?? undefined
}

// Use the original monthly anchor even when the draft shows a later start.
const Window = z.strictObject({
  item: AreaSchedule,
  firstAt: z.int().nullable(),
  endsAt: z.int(),
  perPeriod: z.int().positive(),
})
export async function series(tx: Tx, s: Scope, id: AreaScheduleId) {
  const { rows } = await tx.execute(sql`SELECT jobs.area_program_window(${s.site},${id}) AS value`)
  return Window.nullable().parse(rows[0]?.value)
}

export async function runs(tx: Tx, s: Scope, id: AreaScheduleId, page: number) {
  const result = await tx.execute(sql`SELECT jobs.area_runs(${s.site},${id},${page}) AS value`)
  return AreaRunPage.optional().parse(result.rows[0]?.value ?? undefined)
}

// A copy of a stored grid with a single run. The schedule itself stays as it is.
export async function copy(tx: Tx, s: Scope, { id, version, keywords, devices }: MeasureGrid) {
  const words = keywords ? JSON.stringify(keywords) : null
  const gadgets = devices ? JSON.stringify(devices) : null
  const result = await tx.execute(
    sql`SELECT jobs.copy_area_grid(${s.site},${id},${version},${words}::jsonb,${gadgets}::jsonb) AS value`,
  )
  return z
    .union([z.enum(['not_found', 'conflict', 'invalid_request']), AreaSchedule])
    .parse(result.rows[0]?.value)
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
