// The account of an installation that buys through Crawl Foundry. It offers the
// same interface as a DataForSEO account, so quotes, admission, budgets and
// receipts of every module stay the same.
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import type { ConnectProduct } from '@crawlfoundry/contracts/connect-installation'
import { maxParts, type RefusalReason } from '@crawlfoundry/contracts/connect-link'
import { digest } from '../digest.ts'
import { ProviderError, Unbought, Unsettled, type PartReason } from '../fault.ts'
import { usdCostCents } from '../pricing.ts'
import type { Refusal } from '../providers/dataforseo-client.ts'
import { unbilledFault } from '../providers/dataforseo-protocol.ts'
import { apiRoot, organicLiveMs, products, type ProductKey } from '../providers/dataforseo-products.ts'
import type { Transport } from '../providers/provider-http.ts'
import { linkClient, partReason, RelayRefused, RelayUnavailable } from './client.ts'
import { relayEndpoint, relayPost } from './endpoint.ts'
import { identity } from './signature.ts'

export const isLinkLogin = (login: string) => login.startsWith('connect.')

// Which purchase a request belongs to. Both numbers are stored by the caller
// before anything is sent, so a repetition always finds the first result.
export type Order = {
  operation: string
  product: ConnectProduct
  part?: number
  // All parts of the order and the price of all of them together.
  parts?: number
  totalUsd?: string
  // For a purchase that can be withdrawn after it was confirmed. Asked right before
  // each sending. Without it the confirmed request goes out as long as it is missing.
  allowed?: () => Promise<boolean>
  // The caller can end this order, and no other part of it is still open. A request
  // that can never be carried out then closes the order at Crawl Foundry instead of
  // waiting for a receipt. Closing deletes every answer that was not collected.
  closes?: boolean
  // After a persisted intent these callers only collect the original part.
  once?: boolean
}
// Travels in the place of the API password and never leaves the process.
export const LinkSecret = z.strictObject({
  link: z.uuid(),
  installation: z.uuid(),
  epoch: z.uuid(),
  priceVersion: z.int().positive(),
  key: z.string(),
})

export type Client = ReturnType<typeof linkClient>
const clients = new Map<string, Client>()
export function clientOf(password: string, secret: z.infer<typeof LinkSecret>) {
  const id = digest(password)
  let client = clients.get(id)
  if (!client) {
    const { origin, keys } = relayEndpoint()
    client = linkClient(
      relayPost(origin),
      keys.map((publicKey) => ({ publicKey })),
      { ...secret, key: identity(secret.key) },
    )
    // A renewed key replaces the entry. The former one is not needed again.
    if (clients.size >= 4) clients.clear()
    clients.set(id, client)
  }
  return client
}

// Everything else is `declined`: a limit, the state of the link or no sale now.
const refusals: Partial<Record<RefusalReason, Refusal>> = {
  balance: 'balance',
  price: 'rates',
  busy: 'busy',
  supplier: 'busy',
}
const unsettled = (error: unknown): never => {
  if (error instanceof RelayUnavailable) throw new Unsettled('unreachable')
  if (error instanceof RelayRefused)
    throw new Unsettled(partReason({ state: 'refused', reason: error.reason }))
  throw error
}
// A failed attempt cost nothing. The next one takes a new number.
const attempts = 4

export function relayAccount(
  settings: { password: string; eurPerUsd: string },
  entitled: (kind: ProductKey) => boolean,
  client?: Client,
) {
  const secret = LinkSecret.parse(JSON.parse(settings.password))
  const relay = client ?? clientOf(settings.password, secret)

  function bound(order?: Order) {
    const numbers = ({ part = 1, parts = 1 }: Order) =>
      Array.from({ length: attempts }, (_, i) => part + i * parts).filter((n) => n <= maxParts)

    // Sending is safe to repeat: Crawl Foundry keeps the first result of each
    // number. Only a request it never received, or one that failed without
    // costs, goes out now.
    const buy = (o: Order): Transport => {
      if (o.once) return relay.transport(o.operation, o.part ?? 1, 60, () => Promise.resolve(false))
      const { allowed } = o
      if (allowed) {
        const send = rebuy(o, allowed)
        return (request) => send(request).catch(unsettled)
      }
      return async (request) => {
        for (const n of numbers(o)) {
          const known = await relay.part({ action: 'fetch', operation: o.operation, part: n })
          const raw =
            known.state === 'answered'
              ? known.answer
              : known.state === 'failed' || known.state === 'lost'
                ? null
                : await relay
                    .transport(
                      o.operation,
                      n,
                    )(request)
                    .catch((error: unknown) => refused(o, n, error))
          const fresh = known.state === 'refused'
          if (raw !== null && (fresh || !unbilledFault(raw))) return raw
        }
        throw new ProviderError('unavailable')
      }
    }
    // A refusal alone proves nothing: an earlier try may have arrived. Free is only an
    // order that Crawl Foundry closed without a charge and whose number stays unknown.
    async function refused(o: Order, n: number, error: unknown): Promise<never> {
      if (!o.closes || !(error instanceof RelayRefused) || error.reason !== 'invalid') throw error
      const { operation } = o
      if (!(await unknown(operation, n))) throw error
      const closed = await relay.close(operation)
      if (closed.state !== 'failed' || closed.chargedCents !== 0) throw error
      throw (await unknown(operation, n)) ? new Unbought() : error
    }
    async function unknown(operation: string, part: number) {
      const known = await relay.part({ action: 'fetch', operation, part })
      return known.state === 'refused' && known.reason === 'unknown'
    }
    // Asking is always fine. Only a request that Crawl Foundry does not know, or one
    // that failed without costs, goes out, and only if it is still allowed by then.
    const rebuy =
      (o: Order, allowed: () => Promise<boolean>): Transport =>
      async (request) => {
        const missing: number[] = []
        const found = new Set<PartReason>()
        for (const n of numbers(o)) {
          const known = await relay.part({ action: 'fetch', operation: o.operation, part: n })
          if (known.state === 'pending') return relay.transport(o.operation, n)(request)
          if (known.state === 'answered') {
            if (!unbilledFault(known.answer)) return known.answer
            found.add('failed')
          } else if (known.state === 'refused' && known.reason === 'unknown') missing.push(n)
          else found.add(partReason(known))
        }
        const unclear = (['lost', 'busy', 'closed'] as const).find((reason) => found.has(reason))
        if (unclear) throw new Unsettled(unclear)
        const [next] = missing
        if (next !== undefined && !found.has('charged') && (await allowed()))
          return relay.transport(o.operation, next, undefined, allowed)(request)
        if (o.closes && (await unbought(o, missing))) throw new Unbought()
        throw new Unsettled(found.has('charged') ? 'charged' : next === undefined ? 'failed' : 'unknown')
      }
    // Closes the order at Crawl Foundry, which then refuses every further request of it.
    // A number that is still unknown afterwards was never bought. Earlier parts of the
    // same order were collected before and are charged as usual.
    async function unbought({ operation }: Order, missing: number[]) {
      const { state } = await relay.close(operation)
      if (state !== 'completed' && state !== 'failed') return false
      for (const part of missing) if (!(await unknown(operation, part))) return false
      return true
    }
    const look = (o: Order): Transport => {
      return async (request) => {
        for (const n of numbers(o))
          try {
            return await relay.transport(o.operation, n)(request)
          } catch (error) {
            if (!(error instanceof ProviderError) || error.issue !== 'access') throw error
          }
        throw new ProviderError('unavailable')
      }
    }

    async function prepare(
      kind: ProductKey,
      maximumUsd: string,
      authorize: () => Promise<boolean>,
      canPreview = authorize,
    ): Promise<Transport | Refusal> {
      if (!order || !entitled(kind)) return 'tariff'
      if (!(await canPreview())) return 'busy'
      const usd = order.totalUsd ?? maximumUsd
      try {
        const reply = await relay.open({
          operation: order.operation,
          product: order.product,
          supplier: 'dataforseo',
          usd,
          maximumCents: usdCostCents(usd, settings.eurPerUsd),
          priceVersion: secret.priceVersion,
        })
        if (reply.state === 'refused') return refusals[reply.reason] ?? 'declined'
      } catch (error) {
        if (error instanceof RelayUnavailable) return 'busy'
        throw error
      }
      const send = buy(order)
      let used = false
      return async (request) => {
        if (used || request.method !== 'POST' || request.url !== apiRoot + products[kind].path)
          throw new Error('Invalid purchase request')
        used = true
        if (!(await authorize())) throw new ProviderError('access')
        return send(request)
      }
    }
    // Repeats the stored request of this order or reads one finished search.
    function review(kind: ProductKey, authorize: () => Promise<boolean>): Transport {
      return async (request) => {
        if (!order || !(await authorize())) throw new ProviderError('access')
        if (request.method === 'POST') {
          if (request.url !== apiRoot + products[kind].path) throw new Error('Invalid receipt request')
          if (order.once) {
            const fetchPart = () =>
              relay.part({
                action: 'fetch',
                operation: order.operation,
                part: order.part ?? 1,
              })
            const until = kind === 'liveSerp' ? Date.now() + organicLiveMs + 30_000 : 0
            let reply = await fetchPart()
            for (
              let attempt = 0;
              reply.state === 'pending' && (until ? Date.now() < until : attempt < 6);
              attempt++
            ) {
              await wait(Math.min(1000 * (attempt + 1), 15_000))
              if (!(await authorize())) throw new ProviderError('access')
              reply = await fetchPart()
            }
            if (reply.state !== 'answered') throw new Unsettled(partReason(reply))
            return reply.answer
          }
          return buy(order)(request)
        }
        return look(order)(request)
      }
    }
    return {
      prepare,
      review,
      // An unreachable Crawl Foundry makes orders wait. It is no supplier outage.
      limited: () => true,
      // A dispatched request may be repeated and then returns its first result.
      repeats: true,
      for: bound,
    }
  }
  return bound()
}
