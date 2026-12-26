import { z } from 'zod'
import {
  GridOrder,
  GridWish,
  SearchOrder,
  SearchWish,
  type AreaTerms,
} from '@crawlfoundry/contracts/agent/local'
import {
  AreaScheduleId,
  type AreaConfig,
  type AreaGridConfig,
  type PreparedMeasurement,
} from '@crawlfoundry/contracts/documents'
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
      const devices: string[] = config.devices
      const times = (phrase: string) =>
        recent
          .filter((row) => normalize(row.phrase) === normalize(phrase) && devices.includes(row.device))
          .map(({ at }) => at)
      const held = (phrase: string) => !fresh && times(phrase).length === devices.length
      const keywords = config.keywords.filter((phrase) => !held(phrase))
      const known = config.keywords.filter(held).flatMap(times)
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
