import { sql } from 'drizzle-orm'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  SpendingJobs,
  SpendingReport,
  type SpendingJobsRequest,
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
