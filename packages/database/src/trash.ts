import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { TrashCounts, TrashEntry, TrashRow, TrashStep } from '@crawlfoundry/contracts/trash'
import type { Database, Tx } from './connection.ts'
import { ownerArguments, type Owner } from './owner.ts'

const Changed = z.union([
  z.strictObject({ error: z.enum(['not_found', 'conflict', 'duplicate', 'limit_reached']) }),
  TrashEntry,
])
async function value(tx: Tx, statement: SQL): Promise<unknown> {
  return (await tx.execute(statement)).rows[0]?.value
}
export const put = async (tx: Tx, o: Owner, kind: string, item: string) =>
  Changed.parse(
    await value(tx, sql`SELECT app.trash_put(${ownerArguments(o)},${kind},${item}) AS value`),
  )
export const restore = async (tx: Tx, o: Owner, id: string) =>
  Changed.parse(
    await value(tx, sql`SELECT app.trash_restore(${ownerArguments(o)},${id}::uuid) AS value`),
  )

// Whether this person may bring something back here. The page and its counts are only for them.
export const opens = async (tx: Tx, o: Owner) =>
  z.boolean().parse(await value(tx, sql`SELECT app.trash_opens(${ownerArguments(o)}) AS value`))

type Before = { at: number; id: string } | null
const place = (before: Before) => sql`${before?.at ?? null}::bigint,${before?.id ?? null}::uuid`
type Filter = { kinds: string[] | null; who: string | null; step?: string | null }
const entries = (tx: Tx, o: Owner, filter: Filter, checked: boolean, before: Before, size: number) =>
  value(
    tx,
    sql`SELECT app.trash_list(${ownerArguments(o)},${sql.param(filter.kinds)}::text[],${filter.who}::text,
      ${filter.step ?? null}::uuid,${checked},${place(before)},${size}::integer) AS value`,
  )
export const list = async (tx: Tx, o: Owner, filter: Filter, before: Before, size: number) =>
  z.array(TrashEntry).parse(await entries(tx, o, filter, false, before, size))
// The same with the state of each entry, for people who may bring something back.
export const rows = async (tx: Tx, o: Owner, filter: Filter, before: Before, size: number) =>
  z.array(TrashRow).parse(await entries(tx, o, filter, true, before, size))
export const steps = async (
  tx: Tx,
  o: Owner,
  { kinds, who }: Filter,
  before: Before,
  size: number,
  shown: number,
) =>
  z
    .array(TrashStep)
    .parse(
      await value(
        tx,
        sql`SELECT app.trash_steps(${ownerArguments(o)},${sql.param(kinds)}::text[],${who}::text,${place(before)},${size}::integer,${shown}::integer) AS value`,
      ),
    )
export const counts = async (tx: Tx, o: Owner) =>
  TrashCounts.parse(await value(tx, sql`SELECT app.trash_counts(${ownerArguments(o)}) AS value`))
// Entries by the names of the things themselves. A thing that is not in the trash is missing.
export const named = async (tx: Tx, o: Owner, kind: string, items: string[]) =>
  z
    .array(TrashEntry)
    .parse(
      await value(
        tx,
        sql`SELECT app.trash_named(${ownerArguments(o)},${kind},${sql.param(items)}::text[]) AS value`,
      ),
    )
// The entry that has to come back before this one, if there is one.
export const needs = async (tx: Tx, site: string, id: string) =>
  TrashEntry.nullable().parse(
    (await value(tx, sql`SELECT app.trash_needs(${site}::uuid,${id}::uuid) AS value`)) ?? null,
  )

const Emptied = z.strictObject({
  erased: z.int().nonnegative(),
  failed: z.array(z.strictObject({ kind: z.string(), code: z.string() })),
})
// The worker. One batch per call, the rest waits for the next one.
export const empty = (db: Database, size = 200) =>
  db.process(async (tx) => Emptied.parse(await value(tx, sql`SELECT app.empty_trash(${size}) AS value`)))
