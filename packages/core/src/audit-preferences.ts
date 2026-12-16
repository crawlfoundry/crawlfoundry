import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AuditPreferences, SaveAuditPreferences } from '@crawlfoundry/contracts/audit-preferences'
import { auditPreferences, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, workspaceCommand, workspaceQuery } from './access.ts'

export function getAuditPreferences(db: Database, actor: Principal, id: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, WorkspaceId.parse(id), AuditPreferences, auditPreferences.read)
}

export function saveAuditPreferences(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  input: SaveAuditPreferences,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const parsed = SaveAuditPreferences.parse(input)
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, scope) => {
    if (!(await auditPreferences.save(tx, scope, parsed))) throw new Fault('conflict')
    return auditPreferences.read(tx, scope)
  })
}
