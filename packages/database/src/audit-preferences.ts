import { sql } from 'drizzle-orm'
import { AuditPreferences, type SaveAuditPreferences } from '@crawlfoundry/contracts/audit-preferences'
import type { Scope } from './access.ts'
import { StorageError, type Tx } from './connection.ts'

const initial: SaveAuditPreferences = {
  revision: 0,
  profiles: [],
  alerts: {
    enabled: false,
    recipients: 'managers',
    triggers: ['failed', 'cancelled', 'partial', 'schedule', 'findings'],
    severity: 'error',
    threshold: 1,
  },
}

export async function read(tx: Tx, s: Scope) {
  const result = await tx.execute(sql`SELECT * FROM app.read_audit_preferences(${s.site})`)
  const row = result.rows[0]
  if (!row) throw new StorageError('forbidden')
  return AuditPreferences.parse({
    workspaceId: s.site,
    canManage: row.manager,
    ...(row.manager === true && { settings: row.settings ?? initial }),
    notices: row.notices,
  })
}

export async function save(tx: Tx, s: Scope, input: SaveAuditPreferences) {
  const { revision, ...options } = input
  const result = await tx.execute(
    sql`SELECT app.save_audit_preferences(${s.site},${revision},${JSON.stringify(options)}::jsonb) AS ok`,
  )
  return result.rows[0]?.ok === true
}
