import { digest } from './digest.ts'
import type { z } from 'zod'
import { Fault } from './fault.ts'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  bind,
  listScopes,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'

export { policy } from './policy.ts'
export { digest, Fault }

export async function resolveScope(tx: Tx, id: WorkspaceId, action: 'read' | 'start') {
  const [scope] = await listScopes(tx, id)
  if (!scope) throw new Fault('not_found')
  await bind(tx, scope, action)
  return scope
}
export function workspaceQuery<S extends z.ZodType>(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  schema: S,
  load: (tx: Tx, s: Scope) => Promise<z.input<S> | undefined>,
) {
  return db.read(actor, async (tx) => {
    const scope = await resolveScope(tx, id, 'read')
    checkAccess(actor, scope)
    const result = await load(tx, scope)
    if (result === undefined) throw new Fault('not_found')
    return schema.parse(result)
  })
}
// For services that need the state of access their page was loaded with. Only the
// register declares an area, and SQL checks its right with every statement, so a
// connection passes here. A key of one website never does.
export function requireAccess(actor: Principal) {
  if (actor.kind === 'own_agent' || actor.kind === 'chat') throw new Fault('forbidden')
  if (actor.kind === 'session' ? !actor.expectedAccess : !actor.area) throw new Fault('forbidden')
}
// Who starts a purchase: a person, or a program whose call buys. SQL takes an order of
// a program only within a confirmed preview (jobs.note_agent_order).
export function requireBuyer(actor: Principal) {
  if (
    actor.kind === 'own_agent' ||
    actor.kind === 'chat' ||
    (actor.kind !== 'session' && actor.right !== 'buy')
  )
    throw new Fault('forbidden')
}
// Preconditions from an already authorized view can only narrow current access.
function checkAccess(actor: Principal, scope: Scope) {
  if (
    actor.kind === 'session' &&
    actor.expectedAccess !== undefined &&
    actor.expectedAccess !== scope.stamp
  )
    throw new Fault('forbidden')
}
type Queue = Database['queue']
export function workspaceCommand<T>(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  execute: (tx: Tx, s: Scope, queue: Queue) => Promise<T>,
) {
  return db.write(actor, async (tx, queue) => {
    const scope = await resolveScope(tx, id, 'start')
    checkAccess(actor, scope)
    return execute(tx, scope, queue)
  })
}
