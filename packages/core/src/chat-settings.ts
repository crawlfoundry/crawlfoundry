import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { ChatAvailability, ChatOptions, ChatSettings, chatLimits } from '@crawlfoundry/contracts/chat'
import { canAdminister } from '@crawlfoundry/contracts/organization'
import {
  chat,
  chatgpt,
  organizations,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, workspaceQuery } from './access.ts'
import { personalRoutes } from './ai-payer.ts'
import { organizationAccess } from './organizations.ts'
import { chatCatalog, chatTiers } from './providers/chat-model.ts'
import { DEFAULT_EUR_PER_USD } from './providers/visibility-models.ts'

export function chatAvailability(db: Database, actor: Principal, site: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, site, ChatAvailability, chat.availability)
}

export function chatSettings(
  db: Database,
  actor: Principal,
  team: OrganizationId,
  change?: ChatSettings,
) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  async function options(tx: Tx) {
    const org = await organizationAccess(tx, actor, team)
    if (!canAdminister(org) || org.archived) throw new Fault('forbidden')
    const { desk, settings, local, eurPerUsd, blocked, chosen, direct, remoteReady, localCurrent } =
      await organizations.chatConfig(tx, team)
    const channel = db.serviceMode === 'cloud' ? 'cloud' : 'selfhost'
    const models = direct
      ? chatCatalog(desk, channel, eurPerUsd ?? DEFAULT_EUR_PER_USD).filter(
          (name) => !blocked.includes(name) && (!chosen || chosen.includes(name)),
        )
      : []
    if (local) models.push('local')
    const plan = await chatgpt.setting(tx)
    if (plan) models.push('personal')
    const { retentionDays, conversationCents, organizationMonthlyCents } = chatLimits
    const defaults = {
      ...chatTiers,
      enabled: false,
      retentionDays,
      conversationCents,
      organizationMonthlyCents,
    }
    const selected = settings ?? defaults
    const usable = models.filter((name) =>
      name === 'personal'
        ? plan && !personalRoutes[plan.way].problem('chat', plan.reason)
        : name === 'local' || remoteReady,
    )
    const ready = (name: string) => usable.includes(name) && (name !== 'local' || localCurrent)
    return {
      org,
      view: ChatOptions.parse({
        organizationId: team,
        revision: org.revision,
        models,
        usable,
        ...selected,
        ready: { fast: ready(selected.fast), deep: ready(selected.deep) },
      }),
    }
  }
  if (!change) return db.read(actor, async (tx) => (await options(tx)).view)
  const input = ChatSettings.parse(change)
  const save = () =>
    db.write(actor, async (tx) => {
      const { org, view } = await options(tx)
      if (view.revision !== input.revision) throw new Fault('conflict')
      for (const tier of ['fast', 'deep'] as const) {
        // A withdrawn model must never prevent turning chat off.
        if ((input.enabled || input[tier] !== view[tier]) && !view.models.includes(input[tier]))
          throw new Fault('invalid_request')
      }
      if (!(await organizations.saveChat(tx, org, input))) throw new Fault('conflict')
      return (await options(tx)).view
    })
  return db.serviceMode === 'cloud' ? chat.purchase(save) : save()
}
