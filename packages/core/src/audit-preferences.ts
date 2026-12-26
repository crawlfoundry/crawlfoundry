import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AuditPreferences, SaveAuditPreferences } from '@crawlfoundry/contracts/audit-preferences'
import { auditPreferences, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, workspaceCommand, workspaceQuery } from './access.ts'
import { personOrGrant } from './person-or-grant.ts'

export function getAuditPreferences(db: Database, actor: Principal, id: WorkspaceId) {
  personOrGrant(actor)
  return workspaceQuery(db, actor, WorkspaceId.parse(id), AuditPreferences, auditPreferences.read)
}

export function saveAuditPreferences(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  input: SaveAuditPreferences,
) {
  personOrGrant(actor)
  const parsed = SaveAuditPreferences.parse(input)
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, scope) => {
    if (!(await auditPreferences.save(tx, scope, parsed))) throw new Fault('conflict')
    return auditPreferences.read(tx, scope)
  })
}
