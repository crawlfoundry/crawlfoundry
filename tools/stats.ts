import type { Client } from 'pg'
import { z } from 'zod'
export const round = (value: number) => Math.round(value * 100) / 100
export function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (p: number) => round(z.number().parse(sorted[Math.ceil(sorted.length * p) - 1]))
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }
}
export type DashboardRead = { ms: number; held: number }
export function queueDashboard(reads: DashboardRead[]) {
  const pending = reads.filter((read) => read.held > 0)
  return {
    dashboardMs: distribution(reads.map((read) => read.ms)),
    dashboardPendingMs: pending.length ? distribution(pending.map((read) => read.ms)) : null,
  }
}
export async function counters(db: Client) {
  const result = await db.query(`SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(),'0/0') AS wal,
  pg_database_size(current_database()) AS database,temp_bytes AS temp,temp_files AS spills,deadlocks
  FROM pg_stat_database WHERE datname=current_database()`)
  return z
    .object({
      wal: z.coerce.number(),
      database: z.coerce.number(),
      temp: z.coerce.number(),
      spills: z.coerce.number(),
      deadlocks: z.coerce.number(),
    })
    .parse(result.rows[0])
}
