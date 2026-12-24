import { type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AreaQuote,
  AreaQuoteRequest,
  AreaScheduleCommand,
  AreaSchedulePage,
  AreaScheduleResult,
  areaCheckUnits,
  areaScheduleBudget,
  buildAreaPoints,
  gridPointCount,
} from '@crawlfoundry/contracts/documents'
import { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import {
  areaSchedules,
  keywordOrders,
  purchaseCover,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { areaPrice } from './area-price.ts'
import { isCloudCard } from './cloud-metrics.ts'
import { rateScope } from './keyword-quote.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { ceilingCents, quotedUnitPrice } from './pricing.ts'

function validRate(policy: RateCard | undefined, scope: Scope, now: number) {
  if (!policy) return undefined
  if (isCloudCard(policy)) return policy.validUntil > now ? policy : undefined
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
  const quote = areaPrice(card, request.config.depth, unitCount)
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
    breakdown: { request: '0', lookup: quotedUnitPrice(quote, 'result') },
    exposureCents,
    externalUsd,
    effectivePerRunCents,
    effectiveTotalCents,
    ...budget,
  }
}

// Normalize optional limits the same way before saving and after reading the draft.
// Equal totals alone cannot identify the account, exchange rate, terms or grid.
function offerStamp(
  scope: Scope,
  request: AreaQuoteRequest,
  card: RateCard,
  price: ReturnType<typeof priceFor>,
) {
  return digest(
    JSON.stringify([
      scope.org,
      scope.site,
      scope.customer,
      request.config,
      request.cadence,
      request.maximumRuns,
      request.capPerRunCents ?? null,
      request.capTotalCents ?? null,
      request.firstAt ?? null,
      request.resume ?? null,
      card,
      price,
    ]),
  )
}

export function areaScheduleService(
  base: Database,
  policy: (scope: Scope) => RateCard | undefined,
  hosted?: RateCard,
) {
  // The hosted account is bound to the transaction like any keyword purchase.
  const db =
    hosted && isCloudCard(hosted) ? keywordOrders.withProfile(base, rateScope(hosted), 'cloud') : base
  const current = (s: Scope) => hosted ?? policy(s)
  const open = async (tx: Tx, s: Scope, card: RateCard | undefined) =>
    !!card &&
    (!isCloudCard(card) || (await keywordOrders.cloudEnabled(tx, s, card, rateScope(card), 'area')))
  function list(actor: Principal, site: WorkspaceId, page: number) {
    if (!Number.isInteger(page) || page < 1 || page > 9999) throw new Fault('invalid_request')
    return moduleQuery('keywords', db, actor, site, AreaSchedulePage, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      return areaSchedules.list(tx, s, page)
    })
  }

  function preview(actor: Principal, site: WorkspaceId, raw: AreaQuoteRequest) {
    const request = AreaQuoteRequest.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      const now = Date.now()
      const pointsCount = gridPointCount(request.config.grid)
      const unitCount = areaCheckUnits(request.config)
      const card = validRate(current(s), s, now)
      if (!card || !(await open(tx, s, card))) {
        const { availableCents } = await purchaseCover(tx, s, 0)
        return AreaQuote.parse({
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
            availableCents,
            giftCents: null,
            reason: null,
          },
        })
      }
      const computed = priceFor(card, request)
      const needed = computed.quote.maximumCents
      const { availableCents, coveredCents } = await purchaseCover(tx, s, needed)
      const overCap =
        (request.capPerRunCents != null && computed.effectivePerRunCents > request.capPerRunCents) ||
        (request.capTotalCents != null && computed.effectiveTotalCents > request.capTotalCents)
      const shortFunds = card.channel !== 'selfhost' && coveredCents < needed
      const reason = overCap ? ('budget' as const) : shortFunds ? ('balance' as const) : null
      const validUntil = Math.min(now + 300000, card.validUntil)
      // Older simulation clients validate a closed response shape and send neither field.
      // Real purchases always require a fresh offer, including after a page reload.
      const needsOffer = !card.simulated || request.firstAt !== undefined || request.resume !== undefined
      const offerId =
        !reason && needsOffer
          ? await areaSchedules.offer(tx, s, offerStamp(s, request, card, computed), validUntil)
          : undefined
      if (!reason && needsOffer && !offerId) throw new Fault('conflict')
      const start = needsOffer ? await areaSchedules.start(tx, pointsCount, unitCount) : undefined
      // Only a schedule that begins now can wait for midnight. A resumed one has its next date.
      const later = !!request.resume || (request.firstAt ?? 0) > now
      return AreaQuote.parse({
        workspaceId: s.site,
        ...(offerId && { offerId }),
        ...(start && { start: { ...start, startsAt: later ? null : start.startsAt } }),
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
        validUntil,
        breakdown: computed.breakdown,
        availability: {
          checkedAt: now,
          // What one run holds in euros on the account of the installation.
          ...(card.channel === 'selfhost' &&
            !card.simulated && {
              budget: { maximumCents: computed.exposureCents, eurPerUsd: card.eurPerUsd },
            }),
          availableCents,
          giftCents: null,
          reason: shortFunds ? ('balance' as const) : null,
        },
      })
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
        if (!card || !(await open(tx, s, card))) throw new Fault('unavailable')
        if (!card.simulated && !command.offerId) throw new Fault('conflict')
        const existing = await areaSchedules.read(tx, s, command.id)
        if (!existing) throw new Fault('not_found')
        if (
          existing.version !== command.version ||
          (command.action === 'activate' && command.offerId && command.firstAt !== existing.firstAt)
        )
          throw new Fault('conflict')
        const request: AreaQuoteRequest = {
          config: existing.config,
          cadence: existing.cadence,
          maximumRuns: existing.maximumRuns,
          capPerRunCents: existing.capPerRunCents,
          capTotalCents: existing.capTotalCents,
          ...(command.action === 'resume'
            ? { resume: { id: existing.id, version: existing.version } }
            : { firstAt: command.firstAt }),
        }
        const computed = priceFor(card, request)
        if (
          card.priceVersion !== command.priceVersion ||
          computed.quote.maximumCents !== command.maximumCents ||
          computed.totalCents !== command.totalCents ||
          computed.externalUsd !== command.externalUsd ||
          computed.totalExternalUsd !== command.totalExternalUsd ||
          existing.maximumRuns !== command.maximumRuns
        )
          throw new Fault('conflict')
        const needed = computed.quote.maximumCents
        if (card.channel !== 'selfhost' && (await purchaseCover(tx, s, needed)).coveredCents < needed)
          throw new Fault('limit_reached')
        verifiedPricing = {
          offerStamp: offerStamp(s, request, card, computed),
          rates: card,
          points: buildAreaPoints(existing.config.center, existing.config.radiusM, existing.config.grid),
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
