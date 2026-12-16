import { BlockList, isIP } from 'node:net'
import { z } from 'zod'
import { sameMarket } from '@crawlfoundry/contracts/documents'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import {
  MarketDelivery,
  MarketLookup,
  type MarketSelection,
} from '@crawlfoundry/contracts/market-library'
import { digest } from '../digest.ts'
import { Fault } from '../fault.ts'
import { result, transportFor, type Transport } from './provider-http.ts'

const { AllowedOrigin } = outboundPolicy({ isIP, BlockList })
export const MarketGateway = z.strictObject({
  origin: AllowedOrigin.refine((value) => value.startsWith('https://')),
  bearer: z
    .string()
    .min(32)
    .max(4096)
    .regex(/^[!-~]+$/),
  kinds: z
    .array(z.enum(['domainSnapshot', 'marketLinks']))
    .min(1)
    .max(2),
  maximumCents: z.literal(0),
})
export type MarketGateway = z.infer<typeof MarketGateway>

// Coalesce simultaneous reads and short retries. Persistent deduplication
// uses the content receipt, shared with the offline catalogue.
export function gatewayReader(send?: Transport) {
  const reads = new Map<string, { until: number; pending: Promise<MarketDelivery> }>()
  return function prepare(source: MarketGateway, grant: object, selection: MarketSelection) {
    const { domain, kind, market, from, to } = selection
    const input = MarketLookup.parse({ domain, kind, market, from, to, maximumCents: 0 })
    const body = JSON.stringify(input)
    const token = digest(JSON.stringify(['market/latest/v1', grant, source.origin, body]))
    const offer = { host: new URL(source.origin).hostname, token, maximumCents: 0 as const }
    async function read(authorize: () => Promise<boolean>) {
      const now = Date.now()
      for (const [key, item] of reads) if (item.until <= now) reads.delete(key)
      const shared = reads.get(token)
      if (shared) return shared.pending
      if (reads.size >= 8) {
        const completed = [...reads].find(([, entry]) => Number.isFinite(entry.until))
        if (!completed) throw new Fault('unavailable')
        reads.delete(completed[0])
      }
      const pending = result(
        transportFor(authorize)(send),
        {
          url: source.origin + '/v1/market/latest',
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer ' + source.bearer,
            'idempotency-key': digest(token + '/' + now),
          },
          body,
        },
        MarketDelivery,
      )
      const checked = pending
        .then((delivery) => {
          const item = delivery.body
          if (
            item &&
            (item.delivery !== undefined ||
              item.kind !== kind ||
              item.domain !== domain ||
              !sameMarket(market, item.market) ||
              item.date < from ||
              item.date > to ||
              item.date > new Date().toISOString().slice(0, 10))
          )
            throw new Fault('unavailable')
          const cached = reads.get(token)
          if (cached) {
            cached.until = Date.now() + 60000
            setTimeout(() => {
              if (reads.get(token) === cached) reads.delete(token)
            }, 60000).unref()
          }
          return delivery
        })
        .catch((error: unknown) => {
          if (reads.get(token)?.pending === checked) reads.delete(token)
          throw error instanceof Fault ? error : new Fault('unavailable')
        })
      reads.set(token, { until: Infinity, pending: checked })
      return checked
    }
    return { offer, read }
  }
}
