import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  SearchRowPage,
  SearchRowQuery,
  SearchRowSyncResult,
  type SearchRowDimension,
  type SearchRowSpan,
  type Window,
} from '@crawlfoundry/contracts/analytics'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'
import { files } from './history.ts'

export const supported = files.includes('search_rows.sql')

export type SearchRowInput = {
  key: string
  page?: string
  clicks: number
  impressions: number
  position: number | null
}

const SyncTicket = z
  .strictObject({
    runId: z.uuid(),
    lease: z.uuid(),
    stamp: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .or(z.literal('quota'))

export async function beginSync(
  tx: Tx,
  s: Scope,
  input: { sourceId: string; span: SearchRowSpan; period: Window; previous: Window | null },
) {
  if (!supported) return null
  const result = await tx.execute(
    sql`SELECT data.begin_search_row_sync(${s.site},${input.sourceId},${input.span},${input.period.from}::date,${input.period.to}::date,${input.previous?.from ?? null}::date,${input.previous?.to ?? null}::date) AS value`,
  )
  return SyncTicket.nullable().parse(result.rows[0]?.value)
}

export async function continueSync(
  tx: Tx,
  s: Scope,
  input: { runId: string; lease: string; stamp: string },
) {
  if (!supported) return false
  const result = await tx.execute(
    sql`SELECT data.continue_search_row_sync(${s.site},${input.runId},${input.lease},${input.stamp}) AS ok`,
  )
  return result.rows[0]?.ok === true
}

export async function writeBatch(
  tx: Tx,
  s: Scope,
  input: {
    runId: string
    lease: string
    stamp: string
    dimension: SearchRowDimension
    rows: SearchRowInput[]
  },
) {
  if (!supported) return -1
  if (!input.rows.length) return 0
  const result = await tx.execute(
    sql`SELECT data.write_search_row_batch(${s.site},${input.runId},${input.lease},${input.stamp},${input.dimension},${JSON.stringify(input.rows)}::jsonb) AS added`,
  )
  return z.int().parse(result.rows[0]?.added)
}

export async function mergePrevious(
  tx: Tx,
  s: Scope,
  input: {
    runId: string
    lease: string
    stamp: string
    dimension: SearchRowDimension
    rows: SearchRowInput[]
  },
) {
  if (!supported) return -1
  if (!input.rows.length) return 0
  const result = await tx.execute(
    sql`SELECT data.merge_search_row_previous(${s.site},${input.runId},${input.lease},${input.stamp},${input.dimension},${JSON.stringify(input.rows)}::jsonb) AS updated`,
  )
  return z.int().parse(result.rows[0]?.updated)
}

export async function commitSync(
  tx: Tx,
  s: Scope,
  input: {
    runId: string
    lease: string
    stamp: string
    limited: SearchRowDimension[]
    unavailable: ('query' | 'page' | 'queryPage' | 'previous')[]
    hasPrevious: boolean
  },
) {
  if (!supported) return null
  const result = await tx.execute(
    sql`SELECT data.commit_search_row_sync(${s.site},${input.runId},${input.lease},${input.stamp},${JSON.stringify(input.limited)}::jsonb,${JSON.stringify(input.unavailable)}::jsonb,${input.hasPrevious}) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? null : SearchRowSyncResult.parse(value)
}

export async function abortSync(tx: Tx, s: Scope, input: { runId: string; lease: string }) {
  if (!supported) return false
  const result = await tx.execute(
    sql`SELECT data.abort_search_row_sync(${s.site},${input.runId},${input.lease}) AS ok`,
  )
  return result.rows[0]?.ok === true
}

export async function list(tx: Tx, s: Scope, rawQuery: SearchRowQuery) {
  if (!supported) return null
  const query = SearchRowQuery.parse(rawQuery)
  const result = await tx.execute(
    sql`SELECT data.list_search_rows(
      ${s.site},
      ${query.period?.from ?? null}::date,
      ${query.period?.to ?? null}::date,
      ${query.span ?? (query.compare === 'year' ? 30 : null)}::integer,
      ${query.dimension},
      ${query.search ?? null}::text,
      ${query.focus ?? 'all'},
      ${query.band ?? 'all'},
      ${query.pivot?.field ?? null}::text,
      ${query.pivot?.value ?? null}::text,
      ${query.sort ?? 'clicks'},
      ${query.direction ?? 'desc'},
      ${query.page ?? 1}::integer,
      ${query.pageSize ?? 50}::integer,
      ${query.compare ?? 'previous'}::text
    ) AS value`,
  )
  const value = result.rows[0]?.value
  return value == null ? null : SearchRowPage.parse(value)
}
