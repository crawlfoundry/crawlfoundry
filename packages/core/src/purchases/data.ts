import type { z } from 'zod'
import { ConfirmDiscovery } from '@crawlfoundry/contracts/keyword-discovery'
import type { PurchaseKind } from '@crawlfoundry/contracts/agent/purchases'
import type { keywordDiscovery, Scope, Tx } from '@crawlfoundry/database'
import { decimal, units } from '../amount.ts'
import { Fault } from '../fault.ts'
import type { DiscoveryDeps } from '../keyword-discovery.ts'
import { dataOrders, type DataKind, type DataOffer, type DataWish } from '../data-orders.ts'
import { shares } from './research.ts'
import {
  purchaseSource,
  shortPrice,
  type Offered,
  type PurchaseCall,
  type PurchaseDeps,
} from './source.ts'

// Market data that belongs to no research, offered to programs. A kind says what it wants, see
// data-orders.ts.
type Consent = Omit<ConfirmDiscovery, 'confirmed'> & { confirmed: true }
const eur = (cents: number) => units(decimal(BigInt(cents), 100n))

// What a line costs in the currency of the buyer. Paid from the balance there is one price, never
// what the data costs us.
export function sold(
  { maximumCents, lines, usd }: Pick<DataOffer, 'maximumCents' | 'lines' | 'usd'>,
  index: number,
) {
  const amounts = lines.map(
    ({ quantity, unitPrice, fee }) => units(unitPrice) * BigInt(quantity) + units(fee ?? '0'),
  )
  const total = amounts.reduce((sum, amount) => sum + amount, 0n)
  const { quantity, unitPrice, fee } = lines[index]!
  const each = total * BigInt(quantity)
  return {
    unitPrice: shortPrice(
      usd ? unitPrice : decimal((eur(maximumCents) * amounts[index]! + each - 1n) / each),
    ),
    fee: usd && fee !== null ? shortPrice(fee) : null,
    cents: shares(maximumCents, amounts)[index] ?? 0,
  }
}

export async function offered(
  { db, actor, site }: Pick<PurchaseCall, 'db' | 'actor' | 'site'>,
  deps: DiscoveryDeps,
  wish: DataWish,
): Promise<Offered<Consent>> {
  const { offer, payer, running, times, availableCents } = await dataOrders(db, deps).quote(
    actor,
    site,
    wish,
  )
  const have = {
    payer,
    running,
    reused: { count: times.length, times },
    availableCents,
    needs: [],
  }
  if (!offer)
    return {
      ...have,
      ...{ items: [], maximumCents: 0, supplierUsd: null, blocked: null, expiresAt: 0 },
      quotes: [],
      order: null,
    }
  const { id, maximumCents, priceVersion, lines, usd, blocked, expiresAt } = offer
  return {
    ...have,
    eurPerUsd: usd?.rate,
    items: lines.map(({ item, quantity }, n) => ({ item, quantity, ...sold(offer, n) })),
    budgetCents: offer.leftCents,
    limit: offer.limit,
    ...{ maximumCents, supplierUsd: usd?.total ?? null, blocked, expiresAt },
    quotes: [{ source: 'discovery', id }],
    order: { id, maximumCents, priceVersion, confirmed: true },
  }
}

export type DataSpec<I extends z.ZodType = z.ZodType> = {
  kind: PurchaseKind
  order: DataKind
  input: I
  wish: (input: z.output<I>, deps: DiscoveryDeps) => DataWish
  // Together with the admission.
  accepted?: (tx: Tx, s: Scope, task: keywordDiscovery.TaskRow) => Promise<unknown>
}
export const dataSource =
  <I extends z.ZodType>(spec: DataSpec<I>) =>
  ({ research }: PurchaseDeps) =>
    purchaseSource({
      kind: spec.kind,
      input: spec.input,
      order: ConfirmDiscovery,
      offer(call, input) {
        if (!research) throw new Fault('not_configured')
        return offered(call, research, spec.wish(input, research))
      },
      async accept({ db, actor, site }, order, key) {
        if (!research) throw new Fault('not_configured')
        await dataOrders(db, research).confirm(actor, site, spec.order, key, order, spec.accepted)
      },
    })
