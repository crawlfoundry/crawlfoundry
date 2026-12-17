import { type WorkspaceId } from '@crawlfoundry/contracts/access'
import { OrderId, RateCard } from '@crawlfoundry/contracts/keyword-orders'
import {
  RankCampaigns,
  type RankCampaign,
  CampaignMatrix,
  CampaignWindow,
  RankHistory,
  CampaignCommand,
  campaignBudget,
} from '@crawlfoundry/contracts/rank-campaigns'
import {
  type Database,
  type Principal,
  type Scope,
  type Tx,
  keywordOrders,
  rankCampaigns as campaigns,
  keywords,
  settings,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { breakdown } from './keyword-quote.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

async function previews(tx: Tx, s: Scope, items: RankCampaign[], rates?: RateCard) {
  if (!rates || !s.writable) return items
  const ids = items
    .filter(
      (c) =>
        c.canResume ||
        (c.state === 'active' &&
          c.priceVersion === rates.priceVersion &&
          c.validUntil === rates.validUntil),
    )
    .map((c) => c.id)
  if (!ids.length) return items
  const available = await keywordOrders.availability(tx, s, ids)
  return items.map((campaign) => {
    const availability = available.get(campaign.id)
    if (!availability) return campaign
    // jobs.campaign_resume requires the entire original rate card to still match.
    if (!campaign.canResume) return { ...campaign, availability }
    return {
      ...campaign,
      availability,
      breakdown: breakdown(rates, { kind: 'tracking', depth: campaign.depth }),
    }
  })
}

export function rankCampaignService(db: Database, current: (scope: Scope) => RateCard | undefined) {
  function list(actor: Principal, site: WorkspaceId, page: number) {
    if (!Number.isInteger(page) || page < 1 || page > 9999) throw new Fault('invalid_request')
    return moduleQuery('keywords', db, actor, site, RankCampaigns, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      const rates = current(s)
      const result = await campaigns.list(tx, s, page, rates)
      return { ...result, items: await previews(tx, s, result.items, rates) }
    })
  }
  function runs(actor: Principal, site: WorkspaceId, id: OrderId) {
    return moduleQuery('keywords', db, actor, site, RankHistory, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      return campaigns.history(tx, s, OrderId.parse(id))
    })
  }
  function matrix(actor: Principal, site: WorkspaceId, id: OrderId, orders: CampaignWindow) {
    return moduleQuery('keywords', db, actor, site, CampaignMatrix, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      return keywords.campaignRows(tx, s, OrderId.parse(id), CampaignWindow.parse(orders))
    })
  }
  function change(actor: Principal, site: WorkspaceId, raw: CampaignCommand) {
    const command = CampaignCommand.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      const rates = current(s)
      if (command.action === 'schedule' || command.action === 'resume' || command.action === 'edit') {
        if (!rates && command.action !== 'schedule') throw new Fault('unavailable')
        const cap = campaignBudget(command.offer, command.maximumRuns)
        if (cap.totalCents !== command.totalCents || cap.totalExternalUsd !== command.totalExternalUsd)
          throw new Fault('conflict')
      }
      // Campaigns measure nationally. Local searches are single orders for now.
      if ('targets' in command && command.targets) {
        const rows = await keywords.selected(
          tx,
          s,
          command.targets.map((target) => target.id),
        )
        if (rows.some((row) => row.location !== null)) throw new Fault('invalid_request')
      }
      const result = await campaigns.change(tx, s, command, rates)
      if (result === 'invalid_start') throw new Fault('invalid_request')
      if (!result) {
        if (!rates && command.action === 'schedule') throw new Fault('unavailable')
        throw new Fault('conflict')
      }
      if (result.workspaceId !== site) throw new Fault('forbidden')
      if (!result.canResume) return result
      const [preview] = await previews(tx, s, [result], rates)
      return preview ?? result
    })
  }
  return { list, runs, matrix, change }
}

export async function admitRankings(db: Database, policy: RateCard) {
  const rates = RateCard.parse(policy)
  if (!rates.simulated && (!rates.direct || rates.channel !== 'selfhost' || rates.connectTest))
    return false
  return campaigns.admitDue(db, rates)
}
