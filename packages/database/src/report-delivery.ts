import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  BrandState,
  OrganizationBrand,
  RecipientSuggestions,
  PublicLinkExpiry,
  type ReportPdfFailure,
  type ReportSendFailure,
  ReportActivity,
  ReportDeliveries,
  ReportPlan,
  ReportMailWay,
  ReportRecipients,
  type DecideRecipient,
  type SaveBrand,
  type SaveOrganizationBrand,
  type SaveReportPlan,
} from '@crawlfoundry/contracts/shared-reports'
import type { ReportConsent } from '@crawlfoundry/contracts/mail'
import { Approval } from '@crawlfoundry/contracts/updates'
import { fromDrizzle } from 'pg-boss'
import { printQueue } from './queue.ts'
import { schedule } from './mail.ts'
import type { Database, Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Report branding and delivery (report_delivery.sql). Every function checks the
// bound workspace, its organization and the reports module again in SQL.
export async function brand(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.report_brand_view(${s.site}) AS value`)
  return BrandState.parse(result.rows[0]?.value)
}
export async function organizationBrand(tx: Tx, org: OrganizationId) {
  const result = await tx.execute(sql`SELECT app.organization_brand(${org}) AS value`)
  return OrganizationBrand.parse(result.rows[0]?.value)
}
export async function saveOrganizationBrand(
  tx: Tx,
  org: OrganizationId,
  { version, brand, senderName, replyTo }: SaveOrganizationBrand,
) {
  const result = await tx.execute(
    sql`SELECT app.save_organization_brand(${org},${version},${JSON.stringify(brand)}::jsonb,
      ${senderName},${replyTo}) AS value`,
  )
  return z.enum(['ok', 'conflict', 'invalid_request']).parse(result.rows[0]?.value)
}
export async function saveBrand(tx: Tx, s: Scope, input: SaveBrand) {
  const result = await tx.execute(
    sql`SELECT app.save_report_brand(${s.site},${input.scope},${input.version},${
      input.brand === null ? null : JSON.stringify(input.brand)
    }::jsonb,${input.senderName},${input.replyTo}) AS value`,
  )
  return z.enum(['ok', 'conflict', 'invalid_request', 'unknown_reply']).parse(result.rows[0]?.value)
}
export async function record(
  tx: Tx,
  s: Scope,
  input: {
    document: DocumentId
    delivery: string
    link: string
    note: string | null
    recipients: { address: string; mail: string | null }[]
  },
) {
  const result = await tx.execute(
    sql`SELECT app.record_report_delivery(${s.site},${input.document},${input.delivery},${input.link},${
      input.note
    },${JSON.stringify(input.recipients)}::jsonb) AS value`,
  )
  return z
    .enum(['ok', 'not_found', 'invalid_request', 'conflict', 'not_shared'])
    .parse(result.rows[0]?.value)
}
export async function activity(tx: Tx, s: Scope, ids: DocumentId[]) {
  const result = await tx.execute(
    sql`SELECT app.report_activity(${s.site},${`{${ids.join(',')}}`}::uuid[]) AS value`,
  )
  return ReportActivity.parse(result.rows[0]?.value)
}
export async function suggestions(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.report_recipient_suggestions(${s.site}) AS value`)
  return RecipientSuggestions.parse(result.rows[0]?.value)
}

// Known recipients (report_recipients.sql). Returns the addresses that still wait for a person,
// undefined when too many of them wait. `known` were in the plan before this change.
export async function takeRecipients(tx: Tx, s: Scope, list: string[], known: string[] = []) {
  const result = await tx.execute(
    sql`SELECT app.take_report_recipients(${s.site},${JSON.stringify(list)}::jsonb,${JSON.stringify(known)}::jsonb) AS value`,
  )
  return (
    z
      .array(z.string())
      .nullable()
      .parse(result.rows[0]?.value ?? null) ?? undefined
  )
}
export async function recipients(tx: Tx, s: Scope) {
  const result = await tx.execute(
    sql`SELECT app.report_recipient_list(${s.site}) ||
        jsonb_build_object('way',app.report_route(${s.site})) AS value`,
  )
  return ReportRecipients.parse(result.rows[0]?.value)
}
// The waiting ones for the shared list of open approvals (core/updates.ts).
export async function approvals(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.report_recipient_approvals(${s.site}) AS value`)
  return z.array(Approval).parse(result.rows[0]?.value)
}
export async function decide(tx: Tx, s: Scope, { address, decision }: DecideRecipient) {
  const result = await tx.execute(
    sql`SELECT app.decide_report_recipient(${s.site},${address},${decision}) AS value`,
  )
  return z.enum(['ok', 'not_found', 'invalid_request']).parse(result.rows[0]?.value)
}

// Mails for later and everything that went out for one report.
export async function planSend(
  tx: Tx,
  s: Scope,
  document: DocumentId,
  input: {
    id: string
    recipients: string[]
    note: string | null
    pdf: boolean
    expiry: PublicLinkExpiry
    origin: string
    at: number | null
  },
) {
  const result = await tx.execute(
    sql`SELECT app.plan_report_send(${s.site},${document},${input.id},${JSON.stringify(
      input.recipients,
    )}::jsonb,${input.note},${input.expiry},${input.origin},${input.at},${input.pdf}) AS value`,
  )
  return z
    .enum(['ok', 'not_found', 'invalid_request', 'limit_reached', 'conflict', 'not_shared'])
    .parse(result.rows[0]?.value)
}
export async function cancelSend(tx: Tx, s: Scope, id: string) {
  const result = await tx.execute(sql`SELECT app.cancel_report_send(${s.site},${id}) AS value`)
  return z.enum(['ok', 'not_found', 'conflict']).parse(result.rows[0]?.value)
}
export async function deliveries(tx: Tx, s: Scope, document: DocumentId) {
  const result = await tx.execute(
    sql`SELECT app.report_deliveries(${s.site},${document}) ||
        jsonb_build_object('way',app.report_route(${s.site})) AS value`,
  )
  return ReportDeliveries.nullable().parse(result.rows[0]?.value ?? null)
}

export async function plan(tx: Tx, s: Scope, document: DocumentId) {
  const result = await tx.execute(sql`SELECT app.report_plan_view(${s.site},${document}) AS value`)
  return ReportPlan.nullable().parse(result.rows[0]?.value ?? null)
}
export async function savePlan(
  tx: Tx,
  s: Scope,
  document: DocumentId,
  input: SaveReportPlan,
  origin: string,
) {
  const result = await tx.execute(
    sql`SELECT app.save_report_plan(${s.site},${document},${input.version},${JSON.stringify(
      input.recipients,
    )}::jsonb,${input.note},${origin},${input.pdf ?? null}::boolean) AS value`,
  )
  return z.enum(['ok', 'conflict', 'not_found', 'invalid_request']).parse(result.rows[0]?.value)
}

// Worker side: recipients and branding of a finished edition, then its link and record.
export const EditionPlan = z.strictObject({
  pdf: z.boolean(),
  workspaceId: z.uuid(),
  documentId: z.uuid(),
  recipients: z.array(z.string()).min(1).max(5),
  note: z.string().nullable(),
  origin: z.string(),
  title: z.string(),
  language: z.enum(['de', 'en']),
  agency: z.string().nullable(),
  senderName: z.string().nullable(),
  replyTo: z.string().nullable(),
})
export type EditionPlan = z.infer<typeof EditionPlan>
export async function editionPlan(tx: Tx, delivery: string) {
  const result = await tx.execute(sql`SELECT app.report_edition_plan(${delivery}) AS value`)
  return DueSend.nullable().parse(result.rows[0]?.value ?? null)
}
type Link = { id: string; digest: string; expiresAt: number | null }
type Mails = { address: string; mail: string | null }[]
export async function failSend(
  tx: Tx,
  id: string,
  reason: 'not_shared' | 'limit_reached' | 'report' | 'recipients',
) {
  await tx.execute(sql`SELECT app.fail_report_send(${id},${reason})`)
}
const DueSend = z.strictObject({ id: z.uuid(), expiry: PublicLinkExpiry, plan: EditionPlan })
export async function claimSend(tx: Tx) {
  const result = await tx.execute(sql`SELECT app.claim_report_send() AS value`)
  return DueSend.nullable().parse(result.rows[0]?.value ?? null)
}
export async function finishSend(tx: Tx, id: string, link: Link, mails: Mails) {
  const result = await tx.execute(
    sql`SELECT app.finish_report_send(${id},${link.id},${link.digest},${link.expiresAt},${JSON.stringify(mails)}::jsonb) AS value`,
  )
  return z
    .enum(['ok', 'same', 'invalid_request', 'not_shared', 'report', 'recipients'])
    .parse(result.rows[0]?.value)
}

export async function route(tx: Tx, site: string) {
  const { rows } = await tx.execute(sql`SELECT app.report_route(${site}) AS way`)
  return ReportMailWay.parse(rows[0]?.way)
}

export async function queueConnect(tx: Tx, site: string, delivery: string, hash: string) {
  const { rows } = await tx.execute(
    sql`SELECT app.queue_report_mail(${site},${delivery},${hash}) AS value`,
  )
  return rows[0]?.value
}

const MailTask = z.strictObject({
  event: z.uuid(),
  question: z.uuid(),
  attempt: z.uuid(),
  relay: z.uuid(),
  organization: z.uuid(),
  domain: z.string(),
  originHash: z.string(),
  to: z.string(),
  language: z.enum(['de', 'en']),
  linkId: z.string(),
  unclear: z.boolean(),
  asking: z.boolean(),
  sending: z.boolean(),
})
export type MailTask = z.infer<typeof MailTask>
export const nextReport = (db: Database) =>
  db.process(async (tx) => {
    const { rows } = await tx.execute(sql`SELECT app.next_report_mail() AS value`)
    return MailTask.nullable().parse(rows[0]?.value)
  })
export const admitReport = (db: Database, { event, attempt }: MailTask, hash: string | null) =>
  db.process(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT app.admit_report_mail(${event},${attempt},${hash}) AS ok`,
    )
    return rows[0]?.ok === true
  })
export const finishReport = (
  db: Database,
  { event, attempt }: MailTask,
  decision: z.infer<typeof ReportConsent> | null,
  outcome: 'asked' | 'wait' | 'stop' | 'sent' | 'retry' | 'tomorrow' | 'unclear' | 'rejected' | 'check',
  failure: ReportSendFailure | null = null,
) =>
  db.process(async (tx) => {
    await tx.execute(
      sql`SELECT app.finish_report_connect(${event},${attempt},${decision},${outcome},${failure})`,
    )
  })

export async function queuePrint(tx: Tx, queue: Database['queue'], site: string, delivery: string) {
  const { rows } = await tx.execute(sql`SELECT app.queue_report_print(${site},${delivery}) AS id`)
  const id = z.uuid().parse(rows[0]?.id)
  const job = await queue.send(printQueue, { v: 1, id, report: true }, { id, db: fromDrizzle(tx, sql) })
  if (job !== id) throw new Error('The report print job was not recorded')
}
export const printSource = (db: Database, id: string) =>
  db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT app.report_print_source(${id}) AS value`)
    return result.rows[0]?.value
  })
export const storePage = (db: Database, id: string, page: Buffer) =>
  db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT app.report_print_page(${id},${page}::bytea) AS ok`)
    return result.rows[0]?.ok === true
  })
export async function finishPrint(
  tx: Tx,
  queue: Database['queue'],
  task: string,
  pdf: Uint8Array | null,
  reason: z.infer<typeof ReportPdfFailure> | null,
) {
  const result = await tx.execute(
    sql`SELECT app.finish_report_print(${task},${pdf && Buffer.from(pdf)}::bytea,${reason}) AS id`,
  )
  for (const { id } of result.rows) await schedule(tx, queue, { id, created: true })
}
export async function recoverPrint(db: Database) {
  await db.process(async (tx) => {
    const result = await tx.execute(sql`SELECT app.stale_report_print() AS id`)
    const id = z.uuid().nullable().parse(result.rows[0]?.id)
    if (id) await finishPrint(tx, db.queue, id, null, 'print_failed')
  })
}
