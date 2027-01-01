import type { PurchaseLimit } from '@crawlfoundry/contracts/order-money'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Cents, WorkspaceId } from '@crawlfoundry/contracts/access'
import { ConfirmDiscovery, DiscoveryOrderId } from '@crawlfoundry/contracts/keyword-discovery'
import {
  agentPurchases,
  keywordDiscovery,
  modules,
  type Database,
  type Principal,
  type Scope,
  serpLookups,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, requireBuyer, workspaceCommand } from './access.ts'
import { discoveryAccount, discoveryBinding } from './keyword-discovery-grant.ts'
import { purchaseRoom, discoveryPrice, discoveryQuotes } from './keyword-discovery-quote.ts'
import type { DiscoveryDeps } from './keyword-discovery.ts'
import { requireMarketService } from './market-service.ts'
import { moduleCommand } from './modules.ts'
import { maximumUsd } from './providers/dataforseo-discovery.ts'
import { bringsPart, MarketRequest } from './providers/dataforseo-orders.ts'
import { limitCode } from './spending.ts'

// Buying market data that belongs to no research: result pages, figures of many domains, monthly
// searches, listings and reviews. All of it runs through the engine of keyword research
// (keyword-discovery-runner.ts). Each kind only says what it wants and what is there already.

const quoteMinutes = 10
const quotesPerMinute = 20

export type DataKind = Exclude<
  keywordDiscovery.TaskRow['kind'],
  'collect' | 'metrics' | 'related' | 'competitor' | 'fanout' | `supplier_${string}`
>
// One price of the supplier in US dollars. fee is charged once for the whole line.
export type PriceLine = { item: string; quantity: number; unitPrice: string; fee: string | null }
export type Missing = {
  requests: MarketRequest[]
  lines: PriceLine[]
  // What the storage needs beside the requests, and the name of the order under runs.
  plan: object & { subject?: string | undefined }
}
export type Known = {
  // Orders that already fetch a part of it.
  running: string[]
  // When each current value was measured.
  times: number[]
  // Null: nothing has to be bought.
  missing: Missing | null
}
export type DataWish = {
  kind: DataKind
  market: string
  language: string
  // The module for backlinks has to be open as well.
  links?: boolean
  look: (tx: Tx, s: Scope, now: number) => Promise<Known>
}

// The price of what is missing, stored for a few minutes.
export type DataOffer = {
  id: DiscoveryOrderId
  maximumCents: Cents
  priceVersion: number
  expiresAt: number
  lines: PriceLine[]
  // Paid from the balance, the buyer sees the price and never our purchase.
  usd: { total: string; rate: string } | null
  limit: PurchaseLimit | null
  blocked: 'limit' | 'balance' | null
}
type DataQuote = {
  payer: 'wallet' | 'connect' | 'supplier'
  availableCents: number | null
  running: string[]
  times: number[]
  // Null: nothing has to be bought. leftCents: what the limits of this person still allow.
  offer: (DataOffer & { leftCents: number | null }) | null
}

const Ordered = z.object({
  market: z.string(),
  language: z.string(),
  requests: z.array(MarketRequest),
})
// Somebody ordered a part of it for this website after that price was made, in another window or
// through a program. The price and its free reuse are old then.
async function overtaken(tx: Tx, s: Scope, task: keywordDiscovery.TaskRow) {
  const { market, language, requests } = Ordered.parse(task.plan)
  return (await keywordDiscovery.orderedSince(tx, s, task)).some((plan) => {
    const other = Ordered.parse(plan)
    return other.market === market && other.language === language && bringsPart(other.requests, requests)
  })
}

export function dataOrders(db: Database, deps: DiscoveryDeps) {
  const { tariff } = discoveryQuotes(db, deps)
  const channelOf = (s: Scope) =>
    deps.channel?.({ org: s.org, site: s.site, customer: s.customer }) ?? 'selfhost'

  // The price of what is missing, stored as an offer that confirm takes.
  function quote(actor: Principal, site: WorkspaceId, wish: DataWish): Promise<DataQuote> {
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (wish.links) await modules.ensure(tx, s, 'backlinks')
      const now = Date.now()
      const source = channelOf(s)
      const wallet = source === 'cloud'
      const linked = !wallet && (await agentPurchases.throughConnect(tx))
      // The signed installation rate already includes the Connect fee.
      const channel = linked ? 'selfhost' : source
      const { missing, running, times } = await wish.look(tx, s, now)
      const have = {
        payer: wallet ? ('wallet' as const) : linked ? ('connect' as const) : ('supplier' as const),
        availableCents: wallet ? await serpLookups.spendable(tx, s) : null,
        running,
        times,
      }
      if (!missing) return { ...have, offer: null }
      if (!(await keywordDiscovery.takeUsage(tx, s, quotesPerMinute, 'quote')))
        throw new Fault('rate_limited', { retryAfter: 60 })
      const account = wallet ? null : deps.profile().dataforseo
      const t = linked && account ? discoveryBinding(account) : tariff(s)
      if (!t?.eurPerUsd || channel === 'connect') throw new Fault('not_configured')
      const epoch = await keywordDiscovery.discoveryEpoch(tx, t, 0, linked)
      if (!epoch) throw new Fault('not_configured')
      await requireMarketService(db, tx)
      const { requests, plan: details } = missing
      const lines = missing.lines.flatMap(({ item, quantity, unitPrice, fee }) => [
        { id: item, quantity, unitPrice },
        ...(fee === null ? [] : [{ id: item + ':request', quantity: 1, unitPrice: fee }]),
      ])
      const { offer, maximumCents: quoted } = discoveryPrice({
        priceVersion: t.priceVersion,
        channel,
        currency: 'USD',
        eurPerUnit: t.eurPerUsd,
        lines,
      })
      const plan = {
        ...{ market: wish.market, language: wish.language, domain: s.domain },
        ...details,
        meter: 'dataforseo',
        channel,
        epoch,
        binding: t,
        ...(account && { account: discoveryAccount(account) }),
        priceVersion: t.priceVersion,
        eurPerUsd: t.eurPerUsd,
        requests,
        maximumUsd: requests.map(maximumUsd),
        lines: lines.map((entry) => ({ ...entry, currency: 'USD' })),
      }
      const id = DiscoveryOrderId.parse(randomUUID())
      const expiresAt = now + quoteMinutes * 60000
      const terms = linked && (await keywordDiscovery.connectTerms(tx, s, id, wish.kind, plan))
      if (terms === null) throw new Fault('not_configured')
      const maximumCents = terms ? terms.maximumCents : quoted
      const task = {
        id,
        run: null,
        kind: wish.kind,
        plan: terms ? { ...plan, relayParts: terms.parts } : plan,
        maximumCents,
        expiresAt,
      }
      await keywordDiscovery.insertTask(tx, s, task, now)
      const short = terms
        ? terms.short
        : wallet && !(await keywordDiscovery.affordable(tx, s, maximumCents))
      const { budget, limit: cap, blocked: full } = await purchaseRoom(tx, s, maximumCents)
      return {
        ...have,
        ...(terms && { availableCents: terms.availableCents }),
        offer: {
          id,
          maximumCents,
          priceVersion: t.priceVersion,
          expiresAt,
          lines: missing.lines,
          usd: wallet || linked ? null : { total: offer.purchase.total, rate: t.eurPerUsd },
          limit: cap,
          blocked: full ? 'limit' : short ? 'balance' : null,
          leftCents: budget.remainingCents,
        },
      }
    })
  }

  // accepted runs together with the admission, once for every order.
  function confirm(
    actor: Principal,
    site: WorkspaceId,
    kind: DataKind,
    key: string,
    raw: unknown,
    accepted?: (tx: Tx, s: Scope, task: keywordDiscovery.TaskRow) => Promise<unknown>,
  ) {
    requireBuyer(actor)
    const consent = ConfirmDiscovery.parse(raw)
    const idem = z.uuid().parse(key)
    // The admission locks the payer, then the module and the website.
    return workspaceCommand(db, actor, site, async (tx, s, queue) => {
      await modules.ensure(tx, s, 'keywords')
      const task = await keywordDiscovery.task(tx, s.site, consent.id)
      if (task?.kind !== kind) throw new Fault('not_found')
      if (task.state === 'quoted') {
        await requireMarketService(db, tx)
        // A changed tariff since the quote never buys at the old price.
        const now = task.plan.relayParts ? deps.profile().dataforseo : tariff(s)
        if (now?.priceVersion !== task.plan.priceVersion)
          throw new Fault(now ? 'conflict' : 'not_configured')
      }
      const { id } = task
      const { maximumCents, priceVersion } = consent
      const decision = await keywordDiscovery.admit(tx, s, id, idem, maximumCents, priceVersion)
      if (decision === 'not_found') throw new Fault('not_found')
      if (decision === 'limit') throw new Fault(await limitCode(tx, maximumCents))
      if (decision === 'channel') throw new Fault('conflict', { reason: 'sale_closed' })
      if (decision === 'conflict' || decision === 'expired') throw new Fault('conflict')
      if (decision === 'ok') {
        // The admission holds the lock of the website, so nobody orders in between.
        if (await overtaken(tx, s, task)) throw new Fault('conflict')
        await accepted?.(tx, s, task)
        await keywordDiscovery.enqueue(tx, queue, { id, workspaceId: s.site, organizationId: s.org })
      }
      return { id }
    })
  }
  return { quote, confirm }
}
