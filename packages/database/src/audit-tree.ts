import { sql } from 'drizzle-orm'
import { TreeWindow } from '@crawlfoundry/contracts/audit-insights'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Pages below one folder grouped by their next path segment, aggregated in SQL. The primary
// key (workspace, audit, ordinal) bounds the scan to one run. Only the 200 largest branches
// are returned. Status codes of a static export describe files, not HTTP responses, so errors
// stay unknown there.
export async function tree(tx: Tx, s: Scope, id: AuditId, folder: string, http: boolean) {
  const result = await tx.execute(sql`SELECT data.audit_tree(${s.site},${id},${folder}) AS value`)
  const value = result.rows[0]?.value as
    | {
        pages: number
        affected: number
        issues: number
        errors: number
        more: boolean
        rows: {
          segment: string | null
          pages: number
          affected: number
          issues: number
          errors: number
        }[]
      }
    | undefined
  if (!value) return undefined
  return TreeWindow.parse({
    folder,
    pages: value.pages,
    affected: value.affected,
    issues: value.issues,
    errors: http ? value.errors : null,
    more: value.more,
    rows: value.rows.map(({ segment, errors, ...row }) => ({
      ...row,
      folder: segment === null ? null : folder + segment,
      errors: http ? errors : null,
    })),
  })
}
