import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AuditExceptions,
  ChangeException,
  isActive,
  SaveException,
  SaveExceptions,
  type ExceptionId,
} from '@crawlfoundry/contracts/audit-preferences'
import type { Rule } from '@crawlfoundry/contracts/evidence'
import { auditExceptions as stored, trash, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, workspaceCommand, workspaceQuery } from './access.ts'

// Exceptions of the Site Audit. Findings and the score keep counting them.
export function auditExceptions(
  db: Database,
  actor: Principal,
  workspaceId: WorkspaceId,
  filter: { rule?: Rule | undefined; active?: boolean | undefined } = {},
) {
  return workspaceQuery(db, actor, workspaceId, AuditExceptions, async (tx, s) => {
    const now = Date.now()
    const exceptions = (await stored.list(tx, s)).filter(
      (entry) =>
        (!filter.rule || entry.rule === filter.rule) &&
        (filter.active === undefined || isActive(entry, now) === filter.active),
    )
    return { workspaceId, exceptions }
  })
}
const future = ({ expiresAt }: { expiresAt?: number | null | undefined }) => {
  if (expiresAt && expiresAt <= Date.now()) throw new Fault('invalid_request')
}
// One exception per rule and place. Saving the same place again updates it.
export function saveAuditExceptions(
  db: Database,
  actor: Principal,
  workspaceId: WorkspaceId,
  input: SaveExceptions,
) {
  const { exceptions } = SaveExceptions.parse(input)
  exceptions.forEach(future)
  return workspaceCommand(db, actor, workspaceId, async (tx, s) => {
    const ids: ExceptionId[] = []
    for (const entry of exceptions) {
      const saved = await stored.save(tx, s, SaveException.parse(entry))
      if (saved === 'limit_reached') throw new Fault('limit_reached')
      ids.push(saved)
    }
    return { ids }
  })
}
export function changeAuditException(
  db: Database,
  actor: Principal,
  workspaceId: WorkspaceId,
  exceptionId: ExceptionId,
  input: ChangeException,
) {
  const change = ChangeException.parse(input)
  future(change)
  return workspaceCommand(db, actor, workspaceId, async (tx, s) => {
    if (!(await stored.change(tx, s, exceptionId, change))) throw new Fault('not_found')
    return { ids: [exceptionId] }
  })
}
// Goes to the trash like everything that is deleted.
export function removeAuditException(
  db: Database,
  actor: Principal,
  workspaceId: WorkspaceId,
  exceptionId: ExceptionId,
) {
  return workspaceCommand(db, actor, workspaceId, async (tx, s) => {
    const entry = await trash.put(tx, s, 'audit.exception', exceptionId)
    if ('error' in entry) throw new Fault(entry.error)
    return { ids: [exceptionId] }
  })
}
