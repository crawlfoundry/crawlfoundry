import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { partOf, type Part } from '@crawlfoundry/contracts/agent/market'
import {
  listsPerPurchase,
  MarketDataOrder,
  type SoldArea,
} from '@crawlfoundry/contracts/agent/market-data'
import {
  isFresh,
  isLinkModule,
  marketKey,
  type ProfileModule,
} from '@crawlfoundry/contracts/domain-profile'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { ConfirmMarket, type MarketQuote, type OrderBundle } from '@crawlfoundry/contracts/market-orders'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import { domainProfile, marketAccess, type Database, type Principal } from '@crawlfoundry/database'
import { workspaceQuery } from '../access.ts'
import { decimal, units } from '../amount.ts'
import { buyMarket, previewMarket, quoteMarket } from '../market-orders.ts'
import { moduleQuery } from '../modules.ts'
import type { SupplierSource } from '../providers/market-supplier.ts'
import { usualPayer } from './payer.ts'
import { purchaseSource, shortPrice, type Offered, type PurchaseDeps } from './source.ts'

type List = MarketDataOrder['lists'][number]
type Line = Offered<unknown>['items'][number]
const moduleOf = Object.fromEntries(
  Object.entries(partOf).map(([module, part]) => [part, module]),
) as Record<Part, ProfileModule>
// Lists whose length the buyer chooses. Figures and histories have their own.
const sized: ReadonlySet<Part> = new Set<Part>([
  ...(['keywords', 'pages', 'rivals', 'keyword_gap'] as const),
  ...(['linking_domains', 'links', 'anchors', 'linked_pages', 'link_gap'] as const),
])
// How the list of orders shows the purchase, as one entry.
const bundles = {
  domains: 'domain',
  competitors: 'competitors',
  backlinks: 'links',
} as const satisfies Record<SoldArea, OrderBundle['kind']>
const today = () => new Date().toISOString().slice(0, 10)

function requestOf({ domain, part, rival }: List, { market, rows }: MarketDataOrder) {
  const module = moduleOf[part]
  const day = today()
  return QuoteMarket.parse({
    selection: {
      kind: isLinkModule(module) ? 'marketLinks' : 'domainSnapshot',
      ...{ domain, market, from: day, to: day, page: 1 },
    },
    // Whether saved data is current enough is decided below, as in the app.
    refresh: true,
    ...(module !== 'ranked' &&
      module !== 'links' && { report: { type: module, ...(rival && { rival }) } }),
    ...(rows !== null && sized.has(part) && { rows }),
  })
}
type Standing =
  | { state: 'running'; run: string | null }
  | { state: 'fresh'; at: number }
  | { state: 'due'; rows: number | undefined }
// An unclear order blocks another one while its receipt can still be found.
const blocks = ({ state, sent_at, accepted_at }: domainProfile.Order) =>
  ['queued', 'checking'].includes(state) ||
  (state === 'unresolved' && (sent_at ?? accepted_at) > Date.now() - 30 * 86400000)

// What is saved or on its way for lists of one kind, from every website of the customer.
function standing(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  group: 'keywords' | 'backlinks',
  lists: List[],
  wish: MarketDataOrder,
  supplier: SupplierSource | undefined,
) {
  return moduleQuery(group, db, actor, site, z.custom<Standing[]>(), async (tx, s) => {
    const day = today()
    const saved = new Map<string, domainProfile.Observation[]>()
    const orders = new Map<string, domainProfile.Order[]>()
    for (const domain of new Set(lists.map((list) => list.domain))) {
      saved.set(domain, await domainProfile.observations(tx, s, domain, 2000))
      orders.set(domain, await domainProfile.orders(tx, s, domain))
    }
    return lists.map((list): Standing => {
      const module = moduleOf[list.part]
      const key = group === 'backlinks' ? 'global' : marketKey(wish.market)
      const same = (row: { module: string; market_key: string | null; rival: string | null }) =>
        row.module === module &&
        row.market_key === key &&
        (row.rival === null ? null : marketDomain(row.rival)) === list.rival
      const order = orders.get(list.domain)?.find((row) => same(row) && blocks(row))
      if (order) return { state: 'running', run: order.id }
      const request = requestOf(list, wish)
      const copy = saved
        .get(list.domain)
        ?.find((row) => same(row) && !row.erased && row.target_key === null)
      // An excerpt is not enough for somebody who asks for more rows.
      const enough = !copy?.partial || (request.rows ?? 0) <= copy.rows
      const own = list.domain === marketDomain(s.domain)
      if (copy && enough && !wish.fresh && isFresh(module, own, copy.observed_day, day))
        return { state: 'fresh', at: copy.fetched_at }
      // The operator may sell fewer rows than asked for.
      return { state: 'due', rows: request.rows && previewMarket(s, request, supplier)?.rows }
    })
  })
}

// Paid from the balance there is one price for each row, never what the data costs us.
export const perRow = (cents: number, rows: number) =>
  shortPrice(decimal((units(decimal(BigInt(cents), 100n)) + BigInt(rows - 1)) / BigInt(rows)))
type Priced = { part: Part; quote: MarketQuote }
// One line for each part.
function items(priced: Priced[]): Line[] {
  return [...Map.groupBy(priced, ({ part }) => part)].map(([part, rows]) => {
    const quantity = rows.reduce((sum, { quote }) => sum + quote.rows, 0)
    const cents = rows.reduce((sum, { quote }) => sum + quote.maximumCents, 0)
    const pricing = rows[0]?.quote.pricing
    return {
      item: part,
      quantity,
      unitPrice: pricing ? shortPrice(pricing.rowUsd) : perRow(cents, quantity),
      fee: pricing ? shortPrice(sumUsd(rows.map(({ quote }) => quote.pricing?.baseUsd ?? '0'))) : null,
      cents,
    }
  })
}

const marketData = (area: SoldArea) => (deps: PurchaseDeps) =>
  purchaseSource({
    kind: `${area}.data`,
    input: MarketDataOrder,
    order: z.array(ConfirmMarket).min(1).max(listsPerPurchase),
    async offer({ db, actor, site }, wish) {
      const supplier = deps.marketSupplier
      const running: string[] = []
      const times: number[] = []
      const priced: Priced[] = []
      const linked = (list: List) => isLinkModule(moduleOf[list.part])
      for (const group of ['keywords', 'backlinks'] as const) {
        const lists = wish.lists.filter((list) => linked(list) === (group === 'backlinks'))
        if (!lists.length) continue
        const found = await standing(db, actor, site, group, lists, wish, supplier)
        for (const [index, list] of lists.entries()) {
          const known = found[index]
          if (known?.state === 'fresh') times.push(known.at)
          else if (known?.state === 'running') running.push(...(known.run ? [known.run] : []))
          else {
            const request = { ...requestOf(list, wish), ...(known?.rows && { rows: known.rows }) }
            const quote = await quoteMarket(db, actor, site, request, supplier)
            if (quote.maximumCents) priced.push({ part: list.part, quote })
            // Fetched today, also under another name of the domain.
            else if (quote.documentId) times.push(Date.parse(today()))
          }
        }
      }
      const quotes = priced.map(({ quote }) => quote)
      const maximumCents = quotes.reduce((sum, quote) => sum + quote.maximumCents, 0)
      const direct = quotes.filter(({ pricing }) => pricing)
      const available = quotes.length ? Math.min(...quotes.map((quote) => quote.availableCents)) : null
      const short = available !== null && available < maximumCents
      const payer = usualPayer(db)
      const balance =
        payer === 'wallet'
          ? await workspaceQuery(db, actor, site, z.int().nullable(), marketAccess.balance)
          : null
      return {
        payer,
        eurPerUsd: direct[0]?.pricing?.eurPerUsd,
        items: items(priced),
        reused: { count: times.length, times },
        running,
        maximumCents,
        supplierUsd: direct.length
          ? sumUsd(direct.map(({ pricing }) => pricing?.externalUsd ?? '0'))
          : null,
        availableCents: balance,
        // A quote knows the least of balance and limits. The balance tells which of them it is.
        blocked: !short
          ? null
          : payer === 'wallet' && (balance ?? 0) < maximumCents
            ? 'balance'
            : 'limit',
        expiresAt: quotes.length ? Math.min(...quotes.map((quote) => quote.expiresAt)) : 0,
        quotes: quotes.map(({ id }) => ({ source: 'market', id })),
        needs: [],
        order: quotes.length
          ? quotes.map(({ id, priceVersion, maximumCents, pricing }) => ({
              ...{ id, priceVersion, maximumCents, confirmed: true as const },
              ...(pricing && { externalUsd: pricing.externalUsd }),
            }))
          : null,
      }
    },
    async accept({ db, actor, site }, orders, key) {
      const bundle = { id: z.uuid().parse(key), kind: bundles[area] }
      for (const order of orders)
        await buyMarket(db, actor, site, { ...order, bundle }, deps.marketSupplier)
    },
  })
export const marketSources = (['domains', 'competitors', 'backlinks'] as const).map(marketData)
