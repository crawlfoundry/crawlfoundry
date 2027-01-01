import { isDeepStrictEqual } from 'node:util'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { bulkLimit, normalize } from '@crawlfoundry/contracts/keywords'
import {
  ConfirmLocalVolume,
  localVolumeLimit,
  LocalVolumeOrders,
  localVolumePhrase,
  LocalVolumeQuote,
  QuoteLocalVolume,
  type LocalVolumeClosed,
  type LocalVolumeOrder,
} from '@crawlfoundry/contracts/local-volume'
import {
  admissions,
  keywordDiscovery,
  keywords,
  localVolume as records,
  marketPlaces,
  modules,
  settings,
  spendLimits,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault, requireBuyer, resolveScope, workspaceCommand } from './access.ts'
import { candidateFilter } from './keyword-discovery-enrich.ts'
import { findRun } from './keyword-discovery-runs.ts'
import { placeOf } from './market-places.ts'
import { requireMarketService } from './market-service.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { usdCostCents } from './pricing.ts'
import { products } from './providers/dataforseo-products.ts'
import {
  supplierFor,
  supplierScope,
  type MarketSupplier,
  type SupplierSource,
} from './providers/market-supplier.ts'
import { isLinkLogin } from './connect-relay/account.ts'
import { limitCode } from './spending.ts'
import { channelCents, markupPercent } from './wallet-purchase.ts'

export {
  buyLocalVolume as sendLocalVolume,
  collectLocalVolume,
  findLocalVolume,
  playedAccount,
  simulateLocalVolume,
  type LocalVolumeResult,
} from './providers/local-volume.ts'
export { readLocalVolume } from './providers/local-volume-protocol.ts'
export type { LocalVolumeRequest } from './providers/local-volume-protocol.ts'

// Shown for a simulated supplier without a rate of its own.
const standardRate = '0.95'
// Who pays, the same rule as billing.market_wallet: a simulated order never shows a supplier invoice.
const fromWallet = (plan: records.Plan) => plan.simulated || plan.wallet !== undefined || plan.linked
export const volumeRate = (c: MarketSupplier) => c.dataforseo?.eurPerUsd ?? c.eurPerUsd ?? standardRate

// One price per order, whatever the number of keywords. Undefined: this account may not buy it.
export function localVolumePlan(c: MarketSupplier): records.Plan | undefined {
  const linked = !!c.account && !!c.dataforseo && isLinkLogin(c.dataforseo.login)
  if (c.validUntil <= Date.now() || !(c.simulated || c.dataforseo?.keywords || linked)) return undefined
  const channel = c.wallet?.channel
  const externalUsd = products.localKeywordMetrics.baseUsd
  const eurPerUsd = volumeRate(c)
  return records.Plan.parse({
    channel: channel ?? 'selfhost',
    simulated: c.simulated,
    ...(linked && { linked: true }),
    grantId: c.grantId,
    scope: supplierScope(c),
    priceVersion: c.priceVersion,
    maximumCents: channel
      ? channelCents(channel, externalUsd, eurPerUsd)
      : usdCostCents(externalUsd, eurPerUsd),
    dailyBudgetCents: c.dailyBudgetCents,
    validUntil: c.validUntil,
    pricing: { externalUsd, eurPerUsd },
    ...(channel && { wallet: { channel, markupPercent: markupPercent[channel] } }),
  })
}
// The order still costs what was confirmed. Otherwise it is neither bought nor sent.
export function sameLocalVolumePlan(plan: records.Plan, c: MarketSupplier) {
  return isDeepStrictEqual(plan, localVolumePlan(c))
}
function planFor(s: Scope, source?: SupplierSource) {
  const c = supplierFor(source, s)
  const own = c?.organizationId === s.org && c.customerId === s.customer && c.workspaceId === s.site
  return own ? localVolumePlan(c) : undefined
}

async function candidates(tx: Tx, s: Scope, { source, market, language, place }: QuoteLocalVolume) {
  if (source.kind === 'run') {
    const run = await findRun(tx, s, source.run)
    if (run.market !== market || run.language !== language) throw new Fault('not_found')
    const filter = candidateFilter({
      ...source.filter,
      place,
      onlyOpen: true,
      sort: 'volume',
      desc: true,
    })
    const rows = await keywordDiscovery.candidateList(tx, s.site, run, filter)
    // The first one of two spellings stands, unless only the other can be requested.
    const open = new Map<string, string>()
    for (const { phrase } of rows) {
      const known = open.get(normalize(phrase))
      if (known === undefined || (!localVolumePhrase(known) && localVolumePhrase(phrase)))
        open.set(normalize(phrase), phrase)
    }
    return [...open].map(([key, phrase]) => ({ key, phrase, fits: true }))
  }
  if (source.kind !== 'phrases')
    return keywords.volumeCandidates(
      tx,
      s,
      source.kind === 'ids' ? { ids: source.ids } : { filter: source.filter },
      { market, language },
    )
  const found = new Map(source.phrases.map((phrase) => [normalize(phrase), phrase]))
  return [...found].map(([key, phrase]) => ({ key, phrase, fits: true }))
}

export function quoteLocalVolume(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: QuoteLocalVolume,
  supplier?: SupplierSource,
): Promise<LocalVolumeQuote> {
  const request = QuoteLocalVolume.parse(input)
  const { market, language, refresh, source } = request
  return moduleCommand('keywords', db, actor, site, async (tx, s) => {
    if (!(await settings.preferences(tx, s)).canBuy) throw new Fault('forbidden')
    const place = await marketPlaces.find(tx, market, 'volume', request.place)
    if (!place) throw new Fault('not_found')
    const chosen = await candidates(tx, s, request)
    // Keywords named one by one have to exist. A search or a filter may just have run empty.
    if (!chosen.length && source.kind === 'ids') throw new Fault('not_found')
    const fitting = chosen.filter((item) => item.fits)
    const possible = fitting.filter((item) => localVolumePhrase(item.phrase))
    const refused = fitting.filter((item) => !localVolumePhrase(item.phrase))
    // What a table still misses is bought in parts, the most searched first.
    const partly =
      source.kind === 'run' || (source.kind === 'filter' && source.filter.localState === 'open')
    if (possible.length > localVolumeLimit && !partly) throw new Fault('limit_reached')
    const selection = {
      market,
      language,
      place: placeOf(place),
      refused: refused.length,
      refusedPhrases: refused.slice(0, 20).map((item) => item.phrase),
      other: chosen.length - fitting.length,
      rest: Math.max(0, possible.length - localVolumeLimit),
    }
    const nothing = (closed: LocalVolumeClosed | null) =>
      LocalVolumeQuote.parse({
        ...selection,
        ...{ ordered: 0, stored: 0, storedSince: null, waiting: 0, waitingPhrases: [] },
        ...{ closed, offer: null },
      })
    const plan = planFor(s, supplier)
    if (!plan) return nothing('account')
    if (!possible.length) return nothing(null)
    const found = await records.offer(tx, s, {
      ...{ plan, market, language, refresh, place: request.place },
      // All of them: keywords of an open order leave the list before it is cut to one order.
      phrases: possible.slice(0, bulkLimit).map(({ key, phrase }) => ({ key, phrase })),
    })
    if ('error' in found) {
      if (found.error === 'place') throw new Fault('not_found')
      if (found.error === 'closed') return nothing('sale')
      throw new Fault('quotes_open')
    }
    const { id, maximumCents, availableCents, short, busy, expiresAt, rest, ...counts } = found
    // Everything known needs no purchase, so it needs no running service either.
    if (id) await requireMarketService(db, tx)
    const room = id ? await spendLimits.purchase(tx, s, maximumCents ?? 0, 'keywords') : null
    const available = availableCents ?? 0
    return LocalVolumeQuote.parse({
      ...selection,
      ...counts,
      rest: rest + Math.max(0, possible.length - bulkLimit),
      closed: null,
      offer: id && {
        id,
        payer:
          plan.linked || plan.wallet?.channel === 'connect'
            ? 'connect'
            : fromWallet(plan)
              ? 'wallet'
              : 'operator',
        simulated: plan.simulated,
        priceVersion: plan.priceVersion,
        maximumCents,
        limit: room?.limit ?? null,
        availableCents:
          room?.limit?.remainingCents === null
            ? available >= (maximumCents ?? 0)
              ? (maximumCents ?? 0)
              : 0
            : available,
        short,
        busy,
        expiresAt,
        pricing: fromWallet(plan) ? null : plan.pricing,
      },
    })
  })
}

async function read(tx: Tx, s: Scope, id?: string): Promise<LocalVolumeOrder[]> {
  return (await records.orders(tx, s, id)).map(({ place, ...order }) => ({
    ...order,
    place: placeOf({ ...place, label_de: place.label }),
  }))
}

export async function buyLocalVolume(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: ConfirmLocalVolume,
  supplier?: SupplierSource,
): Promise<LocalVolumeOrder> {
  requireBuyer(actor)
  const consent = ConfirmLocalVolume.parse(input)
  const hash = digest(JSON.stringify([site, 'local_volume.order', consent]))
  let refusal: Awaited<ReturnType<typeof limitCode>> = 'limit_reached'
  const order = await workspaceCommand(db, actor, site, async (tx, s, queue) => {
    const prior = await records.request(tx, s, consent.id, hash)
    if (!prior) throw new Fault('conflict')
    if (prior.denied) return null
    const { plan, replay } = prior
    if (!replay) {
      await requireMarketService(db, tx)
      await admissions.lockResources(tx, s, Date.now)
    }
    await modules.lock(tx, s, 'keywords')
    const scope = await resolveScope(tx, site, 'start')
    if (
      scope.stamp !== s.stamp ||
      scope.org !== s.org ||
      scope.customer !== s.customer ||
      scope.binding !== s.binding
    )
      throw new Fault('forbidden')
    if (!replay) {
      // A changed tariff, rate or account needs a new preview.
      if (!isDeepStrictEqual(plan, planFor(s, supplier))) throw new Fault('conflict')
      const state = await records.accept(tx, s, consent)
      if (state === 'conflict') throw new Fault('conflict')
      if (state === 'denied') {
        refusal = await limitCode(tx, plan.maximumCents)
        return null
      }
      await records.enqueue(tx, queue, s, consent.id)
    }
    const [value] = await read(tx, s, consent.id)
    if (!value) throw new Fault('forbidden')
    return value
  })
  if (!order) throw new Fault(refusal)
  return order
}

// The orders of the website, and whether anything can be bought here at all.
export function localVolumeOrders(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  supplier?: SupplierSource,
) {
  return moduleQuery('keywords', db, actor, site, LocalVolumeOrders, async (tx, s) => {
    const plan = planFor(s, supplier)
    const sold = plan && !(await records.closed(tx, plan))
    return {
      orders: await read(tx, s),
      closed: sold ? null : plan ? ('sale' as const) : ('account' as const),
    }
  })
}
