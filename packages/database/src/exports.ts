import { sql, type SQL } from 'drizzle-orm'
import { fromDrizzle } from 'pg-boss'
import { z } from 'zod'
import { ExportFile } from '@crawlfoundry/contracts/exports'
import type { Database, Tx } from './connection.ts'
import { ownerArguments, type Owner } from './owner.ts'
import { printQueue } from './queue.ts'

async function value(tx: Tx, statement: SQL): Promise<unknown> {
  return (await tx.execute(statement)).rows[0]?.value
}
export const open = async (
  tx: Tx,
  o: Owner,
  file: { kind: string; format: string; name: string; supplierList?: string | undefined },
) =>
  z
    .uuid()
    .parse(
      await value(
        tx,
        file.supplierList && 'site' in o
          ? sql`SELECT app.supplier_link_file(${o.site},${file.format},${file.name},${file.supplierList}) AS value`
          : sql`SELECT app.export_open(${ownerArguments(o)},${file.kind},${file.format},${file.name}) AS value`,
      ),
    )
export const add = (tx: Tx, id: string, part: number, content: Buffer) =>
  tx.execute(sql`SELECT app.export_add(${id}::uuid,${part}::integer,${content}::bytea)`)
export const close = async (tx: Tx, id: string, rows: number) =>
  ExportFile.parse(await value(tx, sql`SELECT app.export_close(${id}::uuid,${rows}::integer) AS value`))
export const find = async (tx: Tx, o: Owner, id: string) =>
  ExportFile.nullable().parse(
    await value(tx, sql`SELECT app.export_find(${ownerArguments(o)},${id}::uuid) AS value`),
  )
export const content = async (tx: Tx, o: Owner, id: string, part: number) =>
  z
    .instanceof(Buffer)
    .nullable()
    .parse(
      await value(
        tx,
        sql`SELECT app.export_content(${ownerArguments(o)},${id}::uuid,${part}::integer) AS value`,
      ),
    )
// Hands a page over to be printed as the content of this file.
export async function print(tx: Tx, queue: Database['queue'], id: string, page: Buffer) {
  await tx.execute(sql`SELECT app.export_print(${id}::uuid,${page}::bytea)`)
  const job = await queue.send(printQueue, { v: 1, id }, { id, db: fromDrizzle(tx, sql) })
  if (job !== id) throw new Error('The print job was not recorded')
}
export const waits = async (tx: Tx, id: string) =>
  z.boolean().parse(await value(tx, sql`SELECT app.export_waits(${id}::uuid) AS value`))
export const claimPrint = (db: Database, id: string) =>
  db.process(async (tx) =>
    z
      .instanceof(Buffer)
      .nullable()
      .parse(await value(tx, sql`SELECT app.claim_export_print(${id}::uuid) AS value`)),
  )
// Null: the page could not be printed.
export const finishPrint = (db: Database, id: string, pdf: Uint8Array | null) =>
  db.process((tx) => tx.execute(sql`SELECT app.finish_export_print(${id}::uuid,${pdf}::bytea)`))
export const expire = (db: Database) => db.process((tx) => tx.execute(sql`SELECT app.expire_exports()`))
