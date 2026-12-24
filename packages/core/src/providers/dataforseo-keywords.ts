import type { KeywordSource } from '../keyword-worker.ts'
import { products } from './dataforseo-products.ts'
import { cloudSupplier } from '../cloud-metrics.ts'
import type { Order } from '../connect-relay/account.ts'
import { dataAccount, hostedKeywordAccount, type DataAccount } from './dataforseo-client.ts'
import { keywordRates } from './dataforseo-config.ts'
import { findReceipts } from './dataforseo-lookup.ts'
import type { KeywordDataBatch, prepareKeywordData } from './keyword-data.ts'
import { DecimalAmount } from '@crawlfoundry/contracts/order-money'
import { decimal, units } from '../amount.ts'
import { MarketSupplier } from './market-supplier.ts'
import type { Transport } from './provider-http.ts'

// Keep credentials out of the serializable tariff and reject copied or fabricated live sources.
const accounts = new WeakMap<KeywordSource, DataAccount>()

export function keywordSource(config: MarketSupplier, send?: Transport): KeywordSource | undefined {
  const supplier = MarketSupplier.parse(config)
  const rates = keywordRates(supplier)
  if (!rates?.direct) return undefined
  Object.freeze(rates.direct)
  const source = Object.freeze({ rates: Object.freeze(rates) })
  accounts.set(source, dataAccount(supplier, send))
  return source
}

// Reads what an account has already bought, also after its tariff expired or its search
// data was switched off. It never buys, not even a request that Crawl Foundry never received.
const collecting = new WeakSet<KeywordSource>()
export const collectsOnly = (source: KeywordSource) => collecting.has(source)
export function collectSource(config: MarketSupplier, send?: Transport): KeywordSource | undefined {
  const source =
    config.dataforseo &&
    keywordSource({ ...config, dataforseo: { ...config.dataforseo, keywords: true } }, send)
  const account = source && accounts.get(source)
  if (!account) return undefined
  const reader = (from: DataAccount): DataAccount => ({
    ...from,
    prepare: () => Promise.resolve('tariff'),
    for: (order) =>
      reader(
        from.for(
          order && {
            ...order,
            allowed: async () => {
              await order.allowed?.()
              return false
            },
          },
        ),
      ),
  })
  accounts.set(source, reader(account))
  collecting.add(source)
  return source
}

export function cloudKeywordSource(
  raw: unknown,
  origin: string,
  epoch: string,
  send?: Transport,
): KeywordSource {
  const { rates, account } = cloudSupplier(raw, origin, epoch)
  const source = Object.freeze({ rates })
  accounts.set(source, hostedKeywordAccount(account, send))
  return source
}

export function keywordAccount(source: KeywordSource, order?: Order) {
  const account = accounts.get(source)
  return order ? account?.for(order) : account
}

export async function recoverKeywords(
  send: Transport,
  request: Pick<ReturnType<typeof prepareKeywordData>, 'tags' | 'metrics' | 'matchesReceipt'>,
  sentAt: number,
): Promise<KeywordDataBatch | null> {
  const { tags: subjects, metrics, matchesReceipt } = request
  const tags = [...new Set(subjects.map((row) => row.tag))]
  const path = (metrics ? products.metrics : products.serp).path
  const receipts = await findReceipts(send, path, tags, sentAt)
  if (!receipts) return null
  for (const { status, tag, metadata } of receipts) {
    if (!matchesReceipt(tag, metadata)) return null
    const complete = ['20000', '40102', '40106'].includes(status)
    if (!complete && (metrics || !['20100', '40601', '40602'].includes(status))) return null
  }
  const byTag = new Map(receipts.map((row) => [row.tag, row]))
  // Count each task once, even when one Labs invoice covers the entire keyword list.
  const total = receipts.reduce((sum, row) => sum + units(row.costUsd), 0n)
  return {
    costUsd: DecimalAmount.parse(decimal(total)),
    items: subjects.map(({ id, tag }) => {
      const row = byTag.get(tag)
      if (!row) throw new Error('Missing keyword receipt')
      return {
        id,
        // A Labs Live receipt proves cost, but contains no deliverable observation.
        state: metrics ? 'failed' : 'pending',
        ticket: { id, tag, taskId: row.id, costUsd: row.costUsd },
      }
    }),
  }
}
