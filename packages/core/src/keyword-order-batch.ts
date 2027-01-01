import { z } from 'zod'
import { Cents, type WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  batchOrders,
  BatchQuoteRequest,
  ConfirmBatch,
  type BatchOrders,
  type BatchQuote,
  type KeywordOrder,
  type KeywordQuote,
} from '@crawlfoundry/contracts/keyword-orders'
import type { Keyword } from '@crawlfoundry/contracts/keywords'
import {
  keywords,
  keywordOrders as records,
  settings,
  spendLimits,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { decimal, units } from './amount.ts'
import type { keywordOrderService } from './keyword-orders.ts'
import {
  currentReading,
  orderable,
  orderChunks,
  orderSize,
  purchaseKey,
  rateScope,
} from './keyword-quote.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { orderKey } from './purchases/order-key.ts'

const usd = (values: string[]) => decimal(values.reduce((sum, value) => sum + units(value), 0n))

// Purchases of more than 100 keywords. They consist of ordinary orders, so every
// limit, reservation and receipt stays where a single order has it.
export function keywordBatches(orders: ReturnType<typeof keywordOrderService>) {
  // Leaves out what is stored, on its way or cannot be ordered, so that the
  // orders are full and nobody pays for a keyword twice.
  async function pick(tx: Tx, s: Scope, request: BatchQuoteRequest, reuse: boolean) {
    if (!(await settings.preferences(tx, s)).canBuy) throw new Fault('forbidden')
    const card = orders.current(s)
    if (!card) throw new Fault('not_configured')
    const { kind, depth, selection } = request
    const found = await keywords.bulkSelect(tx, s, selection)
    if (found.status === 'limit_reached') throw new Fault('limit_reached')
    if (selection.kind === 'ids' && found.rows.length !== selection.ids.length)
      throw new Fault('not_found')
    const suited = found.rows.filter((term) => orderable(kind, depth, term))
    const count = { reused: 0, pending: 0, unsuited: found.rows.length - suited.length }
    const times: number[] = []
    const waiting: string[] = []
    const wanted: Keyword[] = []
    let read = 0
    const now = Date.now()
    while (read < suited.length && wanted.length < batchOrders * orderSize) {
      const part = suited.slice(read, read + orderSize)
      read += part.length
      const { measured, pending } = await records.measured(
        tx,
        s,
        part.map((term) => term.id),
        rateScope(card),
        card.channel,
        request,
        part.map((term) => purchaseKey(s.site, kind, term)),
      )
      for (const term of part) {
        const known = measured.get(term.id)
        const key = purchaseKey(s.site, kind, term)
        if (reuse && known && currentReading(kind, known.fetchedAt ?? known.at, now)) {
          count.reused++
          times.push(known.at)
        } else if (pending.has(key)) {
          count.pending++
          waiting.push(key)
        } else wanted.push(term)
      }
    }
    const chunks = orderChunks(s.site, kind, wanted)
    const left = [...chunks.slice(batchOrders).flat(), ...suited.slice(read)].length
    const about = {
      channel: card.channel,
      reusedAt: times.length ? [Math.min(...times), Math.max(...times)] : [],
      running: waiting.length
        ? await records.pendingOrders(tx, s, rateScope(card), kind === 'metrics', waiting)
        : [],
    }
    return { count, about, left, chunks: chunks.slice(0, batchOrders) }
  }

  async function quote(
    actor: Principal,
    site: WorkspaceId,
    raw: z.input<typeof BatchQuoteRequest>,
    // Watching always orders fresh values. A program still leaves out what was measured today.
    { reuse = !raw.fresh } = {},
  ): Promise<BatchQuote> {
    const request = BatchQuoteRequest.parse(raw)
    const { kind, depth, fresh } = request
    const { count, about, left, chunks } = await moduleCommand(
      'keywords',
      orders.db,
      actor,
      site,
      (tx, s) => pick(tx, s, request, reuse),
    )
    const quotes: KeywordQuote[] = []
    let later = left
    for (const [index, chunk] of chunks.entries()) {
      try {
        const offer = await orders.quote(actor, site, {
          kind,
          depth,
          fresh,
          targets: chunk.map(({ id, version }) => ({ id, version })),
        })
        // Another person may have bought exactly these keywords in the meantime.
        if (offer.items.some((item) => item.unit !== null)) quotes.push(offer)
        else count.reused += chunk.length
      } catch (error) {
        // The number of open offers per person is limited. What fits stays usable.
        if (!quotes.length || !(error instanceof Fault) || error.code !== 'limit_reached') throw error
        later += chunks.slice(index).flat().length
        break
      }
    }
    const external = quotes.flatMap((q) => q.externalUsd ?? [])
    const cost = quotes.reduce(
      (sum, q) => sum + (q.availability?.budget?.maximumCents ?? q.maximumCents),
      0,
    )
    const room = cost
      ? await moduleQuery('keywords', orders.db, actor, site, spendLimits.PurchaseRoom, (tx, s) =>
          spendLimits.purchase(tx, s, cost, 'keywords'),
        )
      : null
    return {
      workspaceId: site,
      limit: room?.limit ?? null,
      blocked: room?.blocked ? 'limit' : null,
      keywords: quotes.reduce((sum, q) => sum + q.items.length, 0),
      ...count,
      left: later,
      maximumCents: Cents.parse(quotes.reduce((sum, q) => sum + q.maximumCents, 0)),
      externalUsd: external.length ? usd(external) : null,
      expiresAt: quotes.length ? Math.min(...quotes.map((q) => q.expiresAt)) : null,
      quotes,
      ...about,
    }
  }

  async function admit(
    actor: Principal,
    site: WorkspaceId,
    key: string,
    raw: z.input<typeof ConfirmBatch>,
  ): Promise<BatchOrders> {
    const consent = ConfirmBatch.parse(raw)
    const purchase = z.uuid().parse(key)
    const external = consent.orders.flatMap((order) => order.externalUsd ?? [])
    if (consent.externalUsd !== null && units(consent.externalUsd) !== units(usd(external)))
      throw new Fault('invalid_request')
    const accepted: KeywordOrder[] = []
    for (const [index, order] of consent.orders.entries())
      try {
        // A repetition replays each order, a changed purchase never matches an old key.
        accepted.push(await orders.admit(actor, site, orderKey(purchase, [consent, order.id]), order))
      } catch (error) {
        // The first refusal ends the purchase. Later orders are never sent ahead of it.
        if (!accepted.length || !(error instanceof Fault)) throw error
        const open = consent.orders.slice(index).map(({ id }) => id)
        return { state: 'partial', workspaceId: site, orders: accepted, open, reason: error.code }
      }
    return { state: 'accepted', workspaceId: site, orders: accepted }
  }
  return { quote, admit }
}
