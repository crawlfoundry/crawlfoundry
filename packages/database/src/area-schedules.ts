import { sql } from 'drizzle-orm'
import {
  AreaSchedule,
  AreaSchedulePage,
  AreaScheduleResult,
  type AreaScheduleCommand,
  type AreaScheduleId,
} from '@crawlfoundry/contracts/documents'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

export type VerifiedAreaPricing = {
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

export async function list(tx: Tx, s: Scope, page: number) {
  const result = await tx.execute(sql`SELECT jobs.area_schedules(${s.site},${page}) AS value`)
  return AreaSchedulePage.parse(result.rows[0]?.value)
}

export async function read(tx: Tx, s: Scope, id: AreaScheduleId) {
  const result = await tx.execute(sql`SELECT jobs.area_schedule_row(${s.site},${id}) AS value`)
  return AreaSchedule.nullable().parse(result.rows[0]?.value) ?? undefined
}

export async function change(
  tx: Tx,
  s: Scope,
  command: AreaScheduleCommand,
  pricing: VerifiedAreaPricing | null,
) {
  const result = await tx.execute(
    sql`SELECT jobs.change_area_schedule(${s.site},${JSON.stringify(command)}::jsonb,${pricing ? JSON.stringify(pricing) : null}::jsonb) AS value`,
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
