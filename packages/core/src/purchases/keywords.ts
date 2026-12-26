import { z } from 'zod'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import { KeywordDataOrder, type NewPhrases } from '@crawlfoundry/contracts/agent/keyword-data'
import type { Payer } from '@crawlfoundry/contracts/agent/purchases'
import { ConfirmBatch, type BatchQuote, type KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import { KeywordId, normalize, type BulkFilter } from '@crawlfoundry/contracts/keywords'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import { agentPurchases, keywords, type Database, type Principal } from '@crawlfoundry/database'
import { workspaceCommand, workspaceQuery } from '../access.ts'
import { decimal, units } from '../amount.ts'
import { digest } from '../digest.ts'
import { Fault } from '../fault.ts'
import { keywordBatches } from '../keyword-order-batch.ts'
import { keywordOrderService } from '../keyword-orders.ts'
import { rateScope, sumLines } from '../keyword-quote.ts'
import { importKeywords } from '../keywords.ts'
import { moduleQuery } from '../modules.ts'
import { tried } from './joined.ts'
import {
  purchaseSource,
  shortPrice,
  type Offered,
  type PurchaseCall,
  type PurchaseDeps,
} from './source.ts'

export const payers = {
  cloud: 'wallet',
  connect: 'connect',
  selfhost: 'supplier',
} as const satisfies Record<KeywordQuote['channel'], Payer>
const names = {
  measurement: 'ranking_measurement',
  protection: 'complete_results',
  recheck: 'second_measurement',
} as const
// On the own account of an installation the price is an estimate of that invoice.
const ceiling = (quote: KeywordQuote) =>
  quote.externalUsd === null
    ? quote.maximumCents
    : (quote.availability?.budget?.maximumCents ?? quote.maximumCents)
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)

function items(quotes: KeywordQuote[]) {
  const [first] = quotes
  if (!first) return []
  if (first.kind !== 'metrics')
    return sumLines(quotes.map((quote) => quote.lines ?? [])).map(({ id, quantity, unit, cents }) => ({
      item: names[id],
      quantity,
      unitPrice: shortPrice(unit),
      fee: null,
      cents,
    }))
  const { request = '0', lookup = '0' } = first.breakdown ?? {}
  return [
    {
      item: 'keyword_metrics',
      quantity: sum(quotes.map((quote) => quote.items.filter((item) => item.unit === item.id).length)),
      unitPrice: shortPrice(lookup),
      // Each country and language, and every 100 keywords, is an order of its own.
      fee: shortPrice(decimal(units(shortPrice(request)) * BigInt(quotes.length))),
      cents: sum(quotes.map(ceiling)),
    },
  ]
}

// The orders of one purchase of keywords as a single price.
export function batchOffer(found: BatchQuote): Offered<z.input<typeof ConfirmBatch>> {
  const { quotes } = found
  const [first] = quotes
  const maximumCents = sum(quotes.map(ceiling))
  const reasons = new Set(quotes.map(({ availability }) => availability?.reason ?? null))
  const available = first?.availability?.availableCents ?? null
  const payer = payers[found.channel]
  const blocked =
    reasons.has('limit') || reasons.has('capacity')
      ? 'limit'
      : reasons.has('balance') ||
          (payer !== 'supplier' && available !== null && available < maximumCents)
        ? 'balance'
        : null
  return {
    payer,
    eurPerUsd: first?.availability?.budget?.eurPerUsd,
    items: items(quotes),
    reused: { count: found.reused, times: found.reusedAt },
    running: found.running,
    maximumCents,
    supplierUsd: found.externalUsd,
    availableCents: available,
    blocked,
    expiresAt: found.expiresAt ?? 0,
    quotes: quotes.map(({ id }) => ({ source: 'keyword', id })),
    needs: [],
    order: first
      ? {
          orders: quotes.map(({ id, priceVersion, maximumCents, externalUsd }) => ({
            id,
            priceVersion,
            maximumCents,
            externalUsd,
            confirmed: true as const,
          })),
          maximumCents: Cents.parse(sum(quotes.map((quote) => quote.maximumCents))),
          externalUsd:
            first.externalUsd === null ? null : sumUsd(quotes.map((q) => q.externalUsd ?? '0')),
          confirmed: true as const,
        }
      : null,
  }
}
export const acceptBatch =
  (rates: PurchaseDeps['keywordRates']) =>
  async ({ db, actor, site }: PurchaseCall, order: ConfirmBatch, key: string) => {
    const service = keywordBatches(keywordOrderService(db, rates))
    const result = await service.admit(actor, site, z.uuid().parse(key), order)
    // Half a purchase is none: the transaction takes back what was accepted before.
    if (result.state === 'partial') throw new Fault(result.reason)
  }

// New phrases become keywords as keywords_save adds them. Nobody watches them yet. The right to
// change keywords may be gone since the price, so it is asked for again when the purchase saves.
export async function savePhrases(
  { db, actor, site }: PurchaseCall,
  { market, language, phrases }: NewPhrases,
) {
  const allowed = await workspaceCommand(db, actor, site, (tx) =>
    agentPurchases.mayChange(tx, site, 'keywords'),
  )
  if (!allowed) throw new Fault('forbidden')
  const { ids } = await importKeywords(db, actor, site, {
    ...{ market, language, device: 'desktop', location: null, engine: 'google' },
    ...{ source: 'manual', list: null, tracked: false, maximumCents: 0 },
    entries: phrases.map((phrase) => ({ phrase, topic: null })),
  })
  return ids
}
// What a person or a budget agreed to, without the orders, which exist only once it is bought.
const agreed = ({ items, maximumCents, supplierUsd, order }: Offered<z.input<typeof ConfirmBatch>>) =>
  digest(
    JSON.stringify([items, maximumCents, supplierUsd, order?.orders.map((one) => one.priceVersion)]),
  )
const WithNew = z.strictObject({ wish: KeywordDataOrder, agreed: z.string() })

// Search volume, difficulty and click prices, or positions, of saved keywords. Phrases that are
// new take the same way: the preview saves them only while it looks for the price, the purchase
// for good and only at that price.
export const keywordData = ({ keywordRates }: PurchaseDeps) => {
  async function price(call: PurchaseCall, { data, depth, fresh, ids, add }: KeywordDataOrder) {
    const added = add ? await savePhrases(call, add) : []
    const service = keywordBatches(keywordOrderService(call.db, keywordRates))
    const found = await service.quote(call.actor, call.site, {
      kind: data === 'metrics' ? 'metrics' : 'serp',
      depth,
      fresh,
      selection: { kind: 'ids', ids: [...ids, ...added] },
    })
    return batchOffer(found)
  }
  // Whose data it is, as billing.keyword_needs says it of a stored order.
  const needs = ({ db, actor, site }: PurchaseCall, data: KeywordDataOrder['data']) =>
    workspaceQuery(db, actor, site, z.custom<Offered<unknown>['needs']>(), (_tx, s) => {
      const rates = keywordOrderService(db, keywordRates).current(s)
      const product = data === 'metrics' ? 'keywordMetrics' : 'organic'
      const known = rates && (!rates.simulated || rates.direct)
      return Promise.resolve(
        known ? [{ supplier: 'dataforseo', product, account: rateScope(rates) }] : [],
      )
    })
  return purchaseSource({
    kind: 'keywords.data',
    input: KeywordDataOrder,
    order: z.union([ConfirmBatch, WithNew]),
    async offer(call, wish) {
      if (!wish.add) return price(call, wish)
      const found = await tried(call, (inside) => price(inside, wish))
      return {
        ...found,
        quotes: [],
        needs: await needs(call, wish.data),
        ...(found.order && { newKeywords: wish.add.phrases.length }),
        order: found.order && { wish, agreed: agreed(found) },
      }
    },
    async accept(call, order, key) {
      if (!('wish' in order)) return acceptBatch(keywordRates)(call, order, key)
      const found = await price(call, order.wish)
      if (!found.order || agreed(found) !== order.agreed) throw new Fault('conflict')
      return acceptBatch(keywordRates)(call, ConfirmBatch.parse(found.order), key)
    },
  })
}

// What a program named by phrase: the keywords saved for them, and the phrases nobody saved.
export function savedPhrases(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  { phrases, ...place }: NewPhrases,
) {
  const Found = z.object({ ids: z.array(KeywordId), missing: z.array(z.string()) })
  return moduleQuery('keywords', db, actor, site, Found, async (tx, s) => {
    const saved = await keywords.byPhrase(tx, s, place, phrases)
    const open = Map.groupBy(phrases, normalize)
    for (const key of saved.keys()) open.delete(key)
    // The first one of two spellings stands.
    return { ids: [...saved.values()], missing: [...open.values()].flatMap(([first]) => first ?? []) }
  })
}

// The keywords a filter matches now. A preview stores them, so a person approves exactly these.
export function keywordIds(db: Database, actor: Principal, site: WorkspaceId, filter: BulkFilter) {
  return moduleQuery('keywords', db, actor, site, z.array(KeywordId), async (tx, s) => {
    const found = await keywords.bulkSelect(tx, s, { kind: 'filter', filter })
    if (found.status === 'limit_reached') throw new Fault('limit_reached')
    return found.rows.map(({ id }) => id)
  })
}
