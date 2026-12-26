import { sql } from 'drizzle-orm'
import { z } from 'zod'
import {
  BingConnection,
  BingDay,
  BingLinks,
  BingRows,
  BingWeek,
  type BingLinkedPage,
  type BingRow,
  type BingRowKind,
} from '@crawlfoundry/contracts/bing'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { SourceFailure } from '@crawlfoundry/contracts/sources'
import type { Scope } from './access.ts'
import { StorageError, type Database, type Tx } from './connection.ts'

// Figures of the own website at Bing (bing_webmaster.sql). SQL decides who may read,
// fetch and disconnect.
async function value(tx: Tx, call: ReturnType<typeof sql>) {
  const found = await tx.execute(sql`SELECT ${call} AS value`)
  return found.rows[0]?.value ?? null
}
function visible<T>(found: T | null) {
  if (found === null) throw new StorageError('forbidden')
  return found
}
export async function state(tx: Tx, s: Scope) {
  const State = BingConnection.pick({ connection: true })
  return visible(State.nullable().parse(await value(tx, sql`data.bing_state(${s.site})`)))
}
const Login = z.strictObject({
  id: z.uuid(),
  sealed: z.string(),
  own: z.boolean(),
  // This website reads with it.
  current: z.boolean(),
})
export const usable = async (tx: Tx, s: Scope) =>
  z.array(Login).parse(await value(tx, sql`data.usable_bing(${s.site})`))
export async function link(tx: Tx, s: Scope, account: string, address: string) {
  await tx.execute(sql`SELECT data.link_bing(${s.site},${account},${address})`)
}
const Opened = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('not_connected') }),
  z.strictObject({ status: z.literal('no_login') }),
  z.strictObject({ status: z.literal('wait'), seconds: z.int().positive() }),
  z.strictObject({
    status: z.literal('open'),
    lease: z.uuid(),
    account: z.uuid(),
    sealed: z.string(),
    address: z.string(),
  }),
])
export const open = async (tx: Tx, s: Scope) =>
  Opened.parse(await value(tx, sql`data.open_bing(${s.site})`))
export const held = async (tx: Tx, s: Scope, lease: string) =>
  (await value(tx, sql`data.bing_held(${s.site},${lease})`)) === true
export type BingReport = {
  days: BingDay[]
  rows: BingRow[]
  // Null: Bing did not deliver the links this time.
  links: BingLinkedPage[] | null
}
function answer(result: BingReport | SourceFailure) {
  const found = typeof result === 'string' ? null : result
  const json = (content: unknown) => (content ? JSON.stringify(content) : null)
  return sql`${json(found?.days)}::jsonb,${json(found?.rows)}::jsonb,${json(found?.links)}::jsonb,${typeof result === 'string' ? result : null}`
}
export async function close(tx: Tx, s: Scope, lease: string, result: BingReport | SourceFailure) {
  await tx.execute(sql`SELECT data.close_bing(${s.site},${lease},${answer(result)})`)
}
// The daily fetch of the server, without a session (webmaster_timers.sql): take the next website,
// continue before each request, finish. False: access ended meanwhile and nothing was stored.
const Turn = z.strictObject({
  ...{ site: WorkspaceId, org: z.uuid(), domain: z.string() },
  ...{ account: z.uuid(), sealed: z.string(), address: z.string(), lease: z.uuid() },
})
export type Turn = z.infer<typeof Turn>
export const take = (db: Database) =>
  db.entry(async (tx) => Turn.nullable().parse(await value(tx, sql`data.take_bing()`)))
export const active = (db: Database, { site, lease }: Turn) =>
  db.entry(async (tx) => (await value(tx, sql`data.continue_bing(${site},${lease})`)) === true)
export const finish = (db: Database, { site, lease }: Turn, result: BingReport | SourceFailure) =>
  db.entry(
    async (tx) => (await value(tx, sql`data.finish_bing(${site},${lease},${answer(result)})`)) === true,
  )
// Leaving twice changes nothing.
export async function leave(tx: Tx, s: Scope) {
  await tx.execute(sql`SELECT data.leave_bing(${s.site})`)
}
export const days = async (tx: Tx, s: Scope, from: string, to: string) =>
  visible(
    z
      .array(BingDay)
      .nullable()
      .parse(await value(tx, sql`data.bing_days(${s.site},${from},${to})`)),
  )
type Part = { search?: string | undefined; skip: number; size: number }
export const rows = async (
  tx: Tx,
  s: Scope,
  kind: BingRowKind,
  weeks: number,
  { search, skip, size }: Part,
) =>
  visible(
    BingRows.nullable().parse(
      await value(tx, sql`data.bing_rows(${s.site},${kind},${weeks},${search ?? null},${skip},${size})`),
    ),
  )
// Everything of a period for the table next to Google.
export const beside = async (tx: Tx, s: Scope, kind: BingRowKind, weeks: number) =>
  visible(BingRows.nullable().parse(await value(tx, sql`data.bing_beside(${s.site},${kind},${weeks})`)))
// Week by week, one row by its name or the whole website.
export const course = async (tx: Tx, s: Scope, kind: BingRowKind, name: string | null, weeks: number) =>
  visible(
    z
      .array(BingWeek)
      .nullable()
      .parse(await value(tx, sql`data.bing_course(${s.site},${kind},${name},${weeks})`)),
  )
export const links = async (tx: Tx, s: Scope, { search, skip, size }: Part) =>
  visible(
    BingLinks.nullable().parse(
      await value(tx, sql`data.bing_links(${s.site},${search ?? null},${skip},${size})`),
    ),
  )
