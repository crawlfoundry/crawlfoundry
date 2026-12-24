import { sql } from 'drizzle-orm'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  ActivityDays,
  ActivityOverview,
  type ActivityDaysRequest,
  type ActivityOverviewRequest,
} from '@crawlfoundry/contracts/activity'
import { StorageError, type Tx } from './connection.ts'

export async function readActivityOverview(
  tx: Tx,
  id: OrganizationId,
  request: ActivityOverviewRequest,
) {
  const result = await tx.execute(
    sql`SELECT app.activity_overview(${id},${JSON.stringify(request)}::jsonb) AS value`,
  )
  const value = result.rows[0]?.value
  if (value == null) throw new StorageError('forbidden')
  const overview = ActivityOverview.parse(value)
  if (overview.organizationId !== id) throw new StorageError('forbidden')
  return overview
}

export async function readActivityDays(tx: Tx, id: OrganizationId, request: ActivityDaysRequest) {
  const result = await tx.execute(
    sql`SELECT app.activity_days(${id},${JSON.stringify(request)}::jsonb) AS value`,
  )
  const value = result.rows[0]?.value
  if (value == null) throw new StorageError('forbidden')
  const days = ActivityDays.parse(value)
  if (days.organizationId !== id) throw new StorageError('forbidden')
  return days
}
