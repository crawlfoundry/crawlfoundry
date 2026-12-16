import { type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AreaQuote,
  AreaQuoteRequest,
  AreaScheduleCommand,
  AreaSchedulePage,
  AreaScheduleResult,
  areaCheckUnits,
  areaScheduleBudget,
  gridPointCount,
} from '@crawlfoundry/contracts/documents'
import { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import {
  areaSchedules,
  readBalance,
  settings,
  type Database,
  type Principal,
  type Scope,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { basis, breakdown } from './keyword-quote.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { ceilingCents } from './pricing.ts'

function validRate(policy: RateCard | undefined, scope: Scope, now: number) {
  if (!policy) return undefined
  const rates = RateCard.parse(policy)
  if (rates.validUntil <= now) return undefined
  const enabled = rates.simulated
    ? !rates.direct
    : Boolean(rates.direct && rates.channel === 'selfhost' && !rates.connectTest)
  if (!enabled) return undefined
  if (
    rates.direct &&
    (rates.direct.workspaceId !== scope.site ||
      rates.direct.organizationId !== scope.org ||
      rates.direct.customerId !== scope.customer)
  )
    return undefined
  return rates
}

function priceFor(card: RateCard, request: Pick<AreaQuoteRequest, 'config' | 'maximumRuns'>) {
  const unitCount = areaCheckUnits(request.config)
  const quote = basis(card, 'tracking', request.config.depth, unitCount)
  const exposureCents = ceilingCents(quote.purchase.totalEur)
  const externalUsd = card.channel === 'selfhost' ? quote.purchase.total : null
  const budget = areaScheduleBudget(
    { maximumCents: quote.maximumCents, externalUsd },
    request.maximumRuns,
  )
  if (budget.totalCents > 2147483647 || exposureCents * request.maximumRuns > 2147483647)
    throw new Fault('limit_reached')
  const effectivePerRunCents = card.channel === 'selfhost' ? exposureCents : quote.maximumCents
  const effectiveTotalCents = effectivePerRunCents * request.maximumRuns
  return {
    unitCount,
    quote,
    breakdown: breakdown(card, { kind: 'tracking', depth: request.config.depth }),
    exposureCents,
    externalUsd,
    effectivePerRunCents,
    effectiveTotalCents,
    ...budget,
  }
}

export function areaScheduleService(db: Database, current: (scope: Scope) => RateCard | undefined) {
  function list(actor: Principal, site: WorkspaceId, page: number) {
    if (!Number.isInteger(page) || page < 1 || page > 9999) throw new Fault('invalid_request')
    return moduleQuery('keywords', db, actor, site, AreaSchedulePage, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      return areaSchedules.list(tx, s, page)
    })
  }

  function preview(actor: Principal, site: WorkspaceId, raw: AreaQuoteRequest) {
    const request = AreaQuoteRequest.parse(raw)
    return moduleQuery('keywords', db, actor, site, AreaQuote, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      const now = Date.now()
      const pointsCount = gridPointCount(request.config.grid)
      const unitCount = areaCheckUnits(request.config)
      const balance = await readBalance(tx, s.org)
      const card = validRate(current(s), s, now)
      if (!card) {
        return {
          workspaceId: s.site,
          pointsCount,
          unitCount,
          cadence: request.cadence,
          maximumRuns: request.maximumRuns,
          priced: false,
          reason: 'rates' as const,
          priceVersion: null,
          maximumCents: null,
          totalCents: null,
          externalUsd: null,
          totalExternalUsd: null,
          channel: null,
          simulated: null,
          validUntil: null,
          breakdown: null,
          availability: {
            checkedAt: now,
            availableCents: balance.availableCents,
            giftCents: null,
            reason: null,
          },
        }
      }
      const computed = priceFor(card, request)
      const overCap =
        (request.capPerRunCents != null && computed.effectivePerRunCents > request.capPerRunCents) ||
        (request.capTotalCents != null && computed.effectiveTotalCents > request.capTotalCents)
      const shortFunds =
        card.channel !== 'selfhost' &&
        (balance.availableCents === null || balance.availableCents < computed.quote.maximumCents)
      const reason = overCap ? ('budget' as const) : shortFunds ? ('balance' as const) : null
      return {
        workspaceId: s.site,
        pointsCount,
        unitCount,
        cadence: request.cadence,
        maximumRuns: request.maximumRuns,
        priced: true,
        reason,
        priceVersion: card.priceVersion,
        maximumCents: computed.quote.maximumCents,
        totalCents: computed.totalCents,
        externalUsd: computed.externalUsd,
        totalExternalUsd: computed.totalExternalUsd,
        channel: card.channel,
        simulated: card.simulated,
        validUntil: card.validUntil,
        breakdown: computed.breakdown,
        availability: {
          checkedAt: now,
          availableCents: balance.availableCents,
          giftCents: null,
          reason: shortFunds ? ('balance' as const) : null,
        },
      }
    })
  }

  function change(actor: Principal, site: WorkspaceId, raw: AreaScheduleCommand) {
    const command = AreaScheduleCommand.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      let verifiedPricing: areaSchedules.VerifiedAreaPricing | null = null
      if (command.action === 'activate' || command.action === 'resume') {
        const now = Date.now()
        const card = validRate(current(s), s, now)
        if (!card) throw new Fault('unavailable')
        const existing = await areaSchedules.read(tx, s, command.id)
        if (!existing) throw new Fault('not_found')
        if (existing.version !== command.version) throw new Fault('conflict')
        const computed = priceFor(card, {
          config: existing.config,
          maximumRuns: existing.maximumRuns,
        })
        if (
          card.priceVersion !== command.priceVersion ||
          computed.quote.maximumCents !== command.maximumCents ||
          computed.totalCents !== command.totalCents ||
          computed.externalUsd !== command.externalUsd ||
          computed.totalExternalUsd !== command.totalExternalUsd ||
          existing.maximumRuns !== command.maximumRuns
        )
          throw new Fault('conflict')
        const balance = await readBalance(tx, s.org)
        if (
          card.channel !== 'selfhost' &&
          (balance.availableCents === null || balance.availableCents < computed.quote.maximumCents)
        )
          throw new Fault('limit_reached')
        verifiedPricing = {
          priceVersion: card.priceVersion,
          maximumCents: computed.quote.maximumCents,
          totalCents: computed.totalCents,
          exposureCents: computed.exposureCents,
          externalUsd: computed.externalUsd,
          totalExternalUsd: computed.totalExternalUsd,
          validUntil: card.validUntil,
          channel: card.channel,
          simulated: card.simulated,
        }
      }
      const outcome = await areaSchedules.change(tx, s, command, verifiedPricing)
      if (!outcome || outcome === 'conflict') throw new Fault('conflict')
      if (outcome === 'invalid_start') throw new Fault('invalid_request')
      if (outcome === 'rates_unavailable') throw new Fault('unavailable')
      if (outcome === 'limit_reached' || outcome === 'cap_exceeded') throw new Fault('limit_reached')
      if (outcome.item && outcome.item.workspaceId !== site) throw new Fault('forbidden')
      return AreaScheduleResult.parse(outcome)
    })
  }

  return { list, preview, change }
}
