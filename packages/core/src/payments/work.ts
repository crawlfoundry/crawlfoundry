import { createHash } from 'node:crypto'
import { payments, type Database } from '@crawlfoundry/database'
import { ProviderError } from '../fault.ts'
import { logError, logEvent } from '../log.ts'
import { openAccount, type PaymentProviders } from './account.ts'
import { events, fingerprint } from './events.ts'
import type { Account, PaymentProvider } from './provider.ts'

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
  const results = []
  for (const receipt of events(account, state))
    results.push(await payments.post(db, account.id, receipt, hash(fingerprint(receipt))))
  return results.includes('quarantined')
    ? 'quarantined'
    : results.includes('applied')
      ? 'applied'
      : 'ignored'
}
// answered: the database has noted the answer and decides whether to come back.
async function settle(
  db: Database,
  account: Account,
  provider: PaymentProvider,
  job: Job,
): Promise<payments.Outcome | 'answered' | undefined> {
  if (job.kind !== 'refund') return book(db, account, provider, job.object)
  // The request was taken back or already answered.
  if (!job.refund) return 'ignored'
  const { id: requestId, others, ...rest } = job.refund
  const order = 'order:' + rest.paymentId
  if (others && (await provider.refunded(account, rest.paymentId, others))) {
    await payments.answerRefund(db, job, 'other')
    return 'answered'
  }
  const answer = await provider.refund(account, { requestId, ...rest }, () =>
    payments.sendRefund(db, job),
  )
  // The reason for a refusal may be a refund made by hand at the provider. It is booked
  // before the operator can decide again.
  if (answer === 'refused') await book(db, account, provider, order)
  await payments.answerRefund(db, job, answer)
  if (answer === 'skipped') throw new ProviderError('unavailable')
  return answer === 'found' ? book(db, account, provider, order) : 'answered'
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
        row && provider ? await settle(db, openAccount(key, row), provider, job) : undefined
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
