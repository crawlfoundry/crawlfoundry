import { sql } from 'drizzle-orm'
import { z } from 'zod'
import type { AuditId } from '@crawlfoundry/contracts/access'
import {
  AuditException,
  ExceptionId,
  type ChangeException,
  type SaveException,
} from '@crawlfoundry/contracts/audit-preferences'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { StorageError, type Tx } from './connection.ts'
import type { Scope } from './access.ts'

// Exceptions of the Site Audit (audit_exceptions.sql).
export async function list(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT data.audit_exceptions(${s.site}) AS value`)
  if (result.rows[0]?.value == null) throw new StorageError('forbidden')
  return z.array(AuditException).parse(result.rows[0].value)
}
export async function save(tx: Tx, s: Scope, input: SaveException) {
  const result = await tx.execute(
    sql`SELECT data.save_audit_exception(${s.site},${JSON.stringify(input)}::jsonb) AS id`,
  )
  return z.union([ExceptionId, z.literal('limit_reached')]).parse(result.rows[0]?.id)
}
export async function change(tx: Tx, s: Scope, id: ExceptionId, input: ChangeException) {
  const result = await tx.execute(
    sql`SELECT data.change_audit_exception(${s.site},${id},${JSON.stringify(input)}::jsonb) AS done`,
  )
  return result.rows[0]?.done === true
}
// Pages per rule whose finding an active exception covers.
export async function covered(tx: Tx, s: Scope, id: AuditId) {
  const result = await tx.execute(sql`SELECT data.excepted_findings(${s.site},${id}) AS value`)
  return z.partialRecord(Rule, z.int().positive()).parse(result.rows[0]?.value ?? {})
}
