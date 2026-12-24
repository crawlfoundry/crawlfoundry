import { keywordReconciliation, type Database } from '@crawlfoundry/database'
import type { KeywordSource } from './keyword-worker.ts'
import { rateScope } from './keyword-quote.ts'
import { products } from './providers/dataforseo-products.ts'
import { keywordAccount } from './providers/dataforseo-keywords.ts'
import { findReceipts } from './providers/dataforseo-lookup.ts'
import { reconcileReleasedCloudMetrics } from './cloud-review.ts'

// Accounting survives logout and restore. Do not fetch a SERP, rebuild the
// purchase, or pass supplier metadata (which may contain terms) into storage.
export async function reconcileKeywordReceipt(db: Database, source: KeywordSource, stop?: AbortSignal) {
  if (db.serviceMode === 'cloud' || source.rates.channel === 'cloud')
    return reconcileReleasedCloudMetrics(db, source, stop)
  const account = keywordAccount(source)
  // Crawl Foundry books its orders itself when they end.
  if (!account || account.repeats || stop?.aborted) return false
  const review = keywordReconciliation.keywordReview(db, rateScope(source.rates), source.rates)
  const claim = await review.next()
  if (!claim || stop?.aborted) return false
  const send = account.review(claim.kind, async () => (await review.allowed(claim)) && !stop?.aborted)
  const path = products[claim.kind].path
  const receipts = await findReceipts(send, path, claim.tags, claim.sentAt, 'settlement')
  if (!receipts || stop?.aborted) return false
  return review.apply(
    claim,
    receipts.map(({ id, tag, status, costUsd }) => ({ id, tag, status, costUsd })),
  )
}
