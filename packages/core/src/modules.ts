import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { Modules, Toggle, type Feature } from '@crawlfoundry/contracts/modules'
import { modules, type Database, type Principal, type Scope, type Tx } from '@crawlfoundry/database'
import { workspaceQuery, workspaceCommand, Fault } from './access.ts'

export function getModules(db: Database, actor: Principal, id: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, WorkspaceId.parse(id), Modules, modules.selection)
}

export function changeModule(db: Database, actor: Principal, id: WorkspaceId, input: Toggle) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s) => {
    const change = Toggle.parse(input)
    const current = await modules.selection(tx, s)
    if (!(change.level === 'installation' ? current.operator : current.owner))
      throw new Fault('forbidden')
    const result = await modules.change(tx, s, change)
    if (!result) throw new Fault('conflict')
    return result
  })
}

// The second snapshot also covers queries that waited while a feature was
// withdrawn. Interactive modules do not expand an existing reader grant.
export async function moduleQuery<S extends z.ZodType>(
  feature: Feature | readonly [Feature, ...Feature[]],
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  schema: S,
  load: (tx: Tx, s: Scope) => Promise<z.input<S> | undefined>,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const workspace = WorkspaceId.parse(id)
  if (db.prepareRead) db = { ...db, read: await db.prepareRead() }
  let stamp = ''
  let revision = -1
  const value = await workspaceQuery(db, actor, workspace, schema, async (tx, s) => {
    for (const name of typeof feature === 'string' ? [feature] : feature)
      await modules.ensure(tx, s, name)
    stamp = s.stamp
    revision = s.revision
    return load(tx, s)
  })
  await workspaceQuery(db, actor, workspace, z.literal(true), async (tx, s) => {
    if (s.stamp !== stamp) throw new Fault('forbidden')
    for (const name of typeof feature === 'string' ? [feature] : feature)
      await modules.ensure(tx, s, name)
    if (s.revision !== revision) throw new Fault('conflict')
    return true as const
  })
  return value
}
export function moduleCommand<T>(
  feature: Feature,
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  run: (tx: Tx, s: Scope, queue: Database['queue']) => Promise<T>,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s, queue) => {
    await modules.lock(tx, s, feature)
    return run(tx, s, queue)
  })
}
