import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { intervalStart, intervals } from '@crawlfoundry/contracts/periods'
import {
  SpendDay,
  SpendingJobs,
  SpendingOverview,
  SpendingReport,
  type SpendingJobsRequest,
  type SpendingQuery,
  type SpendingRequest,
} from '@crawlfoundry/contracts/spending-report'
import { StorageError, type Tx } from './connection.ts'

export async function readSpending(tx: Tx, id: OrganizationId, { zone }: SpendingRequest) {
  const result = await tx.execute(sql`SELECT billing.spending_report(${id},${zone}) AS value`)
  const value = result.rows[0]?.value
  if (value == null) throw new StorageError('forbidden')
  const report = SpendingReport.parse(value)
  if (report.organizationId !== id) throw new StorageError('forbidden')
  return report
}

export async function spendingClients(tx: Tx, id: OrganizationId) {
  const result = await tx.execute(sql`SELECT billing.spending_clients(${id}) AS value`)
  return z.record(z.uuid(), z.uuid()).parse(result.rows[0]?.value)
}

// Only parts with jobs are stored. The others count nothing.
const Overview = SpendingOverview.extend({ course: z.array(SpendDay) })
export async function readSpendingOverview(
  tx: Tx,
  id: OrganizationId,
  query: z.output<typeof SpendingQuery>,
): Promise<SpendingOverview> {
  const result = await tx.execute(
    sql`SELECT billing.spending_overview(${id},${JSON.stringify(query)}::jsonb) AS value`,
  )
  const value = result.rows[0]?.value
  if (value == null) throw new StorageError('forbidden')
  const { course, ...overview } = Overview.parse(value)
  if (overview.organizationId !== id) throw new StorageError('forbidden')
  const { period, interval } = query
  if (!interval) return { ...overview, course: null }
  const known = new Map(course.map(({ date, ...sum }) => [date, sum]))
  const none = SpendDay.omit({ date: true }).parse({ jobs: 0, cents: 0, usd: '0' })
  return {
    ...overview,
    course: intervals(period, interval).map((part) => ({
      ...part,
      ...(known.get(intervalStart(part.from, interval)) ?? none),
    })),
  }
}

export async function readSpendingJobs(tx: Tx, id: OrganizationId, request: SpendingJobsRequest) {
  const result = await tx.execute(
    sql`SELECT billing.spending_jobs(${id},${JSON.stringify(request)}::jsonb) AS value`,
  )
  const value = result.rows[0]?.value
  if (value == null) throw new StorageError('forbidden')
  const jobs = SpendingJobs.parse(value)
  if (jobs.organizationId !== id) throw new StorageError('forbidden')
  return jobs
}
