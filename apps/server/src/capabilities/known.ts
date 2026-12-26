import { z } from 'zod'
import { agentContext, Fault, organizationForPrograms, schedulesOf } from '@crawlfoundry/core'
import { agentTeam } from '@crawlfoundry/core/agents'
import { ScheduleId } from '@crawlfoundry/contracts/automation'
import { issueOf } from '../field-issues.ts'
import type { Call, Reach } from './registry.ts'

// An ID that narrows an answer and matches nothing: either there is nothing, or it names nothing
// here. A program that cannot tell the two apart takes a typing error for a result.
type Finder = (call: Call<Reach>, ids: string[]) => Promise<boolean>
const missing = (error: unknown) => {
  if (error instanceof Fault && error.code === 'not_found') return false
  throw error
}
const onSite =
  (kind: Parameters<typeof agentContext.names>[3]): Finder =>
  async ({ db, reader, site }, ids) =>
    !site || agentContext.names(db, reader, site.id, kind, ids)
const finders: Record<string, Finder> = {
  listId: onSite('list'),
  keywordIds: onSite('keyword'),
  order: onSite('purchase'),
  lookupId: onSite('lookup'),
  promptId: onSite('question'),
  promptIds: onSite('question'),
  rivalId: onSite('competitor'),
  businessId: onSite('business'),
  measurementId: onSite('measurement'),
  scheduleId: async ({ db, reader, site }, [id]) =>
    !site ||
    schedulesOf(db)
      .get(reader, site.id, ScheduleId.parse(id))
      .then(() => true, missing),
  async agent({ db, reader, site, connection }, ids) {
    const { agents } = await agentTeam(db, reader, connection.organizationId)
    const here = (home: string | null) => !site || !home || home === site.id
    return agents.some(({ agentId, workspaceId }) => ids.includes(agentId) && here(workspaceId))
  },
  // Only a connection that reads the team knows the people behind these IDs.
  async assignee({ db, as, connection }, ids) {
    const reader = as('team', 'read')
    if (!reader) return true
    const people = await organizationForPrograms(db, reader, connection.organizationId).people()
    return people.some(({ id }) => ids.includes(id))
  },
}
const Ids = z.union([z.uuid().transform((id) => [id]), z.array(z.uuid())])
const fieldsOf = (query: object, before = '') =>
  Object.entries(query).flatMap(([name, value]) => {
    const find = Object.hasOwn(finders, name) ? finders[name] : undefined
    const ids = Ids.safeParse(value).data
    return find && ids ? [{ path: before + name, find, ids }] : []
  })
export async function requireKnown(call: Call<Reach>, query: Record<string, unknown>) {
  const { filter } = query
  const inside = typeof filter === 'object' && filter ? fieldsOf(filter, 'filter.') : []
  for (const { path, find, ids } of [...fieldsOf(query), ...inside])
    if (!(await find(call, ids))) throw new Fault('not_found', { fields: [issueOf(path, 'unknown')] })
}
