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
  hasOperator,
  isBusinessSearch,
  mapsZoom,
  type AreaConfig,
} from '@crawlfoundry/contracts/documents'
import { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { normalize } from '@crawlfoundry/contracts/keywords'
import {
  areaSchedules,
  keywordOrders,
  localBusinesses,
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
import { marketServiceState, requireMarketService } from './market-service.ts'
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
  const quote = areaPrice(card, request.config, unitCount)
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

// The section of the map every point of the grid shows. The approval stores it, so a
// later change of the rule never touches a measurement that was already bought.
function approvedZoom(config: AreaConfig) {
  if (isBusinessSearch(config) || config.surface !== 'maps') return null
  return Object.fromEntries(config.devices.map((device) => [device, mapsZoom(config, device)]))
}
const approvedPoints = (config: AreaConfig) =>
  isBusinessSearch(config)
    ? [{ place: config.place.code }]
    : buildAreaPoints(config.center, config.radiusM, config.grid)

// Normalize optional limits the same way before saving and after reading the draft.
// Equal totals alone cannot identify the account, exchange rate, terms or grid.
function offerStamp(
  scope: Scope,
  request: AreaQuoteRequest,
  card: RateCard,
  zoom: ReturnType<typeof approvedZoom>,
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
      // Absent for organic results, so their stamp stays as it was.
      ...(zoom ? [zoom] : []),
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
  const open = async (tx: Tx, s: Scope, card: RateCard | undefined, { surface }: AreaConfig) => {
    if (!card) return false
    const product = surface === 'maps' ? 'areaMaps' : 'area'
    if (isCloudCard(card)) return keywordOrders.cloudEnabled(tx, s, card, rateScope(card), product)
    // An installation that buys through Crawl Foundry gets only what is sold there.
    return card.simulated || surface !== 'maps' || areaSchedules.offered(tx, s, 'areaMaps')
  }
  function list(actor: Principal, site: WorkspaceId, page: number) {
    if (!Number.isInteger(page) || page < 1 || page > 9999) throw new Fault('invalid_request')
    return moduleQuery('keywords', db, actor, site, AreaSchedulePage, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      const service = await marketServiceState(db, tx)
      return { ...(await areaSchedules.list(tx, s, page)), ...(service && { service }) }
    })
  }

  // The stored place decides, exactly as when the plan is saved. Its name may have changed
  // since the form was opened. A resumed plan keeps what was approved.
  async function named(tx: Tx, s: Scope, request: AreaQuoteRequest): Promise<AreaQuoteRequest> {
    const { config } = request
    if (request.resume || isBusinessSearch(config) || !config.business) return request
    const { id } = config.business
    const stored = (await localBusinesses.read(tx, s)).items.find((item) => item.id === id)
    if (!stored) throw new Fault('conflict')
    const { cid, placeId, name } = stored
    return { ...request, config: { ...config, business: { id, cid, placeId, name } } }
  }

  function preview(actor: Principal, site: WorkspaceId, raw: AreaQuoteRequest) {
    const parsed = AreaQuoteRequest.parse(raw)
    // The adapter would refuse such a phrase after the consent.
    if (parsed.config.keywords.some((phrase) => hasOperator(normalize(phrase))))
      throw new Fault('invalid_request')
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
      const request = await named(tx, s, parsed)
      const now = Date.now()
      const pointsCount = gridPointCount(request.config.grid)
      const unitCount = areaCheckUnits(request.config)
      const card = validRate(current(s), s, now)
      if (!card || !(await open(tx, s, card, request.config))) {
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
      await requireMarketService(db, tx)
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
          ? await areaSchedules.offer(
              tx,
              s,
              offerStamp(s, request, card, approvedZoom(request.config), computed),
              validUntil,
            )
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
        const existing = await areaSchedules.read(tx, s, command.id)
        if (!existing) throw new Fault('not_found')
        if (!card || !(await open(tx, s, card, existing.config))) throw new Fault('unavailable')
        await requireMarketService(db, tx)
        if (!card.simulated && !command.offerId) throw new Fault('conflict')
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
        const zoom = approvedZoom(existing.config)
        verifiedPricing = {
          offerStamp: offerStamp(s, request, card, zoom, computed),
          rates: card,
          points: approvedPoints(existing.config),
          zoom,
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
