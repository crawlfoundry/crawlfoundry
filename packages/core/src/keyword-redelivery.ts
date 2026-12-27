import { isDeepStrictEqual } from 'node:util'
import { KeywordDelivery } from '@crawlfoundry/contracts/keyword-orders'
import { keywordWork, type Database } from '@crawlfoundry/database'
import { units } from './amount.ts'
import { batch, rateScope } from './keyword-quote.ts'
import { observations, proof } from './keyword-receipt.ts'
import { checkedSource, unproven, type KeywordSource } from './keyword-worker.ts'
import { keywordAccount } from './providers/dataforseo-keywords.ts'
import { resultRoot } from './providers/dataforseo-products.ts'
import type { KeywordDataOutcome, KeywordDataTicket } from './providers/keyword-data.ts'

function originalTickets(claim: keywordWork.Redelivery, job: KeywordDelivery, source: KeywordSource) {
  const { plan, targets, tags, missing } = claim
  const q = plan.quote
  if (
    q.kind === 'metrics' ||
    q.id !== job.id ||
    q.organizationId !== job.organizationId ||
    q.workspaceId !== job.workspaceId ||
    !isDeepStrictEqual(source.rates.direct, plan.rates.direct) ||
    rateScope(plan.rates) !== plan.scope ||
    plan.scope !== rateScope(source.rates)
  )
    return null
  const request = batch(plan, targets)
  if (!isDeepStrictEqual(request.tags, tags)) return null
  const receipt = proof.parse(claim.receipt)
  const tickets = receipt.tickets.filter((t) => missing.includes(t.id))
  if (tickets.length !== missing.length || new Set(tickets.map((t) => t.taskId)).size !== tickets.length)
    return null
  return { request, tickets, all: receipt.tickets }
}

export async function redeliverBlockedOrder(
  db: Database,
  source: KeywordSource,
  current: () => Promise<boolean>,
  stop?: AbortSignal,
) {
  if (!source.rates.direct || stop?.aborted || keywordAccount(source)?.repeats) return null
  const job = await keywordWork.dueRedelivery(db, rateScope(source.rates), source.rates)
  return job ? redeliverKeywordOrder(db, job, source, current, stop) : null
}

// This one-shot recovery accepts only the original, already-settled
// direct order. No submission transport, balance mutation or paid fallback.
export async function redeliverKeywordOrder(
  db: Database,
  input: KeywordDelivery,
  options: KeywordSource,
  current: () => Promise<boolean>,
  stop?: AbortSignal,
  review = false,
) {
  const job = KeywordDelivery.parse(input)
  const source = checkedSource(options)
  const account = keywordAccount(source)
  if (!account || account.repeats || !source.rates.direct || stop?.aborted || !(await current()))
    return null
  const delivery = keywordWork.redelivery(db, job, rateScope(source.rates), source.rates)
  const claim = await delivery.claim(review)
  if (!claim) return null
  const original = originalTickets(claim, job, source)
  if (!original) return null
  const deadline = AbortSignal.timeout(240000)
  const signal = stop ? AbortSignal.any([deadline, stop]) : deadline
  const valid = async () => !stop?.aborted && source.rates.validUntil > Date.now() && (await current())
  const allowed = async () =>
    !signal.aborted && (await valid()) && (await delivery.allowed(claim.generation)) && !signal.aborted
  const items: KeywordDataOutcome[] = []
  const adjustments: { ticket: KeywordDataTicket; finalUsd: string }[] = []
  let checked = 0
  let confirmed = 0
  const selected = review ? original.all : original.tickets
  for (const ticket of selected) {
    if (signal.aborted) break
    // Each read has a new transport timeout. The lease spans the whole batch.
    const get = account.review(claim.plan.quote.kind, allowed)
    const reply = await original.request.poll(
      (req) => {
        if (req.method !== 'GET' || req.body !== undefined || req.url !== resultRoot + ticket.taskId)
          throw new Error('Unrecognized result request')
        return get(req)
      },
      ticket,
      claim.domain,
      'settled',
    )
    if (reply.costUsd === null) continue
    const amount = units(reply.costUsd)
    const previous = claim.adjusted[ticket.id]
    if (amount > units(ticket.costUsd) || (amount > 0n && previous && units(previous) !== amount))
      continue
    // A lower final cost is separate evidence. A zero-cost GET is never a
    // confirmation of a supplier price or a refund.
    if (amount > 0n) {
      confirmed++
      if (!previous && amount < units(ticket.costUsd))
        adjustments.push({ ticket, finalUsd: reply.costUsd })
    }
    const result = reply.items[0]
    checked++
    if (
      claim.missing.includes(ticket.id) &&
      result?.serp &&
      result.observedAt &&
      (result.state === 'complete' || result.state === 'partial')
    )
      items.push(unproven(result))
  }
  if (!(await valid()) || stop?.aborted) return null
  const tickets = new Map(original.tickets.map((item) => [item.id, item]))
  const readings = observations(claim, claim.sentAt, items).map((row) => ({
    ...row,
    ticket: tickets.get(row.id),
  }))
  const counts = await delivery.save(claim.generation, readings, adjustments)
  if (counts === null || !checked) return null
  return {
    checked,
    saved: counts.saved,
    partial: counts.partial,
    unavailable: claim.missing.length - counts.saved,
    ...(review || counts.adjusted
      ? { adjusted: counts.adjusted, unconfirmed: selected.length - confirmed }
      : {}),
  }
}
