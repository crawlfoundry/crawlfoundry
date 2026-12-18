import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  BrandState,
  RecipientSuggestions,
  ReportActivity,
  ReportPlan,
  type SaveBrand,
  type SaveReportPlan,
} from '@crawlfoundry/contracts/shared-reports'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Report branding and delivery (report_delivery.sql). Every function checks the
// bound workspace, its organization and the reports module again in SQL.
export async function brand(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT app.report_brand_view(${s.site}) AS value`)
  return BrandState.parse(result.rows[0]?.value)
}
export async function saveBrand(tx: Tx, s: Scope, input: SaveBrand) {
  const result = await tx.execute(
    sql`SELECT app.save_report_brand(${s.site},${input.scope},${input.version},${
      input.brand === null ? null : JSON.stringify(input.brand)
    }::jsonb,${input.senderName},${input.replyTo}) AS value`,
  )
  return z.enum(['ok', 'conflict', 'invalid_request']).parse(result.rows[0]?.value)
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
  return z.enum(['ok', 'not_found', 'invalid_request']).parse(result.rows[0]?.value)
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
    )}::jsonb,${input.note},${origin}) AS value`,
  )
  return z.enum(['ok', 'conflict', 'not_found', 'invalid_request']).parse(result.rows[0]?.value)
}

// Worker side: recipients and branding of a finished edition, then its link and record.
export const EditionPlan = z.strictObject({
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
  return EditionPlan.nullable().parse(result.rows[0]?.value ?? null)
}
export async function deliverEdition(
  tx: Tx,
  delivery: string,
  link: { id: string; digest: string; expiresAt: number | null },
  mails: { address: string; mail: string | null }[],
) {
  const result = await tx.execute(
    sql`SELECT app.deliver_report_edition(${delivery},${link.id},${link.digest},${
      link.expiresAt
    },${JSON.stringify(mails)}::jsonb) AS value`,
  )
  return z.enum(['ok', 'same', 'invalid_request']).parse(result.rows[0]?.value)
}
