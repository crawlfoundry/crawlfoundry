import { z } from 'zod'
import { Cents } from '@crawlfoundry/contracts/access'
import {
  GridOrder,
  GridSchedulePreview,
  GridWish,
  SearchOrder,
  SearchWish,
  type AreaTerms,
} from '@crawlfoundry/contracts/agent/local'
import {
  AreaScheduleId,
  areaScheduleBudget,
  type AreaConfig,
  type AreaGridConfig,
  type PreparedMeasurement,
} from '@crawlfoundry/contracts/documents'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { areaSchedules, localResults, type Database } from '@crawlfoundry/database'
import { areaScheduleService } from '../area-schedules.ts'
import { isCloudCard } from '../cloud-metrics.ts'
import { Fault } from '../fault.ts'
import { readingLasts } from '../keyword-quote.ts'
import { readBusinesses } from '../local-businesses.ts'
import { moduleQuery } from '../modules.ts'
import { payers } from './keywords.ts'
import {
  purchaseSource,
  shortPrice,
  type Offered,
  type PurchaseCall,
  type PurchaseDeps,
} from './source.ts'

// The same tariff as the pages for local rankings (apps/server/src/routes/documents.ts).
const areas = (db: Database, { keywordRates: rates }: PurchaseDeps) =>
  areaScheduleService(
    db,
    (scope) => (rates && 'profile' in rates ? rates.rates(scope) : rates),
    rates && !('profile' in rates) && isCloudCard(rates) ? rates : undefined,
  )
type Areas = ReturnType<typeof areas>
type Price = Awaited<ReturnType<Areas['price']>>

// Runs that measure this place already. One that was bought and has not started counts as well.
const Busy = z.object({ runs: z.array(z.string()), waiting: z.boolean() })
const busy = (
  { db, actor, site }: PurchaseCall,
  id: AreaScheduleId | null,
  place: AreaGridConfig | null = null,
) => moduleQuery('keywords', db, actor, site, Busy, (tx, s) => areaSchedules.busy(tx, s, id, place))

function offered<T>(
  item: string,
  price: Price,
  reused: Offered<T>['reused'],
  running: string[],
  order: T | null,
): Offered<T> {
  const own = price.channel === 'selfhost'
  return {
    payer: payers[price.channel],
    ...(own && { eurPerUsd: price.eurPerUsd }),
    items: order
      ? [
          {
            item,
            quantity: price.checks,
            unitPrice: shortPrice(price.unitPrice),
            fee: null,
            cents: price.cents,
          },
        ]
      : [],
    ...{ reused, running },
    maximumCents: order ? price.cents : 0,
    supplierUsd: order && own ? price.terms.externalUsd : null,
    availableCents: price.availableCents,
    blocked: price.blocked,
    expiresAt: price.validUntil,
    quotes: [],
    needs: price.needs,
    order,
  }
}
// The run starts only at the price of the preview. It is sent later, so the limits are
// asked now.
async function start(
  service: Areas,
  { actor, site }: PurchaseCall,
  { id, version, quote }: PreparedMeasurement,
  config: AreaConfig,
  agreed: AreaTerms,
) {
  if ((await service.price(actor, site, config)).blocked) throw new Fault('limit_reached')
  const { priceVersion, maximumCents, totalCents, externalUsd, totalExternalUsd } = quote
  if (
    !quote.priced ||
    quote.reason ||
    totalCents === null ||
    priceVersion !== agreed.priceVersion ||
    maximumCents !== agreed.maximumCents ||
    externalUsd !== agreed.externalUsd
  )
    throw new Fault('conflict')
  await service.change(actor, site, {
    ...{ action: 'activate', id, version, firstAt: null, maximumRuns: 1, confirmed: true },
    ...{ priceVersion, maximumCents, totalCents, externalUsd, totalExternalUsd },
    ...(quote.offerId && { offerId: quote.offerId }),
  })
}

// A grid over a town: every keyword and device at every point, once.
export const localGrid = (deps: PurchaseDeps) =>
  purchaseSource({
    kind: 'local.grid',
    input: GridWish,
    order: GridOrder,
    async offer(call, { grid, config, fresh }) {
      const { db, actor, site } = call
      const since = Date.now() - readingLasts.serp
      const Recent = z.array(z.object({ phrase: z.string(), device: z.string(), at: z.number() }))
      const recent = await moduleQuery('keywords', db, actor, site, Recent, (tx, s) =>
        localResults.recent(tx, s, config, since),
      )
      const newest = new Map<string, number>()
      for (const { phrase, device, at } of recent) {
        const key = device + ':' + normalize(phrase)
        newest.set(key, Math.max(at, newest.get(key) ?? at))
      }
      const known: number[] = []
      const keywords: string[] = []
      for (const phrase of config.keywords) {
        const term = normalize(phrase)
        const times = config.devices.map((device) => newest.get(device + ':' + term))
        if (!fresh && times.every((at) => at !== undefined)) known.push(...times)
        else keywords.push(phrase)
      }
      // One measurement of a place at a time.
      const going = await busy(call, grid?.id ?? null, config)
      const open = keywords.length > 0 && !going.waiting && !going.runs.length
      const price = await areas(db, deps).price(actor, site, {
        ...config,
        keywords: open ? keywords : config.keywords,
      })
      return offered(
        'grid_point',
        price,
        { count: known.length, times: known },
        going.runs,
        open ? { grid, config, keywords, terms: price.terms } : null,
      )
    },
    async accept(call, { grid, config, keywords, terms }) {
      const { db, actor, site } = call
      const service = areas(db, deps)
      const target =
        grid ??
        (
          await service.change(actor, site, {
            ...{ action: 'save', config, cadence: 'monthly', maximumRuns: 1, firstAt: null },
            ...{ capPerRunCents: null, capTotalCents: null },
          })
        ).item
      if (!target) throw new Fault('conflict')
      const { id, version } = target
      const chosen = { id, version, keywords, devices: config.devices }
      const ready = await service.measureNow(actor, site, chosen)
      // The website is locked now. Another confirmation may have been faster.
      const { runs, waiting } = await busy(call, id, { ...config, keywords })
      if (runs.length || waiting) throw new Fault('conflict', { reason: 'already_bought' })
      await start(service, call, ready, { ...config, keywords }, terms)
    },
  })

// A saved draft starts on confirmation. A paused grid keeps its calendar and admitted runs.
async function seriesPrice(
  service: Areas,
  call: PurchaseCall,
  input: z.output<typeof GridSchedulePreview>,
) {
  const { actor, site } = call
  const { gridId, version, resume = false } = input
  const { item, firstAt, endsAt, perPeriod } = await service.series(actor, site, gridId)
  const { id, config, cadence, maximumRuns, admitted, capPerRunCents, capTotalCents } = item
  const runs = maximumRuns - admitted
  if (version !== item.version) throw new Fault('conflict', { reason: 'changed_since' })
  if (maximumRuns < 2) throw new Fault('conflict', { reason: 'grid_single' })
  if (runs < 1) throw new Fault('conflict', { reason: 'ended' })
  if (resume ? !['paused', 'blocked'].includes(item.state) : item.state !== 'draft')
    throw new Fault('conflict', { reason: 'grid_inactive' })
  const going = await busy(call, id, config)
  if (going.waiting || going.runs.length) throw new Fault('conflict', { reason: 'already_bought' })
  const request = {
    cadence,
    maximumRuns,
    capPerRunCents,
    capTotalCents,
    ...(resume ? { resume: { id, version } } : { firstAt }),
  }
  const price = await service.price(actor, site, config, request)
  const now = Date.now()
  if (
    firstAt !== null &&
    (firstAt < now - 60_000 || firstAt > now + 90 * 86_400_000 || firstAt >= price.rateUntil)
  )
    throw new Fault('invalid_request')
  const { totalCents, totalExternalUsd } = areaScheduleBudget(
    { maximumCents: price.cents, externalUsd: price.terms.externalUsd },
    runs,
  )
  if (!price.stamp) throw new Fault('conflict', { reason: 'preview_outdated' })
  const order = { scheduleId: id, version, resume, firstAt, stamp: price.stamp, runs, endsAt, perPeriod }
  const all = { ...price, checks: price.checks * runs, cents: totalCents }
  const offer = offered('grid_point', all, { count: 0, times: [] }, [], order)
  return {
    request: { ...request, config },
    offer: {
      ...offer,
      supplierUsd: totalExternalUsd,
      plan: {
        perRunCents: price.cents,
        perMonthCents: Cents.parse(price.cents * perPeriod),
        totalCents,
        endsAt,
      },
      grid: {
        id,
        location: config.location,
        perRunUsd: price.terms.externalUsd,
        cadence,
        firstAt: firstAt === null ? null : instant(firstAt),
        maximumRuns,
        runs,
        resume,
      },
    },
  }
}

export const localSchedule = (deps: PurchaseDeps) =>
  purchaseSource({
    kind: 'local.schedule',
    input: GridSchedulePreview,
    order: z.strictObject({
      scheduleId: AreaScheduleId,
      version: GridSchedulePreview.shape.version,
      resume: z.boolean(),
      firstAt: z.int().nullable(),
      stamp: z.string(),
      runs: z.int().positive(),
      endsAt: z.int().positive(),
      perPeriod: z.int().positive(),
    }),
    async offer(call, input) {
      return (await seriesPrice(areas(call.db, deps), call, input)).offer
    },
    async accept(call, { scheduleId: id, version, resume, firstAt, stamp, runs, endsAt, perPeriod }) {
      const { actor, site } = call
      const service = areas(call.db, deps)
      const { request, offer } = await seriesPrice(service, call, { gridId: id, version, resume })
      if (offer.blocked) throw new Fault('limit_reached')
      if (
        offer.order?.stamp !== stamp ||
        offer.order.firstAt !== firstAt ||
        offer.order.runs !== runs ||
        offer.order.endsAt !== endsAt ||
        offer.order.perPeriod !== perPeriod
      )
        throw new Fault('conflict')
      const quote = await service.preview(actor, site, request)
      const {
        offerId,
        priceVersion,
        maximumCents,
        totalCents,
        externalUsd,
        totalExternalUsd,
        maximumRuns,
      } = quote
      if (
        !offerId ||
        priceVersion === null ||
        maximumCents === null ||
        totalCents === null ||
        quote.reason
      )
        throw new Fault('conflict')
      const agreed = {
        id,
        version,
        offerId,
        priceVersion,
        maximumCents,
        totalCents,
        externalUsd,
        totalExternalUsd,
        maximumRuns,
        confirmed: true as const,
      }
      await service.change(
        actor,
        site,
        resume && firstAt !== null
          ? { ...agreed, action: 'resume', resumeAt: firstAt }
          : { ...agreed, action: 'activate', firstAt },
      )
    },
  })

// Finds a business by name in one town. It only proposes listings and saves none.
export const businessSearch = (deps: PurchaseDeps) =>
  purchaseSource({
    kind: 'local.search',
    input: SearchWish,
    order: SearchOrder,
    async offer(call, { config, fresh }) {
      const { db, actor, site } = call
      const now = Date.now()
      const { searches } = await readBusinesses(db, actor, site)
      const [phrase = ''] = config.keywords
      const same = searches.filter(
        (search) =>
          normalize(search.phrase) === normalize(phrase) &&
          search.placeCode === config.place.code &&
          search.market === config.market &&
          search.language === config.language,
      )
      const open = same.find(({ run }) => run.state === 'waiting' || run.state === 'running')
      const known = same.flatMap(({ run }) =>
        !fresh && run.state === 'ready' && run.at && now - run.at < readingLasts.serp ? [run.at] : [],
      )
      const price = await areas(db, deps).price(actor, site, config)
      const free = open || known.length > 0
      const runs = open ? (await busy(call, AreaScheduleId.parse(open.run.scheduleId))).runs : []
      const reused = { count: Math.min(known.length, 1), times: known.slice(0, 1) }
      const order = free ? null : { config, terms: price.terms }
      return offered('business_search', price, reused, runs, order)
    },
    async accept(call, { config, terms }) {
      const service = areas(call.db, deps)
      const ready = await service.searchNow(call.actor, call.site, config)
      await start(service, call, ready, config, terms)
    },
  })
