import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { ChangedPage, ChangeReports } from '@crawlfoundry/contracts/change-reports'
import { IndexStatus } from '@crawlfoundry/contracts/index-monitor'
import { IndexPing, PingAddresses, type PingIssue } from '@crawlfoundry/contracts/index-ping'
import type { Scope } from './access.ts'
import { StorageError, type Tx } from './connection.ts'

// Reports to search engines (index_ping.sql). SQL decides who may report and how often.
const State = IndexPing.omit({ workspaceId: true })
export async function state(tx: Tx, s: Scope) {
  const found = await tx.execute(sql`SELECT data.index_ping_state(${s.site}) AS value`)
  const value = State.nullable().parse(found.rows[0]?.value ?? null)
  if (!value) throw new StorageError('forbidden')
  return value
}
// The key of the website, made on the first call.
export async function key(tx: Tx, s: Scope) {
  const found = await tx.execute(sql`SELECT data.index_ping_key(${s.site}) AS value`)
  return z.string().parse(found.rows[0]?.value)
}
export async function checked(
  tx: Tx,
  s: Scope,
  { key, host, reason }: { key: string; host: string | null; reason: PingIssue | null },
) {
  await tx.execute(sql`SELECT data.check_index_ping(${s.site},${key},${host},${reason})`)
}
const Opened = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('unproven') }),
  z.strictObject({ status: z.literal('wait'), seconds: z.int().positive() }),
  z.strictObject({ status: z.literal('known'), skipped: z.int() }),
  z.strictObject({ status: z.literal('limit_reached'), left: z.int() }),
  z.strictObject({
    status: z.literal('open'),
    id: z.uuid(),
    key: z.string(),
    host: z.string(),
    paths: z.array(z.string()).min(1),
    skipped: z.int(),
  }),
])
export async function open(tx: Tx, s: Scope, paths: string[]) {
  const found = await tx.execute(
    sql`SELECT data.open_index_ping(${s.site},${sql.param(paths)}::text[]) AS value`,
  )
  return Opened.parse(found.rows[0]?.value)
}
export async function close(tx: Tx, s: Scope, id: string, reason: PingIssue | null) {
  await tx.execute(sql`SELECT data.close_index_ping(${s.site},${id},${reason})`)
}
// Of these live changes the ones with pages nobody reported since. Empty for whoever may not report.
export async function unreported(
  tx: Tx,
  s: Scope,
  changes: { id: string; at: number; paths: string[] }[],
) {
  const found = await tx.execute(
    sql`SELECT data.unreported_changes(${s.site},${JSON.stringify(changes)}::jsonb) AS value`,
  )
  const open = Unreported.parse(found.rows[0]?.value ?? null)
  return open?.changes.map((change) => ({ ...change, proven: open.proven })) ?? []
}
const Unreported = z
  .strictObject({
    proven: z.boolean(),
    changes: z.array(z.strictObject({ id: z.uuid(), paths: z.array(z.string()).min(1) })),
  })
  .nullable()
const ReportedPages = z.strictObject({
  mayReport: z.boolean(),
  proven: z.boolean(),
  google: ChangeReports.shape.google,
  pages: z.array(
    z.strictObject({
      path: z.string(),
      report: ChangedPage.shape.report,
      google: z
        .strictObject({
          state: z.int().min(1).max(IndexStatus.options.length),
          checkedAt: z.int().positive(),
          crawledAt: z.int().positive().nullable(),
        })
        .nullable(),
      checkable: z.boolean(),
    }),
  ),
})
// The latest report of these paths and the latest answer of Google about them (change_reports.sql).
export async function reportedPages(tx: Tx, s: Scope, paths: string[]) {
  const found = await tx.execute(
    sql`SELECT data.reported_pages(${s.site},${JSON.stringify(paths)}::jsonb) AS value`,
  )
  const value = ReportedPages.nullable().parse(found.rows[0]?.value ?? null)
  if (!value) throw new StorageError('forbidden')
  return value
}
export type PingPosition = { at: number; path: string }
export async function addresses(
  tx: Tx,
  s: Scope,
  search: string | undefined,
  after: PingPosition | null,
  size: number,
) {
  const found = await tx.execute(
    sql`SELECT data.index_ping_addresses(${s.site},${search ?? null},${after?.at ?? null},${after?.path ?? null},${size}) AS value`,
  )
  const value = PingAddresses.nullable().parse(found.rows[0]?.value ?? null)
  if (!value) throw new StorageError('forbidden')
  return value
}
