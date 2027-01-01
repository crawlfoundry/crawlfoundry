import { sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  ReportDirectory,
  ReportEntry,
  ReportPreview,
  ReportTemplates,
  ReportView,
  type ReportDirectoryQuery,
  type SaveTemplate,
} from '@crawlfoundry/contracts/shared-reports'
import type { Scope } from './access.ts'
import type { Tx } from './connection.ts'

// Templates and the list of all reports of an organization (report_library.sql).
async function value(tx: Tx, statement: SQL): Promise<unknown> {
  return (await tx.execute(statement)).rows[0]?.value ?? null
}
export const templates = async (tx: Tx, org: OrganizationId) =>
  ReportTemplates.parse(await value(tx, sql`SELECT app.report_templates(${org}) AS value`))

export async function saveTemplate(
  tx: Tx,
  org: OrganizationId,
  { id, version, name, ...content }: SaveTemplate,
) {
  return z
    .enum(['ok', 'conflict', 'not_found', 'duplicate', 'limit_reached', 'forbidden'])
    .parse(
      await value(
        tx,
        sql`SELECT app.save_report_template(${org},${id},${version},${name},${JSON.stringify(content)}::jsonb) AS value`,
      ),
    )
}

// A finished report as clients get it, or why it is no file yet (report_files.sql).
export const ReportFile = z.strictObject({
  draft: z.boolean(),
  allowed: z.boolean(),
  report: ReportPreview.nullable(),
})
export async function file(tx: Tx, s: Scope, id: DocumentId) {
  const found = await value(tx, sql`SELECT app.report_file(${s.site},${id}) AS value`)
  return found === null ? undefined : ReportFile.parse(found)
}

// A report as whoever asks may see it. Withheld sections keep only their heading.
export async function view(tx: Tx, s: Scope, id: DocumentId) {
  const found = await value(tx, sql`SELECT app.report_view(${s.site},${id}) AS value`)
  return found === null ? undefined : ReportView.parse(found)
}
// Whether whoever asks may hold the address of the whole report. Null if they see no such report.
export const shareable = async (tx: Tx, s: Scope, id: DocumentId) =>
  z
    .boolean()
    .nullable()
    .parse(await value(tx, sql`SELECT app.report_shareable(${s.site},${id}) AS value`))
export const siteLanguage = async (tx: Tx, s: Scope) =>
  z
    .enum(['de', 'en'])
    .parse(await value(tx, sql`SELECT language AS value FROM app.workspace WHERE id=${s.site}`))

const totals = z.strictObject({
  reports: z.int().nonnegative(),
  drafts: z.int().nonnegative(),
  scheduled: z.int().nonnegative(),
  value: z.int().nonnegative(),
  asOf: z.int().nullable(),
})

export async function reportCounts(tx: Tx, org: OrganizationId, site: WorkspaceId) {
  return totals.parse(await value(tx, sql`SELECT app.dashboard_reports(${org},${site}) AS value`))
}

export async function directory(
  tx: Tx,
  org: OrganizationId,
  { site, limit, cursor, ...wanted }: z.output<typeof ReportDirectoryQuery>,
  answers = false,
) {
  const [at, id] = cursor?.split('.') ?? []
  const rows = z
    .array(ReportEntry)
    .parse(
      await value(
        tx,
        sql`SELECT app.report_directory(${org},${site ?? null}::uuid,${JSON.stringify({ ...wanted, answers })}::jsonb,${at ?? null}::bigint,${id ?? null}::uuid,${limit + 1}::integer) AS value`,
      ),
    )
  const items = rows.slice(0, limit)
  const last = items.at(-1)
  return ReportDirectory.parse({
    organizationId: org,
    items,
    nextCursor: rows.length > limit && last ? `${last.updatedAt}.${last.id}` : null,
  })
}
