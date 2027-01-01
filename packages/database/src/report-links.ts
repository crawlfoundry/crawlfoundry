import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { PublicLinkInfo, PublicLinks, ReportPreview } from '@crawlfoundry/contracts/shared-reports'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Public report links (public_report_links.sql). Managers act on a bound workspace.
export async function list(tx: Tx, s: Scope, id: DocumentId) {
  const result = await tx.execute(sql`SELECT app.report_links(${s.site},${id}) AS value`)
  return PublicLinks.nullable().parse(result.rows[0]?.value ?? null)
}
const Created = z.union([
  PublicLinkInfo,
  z.strictObject({ error: z.enum(['not_found', 'invalid_request', 'limit_reached', 'not_shared']) }),
])
export async function create(
  tx: Tx,
  s: Scope,
  id: DocumentId,
  link: { id: string; digest: string; password: string | null; expiresAt: number | null },
) {
  const result = await tx.execute(
    sql`SELECT app.create_report_link(${s.site},${id},${link.id},${link.digest},${link.password},${link.expiresAt}::bigint) AS value`,
  )
  return Created.parse(result.rows[0]?.value)
}
export async function revoke(tx: Tx, s: Scope, link: string) {
  const result = await tx.execute(sql`SELECT app.revoke_report_link(${s.site},${link}) AS value`)
  return PublicLinkInfo.nullable().parse(result.rows[0]?.value ?? null)
}
// Anonymous: called inside an entry transaction without a principal.
const Stored = z.strictObject({
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  password: z.string().nullable(),
  content: ReportPreview,
})
export async function lookup(tx: Tx, link: string, candidate?: string) {
  const result = await tx.execute(
    candidate
      ? sql`SELECT app.report_mail_lookup(${link},${candidate}) AS value`
      : sql`SELECT app.public_report_lookup(${link}) AS value`,
  )
  return Stored.nullable().parse(result.rows[0]?.value ?? null)
}
export async function viewed(tx: Tx, link: string) {
  await tx.execute(sql`SELECT app.public_report_viewed(${link})`)
}
