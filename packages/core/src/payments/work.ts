import { createHash } from 'node:crypto'
import { payments, type Database } from '@crawlfoundry/database'
import { ProviderError } from '../fault.ts'
import { logError, logEvent } from '../log.ts'
import { ProviderResponse } from '../providers/provider-http.ts'
import { openAccount, type PaymentProviders } from './account.ts'
import { events, fingerprint } from './events.ts'
import type { Account, PaymentProvider, RefundAnswer } from './provider.ts'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
// About ten hours with the delays of claim_delivery. The daily check goes on. A refund
// goes back to the operator after about an hour, because a customer waits for it. The
// database keeps one whose outcome is unknown.
const lastAttempt = (kind: string) => (kind === 'refund' ? 8 : 16)

type Job = NonNullable<Awaited<ReturnType<typeof payments.claim>>>
// Reads the complete state and books what follows from it. undefined: come back later.
async function book(
  db: Database,
  account: Account,
  provider: PaymentProvider,
  object: string,
): Promise<payments.Outcome | undefined> {
  const state = await provider.read(account, object)
  if (!state) return 'ignored'
  if (state.state === 'processing') return undefined
  const receipts = events(account, state)
  if (!receipts.length) return 'ignored'
  // An already refunded payment must never become spendable between two commits.
  return db.process(async (tx) => {
    const results = []
    for (const receipt of receipts)
      results.push(await payments.post(tx, account.id, receipt, hash(fingerprint(receipt))))
    return results.includes('quarantined')
      ? 'quarantined'
      : results.includes('applied')
        ? 'applied'
        : 'ignored'
  })
}
// answered: the database has noted the answer and decides whether to come back.
async function settle(
  db: Database,
  account: Account,
  provider: PaymentProvider,
  job: Job,
  version: number,
): Promise<payments.Outcome | 'answered' | undefined> {
  if (job.kind !== 'refund') return book(db, account, provider, job.object)
  // The request was taken back or already answered.
  if (!job.refund) return 'ignored'
  const { id: requestId, others, ...rest } = job.refund
  const order = 'order:' + rest.paymentId
  let answer: RefundAnswer | 'other'
  try {
    answer =
      others && (await provider.refunded(account, rest.paymentId, others))
        ? 'other'
        : await provider.refund(account, { requestId, ...rest }, () => payments.sendRefund(db, job))
  } catch (error) {
    // Both adapters return write refusals. A thrown denial is from the prior lookup.
    if (!(error instanceof ProviderResponse) || ![401, 403].includes(error.status)) throw error
    const reason = error.status === 401 ? 'invalid_key' : 'missing_refunds_read'
    await payments.recordRefundAttempt(db, job, version, reason, false)
    return 'answered'
  }
  // The reason for a refusal may be a refund made by hand at the provider. It is booked
  // before the operator can decide again. Polar has no earlier order to revive, so an
  // earlier refund is booked here and uses up the amount on hold for this request.
  if (answer === 'refused' || (answer === 'other' && account.provider === 'polar'))
    await book(db, account, provider, order)
  if (answer === 'created' || answer === 'invalid_key' || answer === 'missing_refunds_write')
    await payments.recordRefundAttempt(db, job, version, answer, true)
  else await payments.answerRefund(db, job, answer)
  if (answer === 'skipped') throw new ProviderError('unavailable')
  // Polar keeps no rounds, so its request ends here. At Stripe it already has.
  if (answer === 'refused') return 'failed'
  return answer === 'found' || answer === 'created' ? book(db, account, provider, order) : 'answered'
}

// Works off every due message once. Webhook, return and daily check all end here,
// so none of them is needed for a payment to arrive.
export async function runPayments(
  db: Database,
  key: Buffer,
  providers: PaymentProviders,
  signal?: AbortSignal,
) {
  const rows = await payments.runtime(db)
  if (!rows.length) return false
  while (!signal?.aborted) {
    const job = await payments.claim(db)
    if (!job) break
    const fields = { jobId: job.id, attempt: job.attempts }
    const last = job.attempts >= lastAttempt(job.kind)
    try {
      const row = rows.find((r) => r.id === job.accountId)
      const provider = row && providers[row.provider]
      const outcome =
        row && provider ? await settle(db, openAccount(key, row), provider, job, row.version) : undefined
      if (outcome === 'answered') continue
      if (outcome) await payments.finish(db, job.id, outcome)
      else if (last) await payments.finish(db, job.id, 'ignored')
      if (outcome === 'quarantined') logEvent('warn', 'payments.review', fields)
    } catch (error) {
      if (error instanceof ProviderError && !last) {
        logEvent('warn', 'payments.retry', fields)
        continue
      }
      logError('payments.failed', error, fields)
      // A defect of one message must not keep the others waiting.
      if (last) await payments.finish(db, job.id, 'failed')
    }
  }
  return true
}
