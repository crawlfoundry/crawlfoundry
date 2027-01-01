import { OperationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { CancelAudit, Operation } from '@crawlfoundry/contracts/audit'
import { auditQueries, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, workspaceCommand } from './access.ts'
import { personOrGrant } from './person-or-grant.ts'

export function cancelAudit(
  db: Database,
  actor: Principal,
  workspaceId: WorkspaceId,
  operationId: OperationId,
  input: CancelAudit,
) {
  personOrGrant(actor)
  CancelAudit.parse(input)
  const id = OperationId.parse(operationId)
  return workspaceCommand(db, actor, WorkspaceId.parse(workspaceId), async (tx, scope) => {
    if (!(await auditQueries.recent(tx, scope, id)).length) throw new Fault('not_found')
    if (!(await auditQueries.cancelAudit(tx, scope, id))) throw new Fault('conflict')
    const [job] = await auditQueries.recent(tx, scope, id)
    if (!job) throw new Fault('not_found')
    return Operation.parse(job)
  })
}
