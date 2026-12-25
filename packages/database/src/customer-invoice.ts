import { sql, type SQL } from 'drizzle-orm'
import type { PgBoss } from 'pg-boss'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { Tx } from './connection.ts'
import { schedule } from './mail.ts'
import {
  Invoice,
  InvoicePage,
  InvoiceQuote,
  type InvoiceDetails,
  type InvoiceId,
  type SellerDetails,
} from '@crawlfoundry/contracts/customer-invoice'

const one = async (tx: Tx, query: SQL) => (await tx.execute(query)).rows[0]?.value
const saved = z.enum(['ok', 'conflict'])
const answer = z.enum(['ok', 'not_found', 'unavailable'])
const text = (value: object) => sql`${JSON.stringify(value)}::jsonb`

export const page = async (tx: Tx, team: OrganizationId, number: number) =>
  InvoicePage.parse(await one(tx, sql`SELECT billing.invoice_page(${team},${number}) AS value`))
export const quote = async (tx: Tx, team: OrganizationId, netCents: number) =>
  InvoiceQuote.parse(await one(tx, sql`SELECT billing.invoice_quote(${team},${netCents}) AS value`))
export const save = async (tx: Tx, team: OrganizationId, version: number, details: InvoiceDetails) =>
  saved.parse(
    await one(
      tx,
      sql`SELECT billing.save_invoice_profile(${team},${version},${text(details)}) AS value`,
    ),
  )
export const checked = async (
  tx: Tx,
  team: OrganizationId,
  version: number,
  vatId: string,
  valid: boolean,
  proof: object,
) =>
  saved.parse(
    await one(
      tx,
      sql`SELECT billing.record_vat_check(${team},${version},${vatId},${valid},${text(proof)}) AS value`,
    ),
  )
export const amend = async (tx: Tx, team: OrganizationId, id: InvoiceId, requestId: string) =>
  answer.parse(await one(tx, sql`SELECT billing.amend_invoice(${team},${id},${requestId}) AS value`))
export const resend = async (tx: Tx, team: OrganizationId, id: InvoiceId) =>
  answer.parse(await one(tx, sql`SELECT billing.resend_invoice(${team},${id}) AS value`))
export const year = async (tx: Tx, team: OrganizationId, value: number | null) =>
  z
    .array(Invoice)
    .parse(await one(tx, sql`SELECT billing.invoice_year(${team},${value}::integer) AS value`))
export async function file(tx: Tx, team: OrganizationId, id: InvoiceId) {
  const { rows } = await tx.execute(sql`SELECT number,content FROM billing.read_invoice(${team},${id})`)
  return rows[0] ? z.object({ number: z.string(), content: z.instanceof(Buffer) }).parse(rows[0]) : null
}

export const saveSeller = async (tx: Tx, version: number, details: SellerDetails) =>
  saved.parse(await one(tx, sql`SELECT billing.save_seller(${version},${text(details)}) AS value`))
export const pauseRetention = async (tx: Tx, paused: boolean) =>
  void (await tx.execute(sql`SELECT billing.pause_invoice_retention(${paused})`))

// Worker. The renderer checks the job itself, so this only passes it on.
export const claim = (tx: Tx) => one(tx, sql`SELECT billing.claim_invoice() AS value`)
export const store = async (tx: Tx, id: string, content: Buffer) =>
  z.boolean().parse(await one(tx, sql`SELECT billing.store_invoice_file(${id},${content}) AS value`))
export const deliver = (tx: Tx, queue: PgBoss, id: string, subject: string, body: string) =>
  one(tx, sql`SELECT billing.mail_invoice(${id},${subject},${body}) AS value`).then((queued) =>
    schedule(tx, queue, queued),
  )
export const finish = async (tx: Tx, id: string) =>
  void (await tx.execute(sql`SELECT billing.finish_invoice(${id})`))
export const purge = async (tx: Tx, size: number) =>
  z.int().parse(await one(tx, sql`SELECT billing.purge_invoices(${size}) AS value`))
