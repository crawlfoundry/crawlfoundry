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
