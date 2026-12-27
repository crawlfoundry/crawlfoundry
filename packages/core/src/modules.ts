import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  ArrangedOverview,
  ArrangeOverview,
  Modules,
  type ModuleEffects,
  Toggle,
  type Feature,
} from '@crawlfoundry/contracts/modules'
import {
  modules,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { requireBuyer, workspaceQuery, workspaceCommand, Fault } from './access.ts'

// New work only. Watch schedules still run, skipping disabled inputs (jobs.watch_facts).
// Already pending notifications are independent of admission (jobs.pending_automation_alerts).
export const effects: ModuleEffects = {
  keywords: { schedules: 'paused', fetches: 'paused', notifications: 'partial', agents: 'continues' },
  monitoring: { schedules: 'partial', fetches: 'paused', notifications: 'partial', agents: 'continues' },
  googleSearch: {
    schedules: 'partial',
    fetches: 'paused',
    notifications: 'partial',
    agents: 'continues',
  },
  competition: { schedules: 'none', fetches: 'paused', notifications: 'partial', agents: 'continues' },
  backlinks: { schedules: 'paused', fetches: 'paused', notifications: 'partial', agents: 'continues' },
  visibility: { schedules: 'paused', fetches: 'paused', notifications: 'partial', agents: 'continues' },
  knowledge: { schedules: 'none', fetches: 'paused', notifications: 'none', agents: 'continues' },
  // Mails already written still leave, a planned single dispatch does not (app.claim_report_send).
  reports: { schedules: 'paused', fetches: 'none', notifications: 'partial', agents: 'continues' },
  content: { schedules: 'none', fetches: 'none', notifications: 'none', agents: 'continues' },
  agents: { schedules: 'paused', fetches: 'paused', notifications: 'partial', agents: 'paused' },
}

export function getModules(db: Database, actor: Principal, id: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, WorkspaceId.parse(id), Modules, async (tx, s) => ({
    ...(await modules.selection(tx, s)),
    effects,
  }))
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
    return Modules.parse({ ...result, effects })
  })
}

export function arrangeOverview(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  input: ArrangeOverview,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const change = ArrangeOverview.parse(input)
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s) => {
    if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
    return ArrangedOverview.parse({ workspaceId: s.site, hidden: await modules.arrange(tx, s, change) })
  })
}

// Keys of one website never reach a module. A connection does with the area and
// right of its call, and app.module_site decides which pairs are open.
function admits(actor: Principal) {
  if (actor.kind !== 'session' && !(actor.area && actor.right)) throw new Fault('forbidden')
}

// The second snapshot also covers queries that waited while a feature was
// withdrawn.
export async function moduleQuery<S extends z.ZodType>(
  feature: Feature | readonly [Feature, ...Feature[]],
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  schema: S,
  load: (tx: Tx, s: Scope) => Promise<z.input<S> | undefined>,
) {
  admits(actor)
  const workspace = WorkspaceId.parse(id)
  if (db.prepareRead) db = { ...db, read: await db.prepareRead() }
  // Another change to the same website, such as a finished order, only repeats the
  // read. A withdrawn access or feature still ends it at once. Several orders that arrive
  // together change it many times within a second, so the later reads wait a moment.
  for (let attempt = 1; ; attempt++) {
    let stamp = ''
    let revision = -1
    const value = await workspaceQuery(db, actor, workspace, schema, async (tx, s) => {
      for (const name of typeof feature === 'string' ? [feature] : feature)
        await modules.ensure(tx, s, name)
      stamp = s.stamp
      revision = s.revision
      return load(tx, s)
    })
    const settled = await workspaceQuery(db, actor, workspace, z.boolean(), async (tx, s) => {
      if (s.stamp !== stamp) throw new Fault('forbidden')
      for (const name of typeof feature === 'string' ? [feature] : feature)
        await modules.ensure(tx, s, name)
      return s.revision === revision
    })
    if (settled) return value
    if (attempt === 6) throw new Fault('conflict')
    if (attempt > 1) await delay(25 * 2 ** attempt)
  }
}
export function moduleCommand<T>(
  feature: Feature,
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  run: (tx: Tx, s: Scope, queue: Database['queue']) => Promise<T>,
) {
  admits(actor)
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s, queue) => {
    await modules.lock(tx, s, feature)
    return run(tx, s, queue)
  })
}
// Like moduleCommand, for a command that reserves or settles money. Every purchase
// locks its payer before the website, otherwise two of them wait for each other.
export function purchaseCommand<T>(
  feature: Feature,
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  run: (tx: Tx, s: Scope, queue: Database['queue']) => Promise<T>,
) {
  requireBuyer(actor)
  return workspaceCommand(db, actor, WorkspaceId.parse(id), async (tx, s, queue) => {
    await modules.lockBuyer(tx, s)
    await modules.lock(tx, s, feature)
    return run(tx, s, queue)
  })
}
