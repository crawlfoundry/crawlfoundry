import { OrganizationId, type WorkspaceId } from '@crawlfoundry/contracts/access'
import type { AgentArea } from '@crawlfoundry/contracts/agent/common'
import type { ChatId, ChatTurnId } from '@crawlfoundry/contracts/chat'
import type { Feature } from '@crawlfoundry/contracts/modules'
import { addresses, chat, modules, type Database, type Principal } from '@crawlfoundry/database'
import { z } from 'zod'
import { Fault, requireAccess, workspaceQuery } from './access.ts'
import { appPaths } from './addresses.ts'
import { executePerson } from './capabilities/execute.ts'
import { capabilities } from './capabilities/index.ts'
import type { Call } from './capabilities/registry.ts'
import { displayOf } from './chat-displays.ts'

// The module an area needs, like app.own_agent_feature. The audit has none.
export const chatFeatures: Partial<Record<AgentArea, Feature>> = {
  actions: 'agents',
  ai_visibility: 'visibility',
  domains: 'keywords',
  keywords: 'keywords',
  local: 'keywords',
  rankings: 'keywords',
  reports: 'reports',
}
const Shown = z.strictObject({ id: z.string(), input: z.record(z.string(), z.unknown()) })
const Place = z.strictObject({ organizationId: OrganizationId, domain: z.string(), path: z.string() })

// What an answer shows is stored as a query without its figures. They are read when the person
// looks, with the live rights of the session and never with those of the model.
export async function chatFigures(
  { db, knowledge, origin }: { db: Database; knowledge: Call['knowledge']; origin: string },
  actor: Principal,
  site: WorkspaceId,
  { chat: id, turn, number }: { chat: ChatId; turn: ChatTurnId; number: number },
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  requireAccess(actor)
  const part = await workspaceQuery(db, actor, site, Shown, async (tx, s) => {
    const found = await chat.display(tx, s, id, turn, number)
    if (found?.kind !== 'display') return
    const shown = Shown.safeParse(found.input).data
    if (!shown || found.display !== displayOf(shown.id) || 'site' in shown.input) return
    return shown
  })
  const entry = capabilities.capabilities.find((item) => item.id === part.id)
  if (!entry) throw new Fault('not_found')
  const feature = chatFeatures[entry.area as AgentArea]
  const admit = (after = false) =>
    workspaceQuery(db, actor, site, Place, async (tx, s) => {
      if (feature) await modules.ensure(tx, s, feature)
      const names = await addresses.slugs(tx)
      const org = names.organizations[s.org]
      const own = names.sites[s.site]
      if (!org || !own) throw new Fault('forbidden')
      if (after && !(await chat.display(tx, s, id, turn, number))) throw new Fault('not_found')
      return { organizationId: s.org, domain: s.domain, path: appPaths.workspace(org, own) }
    })
  const place = await admit()
  const { input } = part
  const answer = await executePerson(
    ...([db, knowledge, origin, actor, { id: site, ...place }, entry, input] as const),
  )
  await admit(true)
  return answer
}
