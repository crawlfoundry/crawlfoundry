import { randomUUID } from 'node:crypto'
import type { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { keywordDiscovery as store, type Database } from '@crawlfoundry/database'
import type { ProviderHub } from './provider-settings.ts'
import type { Transport } from './providers/provider-http.ts'
import { discoverySupplier } from './keyword-discovery-grant.ts'
import { discoveryOrder, discoveryReceipt } from './providers/dataforseo-discovery.ts'
import { dataAccount } from './providers/dataforseo-client.ts'
import { eurOfUsd } from './amount.ts'

// An explicit review can settle one original Labs send, never recover rows.
// Only the free id_list capability is constructed. No lease, queue or order.
export async function reviewDiscoveryReceipt(
  db: Database,
  hub: ProviderHub,
  job: KeywordDelivery,
  send?: Transport,
) {
  const token = randomUUID()
  const attempt = await db.process((tx) => store.reviewReceipt(tx, job, token, 'start'))
  if (!attempt) return null
  const { customerId, market, language, binding, maximumUsd, request, tag, sentAt } = attempt
  const plan = { binding, market, language, requests: [request], maximumUsd: [maximumUsd] }
  const approved = discoverySupplier(hub, { ...job, customerId, plan }, attempt)
  const part = approved?.plan.requests[0]
  if (!part || !approved) return null
  const order = discoveryOrder(part, { market }, language, tag)
  const authorize = () => db.process((tx) => store.reviewReceipt(tx, job, token, 'read'))
  const account = dataAccount(approved.market, send)
  if (account.repeats) return null
  const read = account.review(part.product, authorize)
  let missing = false
  const proof = await discoveryReceipt(read, order, sentAt, undefined, () => {
    missing = true
  })
  const stage =
    proof?.hash && proof.usd
      ? { costEur: eurOfUsd(proof.usd, approved.binding.eurPerUsd), proof }
      : missing
        ? 'missing'
        : 'conflict'
  const confirmed = await db.process((tx) => store.reviewReceipt(tx, job, token, stage))
  return {
    checked: 1,
    saved: 0,
    partial: 0,
    unavailable: 1,
    confirmed: Number(confirmed),
    unconfirmed: Number(!confirmed),
  }
}
