import { isDeepStrictEqual } from 'node:util'
import { KeywordDelivery, RateCard, type KeywordFailure } from '@crawlfoundry/contracts/keyword-orders'
import { listed } from '@crawlfoundry/contracts/keywords'
import { keywordWork as work, marketOrders, type Database } from '@crawlfoundry/database'
import type { Transport } from './providers/provider-http.ts'
import type { KeywordDataBatch, KeywordDataOutcome } from './providers/keyword-data.ts'
import { decimal, units } from './amount.ts'
import { Unbought } from './fault.ts'
import { logEvent } from './log.ts'
import { keywordAccount, recoverKeywords } from './providers/dataforseo-keywords.ts'
import { unbilledFault } from './providers/dataforseo-protocol.ts'
import { cloudBinding, isCloudCard } from './cloud-metrics.ts'
import { cloudReview } from './cloud-review.ts'
import { batch, orderedUsd, rateScope, validatePlan } from './keyword-quote.ts'
import { resume, update } from './keyword-receipt.ts'
import { recheckFor } from './keyword-recheck.ts'
import { connectOrder } from './connect-worker.ts'
import { liveConnectSource, type ConnectClient } from './connect.ts'
import { reportOutage } from './operator-notice.ts'
import { purchasing, type Purchase } from './purchase-stop.ts'

type DirectSource = {
  rates: RateCard
  connect?: never
  simulate?: Transport
  lookup?: (tags: readonly string[], signal: AbortSignal) => Promise<string | null>
}
export type KeywordSource = DirectSource | { rates: RateCard; connect: ConnectClient }

export function checkedSource(options: KeywordSource): KeywordSource {
  const rates = RateCard.parse(options.rates)
  if (!rates.simulated) {
    if (isCloudCard(options.rates) && keywordAccount(options)) return options
    if (options.connect && liveConnectSource(options.connect, rates)) return options
    if (!rates.direct || rates.channel !== 'selfhost' || !keywordAccount(options))
      throw new Error('Live keyword orders are disabled')
    return options
  }
  if (
    rates.direct ||
    (!options.connect && !options.simulate) ||
    !!rates.connectTest !== !!options.connect ||
    (options.connect &&
      (!options.connect.simulated ||
        !isDeepStrictEqual(rates, options.connect.rates) ||
        rates.channel !== 'connect'))
  )
    throw new Error('Missing or inconsistent test pairing')
  return { ...options, rates }
}

async function bounded<T>(signal: AbortSignal, run: () => Promise<T>) {
  signal.throwIfAborted()
  const expired = Promise.withResolvers<never>()
  const cancel = () => expired.reject(new Error('Keyword transport interrupted'))
  signal.addEventListener('abort', cancel, { once: true })
  try {
    return await Promise.race([run(), expired.promise])
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

async function lookup(
  claim: work.Claim,
  provider: DirectSource,
  send: Transport,
  signal: AbortSignal,
  prior: KeywordDataBatch | null,
  repeats = false,
) {
  if (!claim.tags || !claim.sentAt || signal.aborted) return prior
  const request = batch(claim.plan, claim.targets)
  if (!isDeepStrictEqual(request.tags, claim.tags)) return prior
  // A read-only upstream lookup may prove acceptance by the original tags.
  // Never send the search terms again or replace an already verified ticket.
  try {
    const read = provider.lookup
    let receipt: KeywordDataBatch | null
    if (read) {
      const raw = await bounded(signal, () => read([...new Set(request.tags.map((x) => x.tag))], signal))
      if (!raw) return prior
      receipt = request.recover(raw)
    } else {
      // Through Connect the same request returns its first result, also the
      // rows that a receipt alone cannot bring back.
      receipt = repeats ? await request.submit(send) : await recoverKeywords(send, request, claim.sentAt)
    }
    if (receipt?.costUsd == null) return prior
    for (const observed of prior?.items ?? []) {
      if (!observed.ticket) continue
      const i = receipt.items.findIndex((item) => item.id === observed.id)
      const current = receipt.items[i]
      if (
        !current?.ticket ||
        current.ticket.tag !== observed.ticket.tag ||
        current.ticket.taskId !== observed.ticket.taskId ||
        units(current.ticket.costUsd) !== units(observed.ticket.costUsd)
      )
        return prior
      current.ticket = observed.ticket
      if (observed.state !== 'acceptance_unknown') receipt.items[i] = observed
    }
    return receipt
  } catch {
    return prior
  }
}

// Status reads per check: five at a time, at most ten rounds within a time
// budget well inside the 45 s request signal. A batch of 50 keywords is read
// completely in one check instead of one fifth per minute.
const pollSlots = 5
const pollRounds = 10
const pollBudgetMs = 25000

// The supplier aims to finish a ranking check within 45 minutes. When others of the
// order arrived, a straggler gets an hour. An order without any result gets three,
// because then the supplier's queue itself is late.
function overdue(items: readonly KeywordDataOutcome[], age: number) {
  const arrived = items.some((item) => ['complete', 'partial', 'empty'].includes(item.state))
  return age >= (arrived ? 3600000 : 3 * 3600000)
}

async function poll(
  db: Database,
  job: KeywordDelivery,
  claim: work.Claim,
  send: Transport,
  reply: KeywordDataBatch,
  signal: AbortSignal,
) {
  const request = batch(claim.plan, claim.targets)
  if (!isDeepStrictEqual(request.tags, claim.tags)) throw new Error('Inconsistent keyword dispatch')
  const pending = reply.items.flatMap((item, i) =>
    item.state === 'pending' && item.ticket ? [{ i, ticket: item.ticket }] : [],
  )
  // Limit concurrent status reads and rotate a large batch through the
  // available slots. A GET never adds a second copy of the purchase cost.
  if (!pending.length) return
  let changed = false
  // Read in this check, but still without a usable result.
  const open: number[] = []
  const perCheck = pollSlots * pollRounds
  const offset = ((claim.checks - 1) * perCheck) % pending.length
  const next = [...pending.slice(offset), ...pending.slice(0, offset)].slice(0, perCheck)
  if (!(await work.canPoll(db, job, claim.generation))) return
  const until = Date.now() + pollBudgetMs
  for (let at = 0; at < next.length && Date.now() < until && !signal.aborted; at += pollSlots)
    await Promise.all(next.slice(at, at + pollSlots).map(read))
  // One missing result must not hold back all others of the order. Only an answer of
  // the supplier ends a keyword, an own outage never does. Its ticket stays as proof.
  if (open.length && overdue(reply.items, claim.now - (claim.sentAt ?? claim.now))) {
    for (const i of open) {
      const { id, ticket } = reply.items[i] ?? {}
      if (id && ticket) reply.items[i] = { id, ticket, state: 'failed' }
    }
    logEvent('warn', 'keyword.overdue', { count: open.length })
  }
  async function read({ i, ticket }: (typeof next)[number]) {
    const fetched = await request.poll(send, ticket, claim.domain)
    const result = fetched.items[0]
    // A provider can report a partial amount while pages are still queued.
    // Keep the accepted ticket as the ceiling until a final result arrives.
    if (!result) return
    if (result.state === 'pending' || fetched.costUsd === null) {
      // Pending without a cost means that no answer came at all.
      if (result.state !== 'pending' || fetched.costUsd !== null) open.push(i)
      return
    }
    // Zero is also the cost of a free GET and an equal amount echoes the POST.
    // A lower amount is the settled cost of the pages actually crawled
    // (DataForSEO refunds unused pages of a deep search): it becomes the
    // actual cost of the ticket. A higher receipt stays open for review.
    const paid = units(ticket.costUsd)
    const settled = units(fetched.costUsd)
    if (settled > paid) return
    const refunded = result.state !== 'failed' && settled > 0n && settled < paid
    reply.items[i] = refunded
      ? { ...result, ticket: { ...ticket, costUsd: fetched.costUsd } }
      : unproven(result)
    if (refunded) changed = true
  }
  // The actual cost of the order: one amount per provider task.
  if (changed && reply.costUsd !== null) {
    const tasks = new Map(
      reply.items.flatMap((item) => (item.ticket ? [[item.ticket.taskId, item.ticket.costUsd]] : [])),
    )
    reply.costUsd = decimal([...tasks.values()].reduce((sum, cost) => sum + units(cost), 0n))
  }
}

// An ended result list without the lower settled cost proves only the
// organic positions it lists, like any shorter list.
export function unproven(item: KeywordDataOutcome): KeywordDataOutcome {
  if (!item.serp?.ended) return item
  const serp = { ...item.serp, depth: listed(item.serp) }
  delete serp.ended
  return { ...item, state: 'partial', serp }
}

// Cloud and installation credentials cannot be exchanged, including during
// reconciliation. A new tariff of the same account may only read receipts.
function matchesSource(job: KeywordDelivery, { plan }: work.Claim, rates: RateCard) {
  const q = plan.quote
  if (plan.scope !== rateScope(rates)) return false
  if (rates.simulated || rates.connectTest) return true
  if (
    rateScope(plan.rates) !== plan.scope ||
    q.channel !== rates.channel ||
    plan.rates.channel !== rates.channel ||
    q.simulated ||
    plan.rates.simulated
  )
    return false
  if (isCloudCard(rates))
    return !plan.rates.direct && !plan.rates.connectTest && q.externalUsd === null && q.maximumCents > 0
  const { direct } = rates
  return (
    !!direct &&
    direct.organizationId === job.organizationId &&
    direct.workspaceId === job.workspaceId &&
    isDeepStrictEqual(plan.rates.direct, direct)
  )
}

export function processKeywordOrder(
  db: Database,
  input: KeywordDelivery,
  source?: KeywordSource,
  stop?: AbortSignal,
) {
  return purchasing(db, (purchase) => runOrder(db, input, purchase, source, stop))
}
async function runOrder(
  db: Database,
  input: KeywordDelivery,
  purchase: Purchase,
  source?: KeywordSource,
  stop?: AbortSignal,
) {
  const job = KeywordDelivery.parse(input)
  const provider = source ? checkedSource(source) : undefined
  if (
    provider &&
    (isCloudCard(provider.rates) || db.serviceMode === 'cloud') &&
    !cloudBinding(provider.rates, db)
  )
    throw new Error('Keyword source does not match installation')
  const claim = await work.claim(db, job, provider?.rates)
  if (!claim) return null
  const { generation, plan, targets, now, allowed } = claim
  const q = plan.quote
  if (q.id !== job.id || q.organizationId !== job.organizationId || q.workspaceId !== job.workspaceId)
    throw new Error('Inconsistent keyword order')
  const signal = stop ? AbortSignal.any([stop, AbortSignal.timeout(45000)]) : AbortSignal.timeout(45000)
  // The purchase gets its own time, however long the account check waited:
  // 45 + 40 = 85 seconds, below the lease of 90.
  let limit = signal
  const save = (value: KeywordDataBatch | null, at = claim.sentAt) =>
    work.save(
      db,
      job,
      generation,
      update(claim, at, value),
      undefined,
      allowed ? undefined : 'revoked',
      recheckFor(plan),
    )
  if (
    provider?.connect &&
    plan.rates.connectTest &&
    plan.scope === rateScope(provider.rates) &&
    claim.sentAt !== null
  )
    return connectOrder(db, job, claim, provider.connect, signal)
  // Ends an order that was never sent. Nothing was bought.
  const end = (reason: KeywordFailure) =>
    work.save(db, job, generation, update(claim, null, null), undefined, reason)
  const unsent = claim.sentAt === null
  if (!provider || !matchesSource(job, claim, provider.rates)) return unsent ? end('tariff') : save(null)
  if (!allowed) {
    if (unsent) return end('revoked')
    if (isCloudCard(provider.rates)) {
      const receipt = await cloudReview(db, job, claim, provider, signal)
      if (receipt) {
        const result = update(claim, claim.sentAt, receipt)
        if (result.action === 'ready')
          return work.save(
            db,
            job,
            generation,
            { ...result, action: 'blocked', readings: [] },
            undefined,
            'revoked',
          )
      }
    }
    return save(null)
  }
  if (claim.sentAt !== null && now >= claim.sentAt + 86400000) return save(resume(claim))
  const account = keywordAccount(provider, {
    operation: job.id,
    product: q.kind === 'metrics' ? 'keywordMetrics' : 'organic',
    closes: true,
  })
  // The batch reports every failed request as an open one. This keeps the difference.
  let unbought = false
  const watched =
    (send: Transport): Transport =>
    (input) =>
      send(input).catch((error: unknown) => {
        unbought = error instanceof Unbought
        throw error
      })
  // Crawl Foundry refused the request and closed the order. Here it ends for free too.
  const release = async () =>
    unbought && (await marketOrders.unbought(db, job.id, generation)) ? ('blocked' as const) : null
  // An order on the operator's own account waits for its turn as long as that
  // account is approved. The price it was approved with cannot change meanwhile.
  const patient = !!plan.rates.direct
  const purchaseWindow = (at: number) =>
    at < provider.rates.validUntil &&
    (patient || (at < q.expiresAt && Math.floor(at / 86400000) === Math.floor(q.createdAt / 86400000)))
  const authorize = async () =>
    !limit.aborted &&
    (claim.sentAt !== null || purchaseWindow(Date.now())) &&
    (await work.canPoll(db, job, generation))
  const reviewDispatched = async (sentAt: number) => {
    if (provider.connect || plan.rates.connectTest) return save(null)
    const read = provider.simulate ?? account?.review(q.kind, authorize)
    if (!read) return save(null)
    const send = watched((input) => bounded(signal, () => read(input)))
    let reply = resume(claim)
    if (
      reply?.costUsd == null &&
      (account || provider.lookup) &&
      (await work.canPoll(db, job, generation))
    ) {
      reply = await lookup(claim, provider, send, signal, reply, account?.repeats)
      const released = await release()
      if (released) return released
    }
    if (reply && !signal.aborted && now < sentAt + 86400000)
      await poll(db, job, claim, send, reply, signal)
    return save(reply)
  }
  if (claim.sentAt !== null) return reviewDispatched(claim.sentAt)
  const submitOrder = async () => {
    const wait = async () => {
      // A restart is no reason to close an order. Its price stays approved until it expires.
      if (!patient && !stop?.aborted && !purchase.stop.aborted) return end('busy')
      await work.requeue(db, job, generation)
      return null
    }
    if (signal.aborted) return wait()
    if (!purchaseWindow(now)) return end('expired')
    if (!isDeepStrictEqual(plan.rates, provider.rates)) return end('tariff')
    const measured = new Map(
      q.items.flatMap(({ id, measuredAt, fetchedAt }) =>
        measuredAt === null ? [] : [[id, { at: measuredAt, fetchedAt }] as const],
      ),
    )
    // The claim checks what changed since. This reconstructs the frozen quote from the live
    // identity of the keywords and their tracking flag.
    try {
      validatePlan(plan, provider.rates, targets, measured, patient ? q.createdAt : now)
    } catch {
      return end('revoked')
    }
    if (provider.connect) {
      if (!purchase.leave()) return wait()
      return connectOrder(db, job, claim, provider.connect, signal)
    }
    const request = batch(plan, targets)
    let submit: Transport | null | undefined = provider.simulate
    if (account) {
      if (!isCloudCard(provider.rates) && !q.externalUsd) return end('tariff')
      // Without the possible second measurement, which reserves its own amount.
      const maximum = orderedUsd(plan)
      const checked = await bounded(signal, () =>
        account.prepare(
          q.kind,
          maximum,
          authorize,
          () => Promise.resolve(!signal.aborted && purchaseWindow(Date.now())),
          AbortSignal.any([signal, purchase.stop]),
        ),
      ).catch(() => 'busy' as const)
      // Our own time or speed limit says nothing about the supplier.
      const slow = signal.aborted || account.limited()
      if (checked !== 'busy' || account.limited()) await marketOrders.supplierUp(db)
      if (!purchaseWindow(Date.now())) return end('expired')
      if (checked === 'busy') {
        if (!slow && patient) await reportOutage(db, job.id)
        return wait()
      }
      if (typeof checked !== 'function') return end(checked)
      if (signal.aborted) return wait()
      submit = checked
    }
    if (!submit) return end('tariff')
    // From here on the order counts as sent. It is bought and stored even if the service stops.
    if (!purchase.leave()) return wait()
    const sentAt = await work.dispatch(db, job, generation, provider.rates, request.tags)
    if (!sentAt) return end('revoked')
    if (account && !purchaseWindow(sentAt)) return save(null, sentAt)
    limit = AbortSignal.timeout(40000)
    let unbilled = false
    const response = await request.submit(
      watched(async (input) => {
        const raw = await bounded(limit, () => submit(input))
        unbilled = unbilledFault(raw)
        return raw
      }),
    )
    const released = await release()
    if (released) return released
    // The supplier failed and stated a cost of zero, so another try is not a second purchase.
    if (unbilled && patient && (await work.retry(db, job, generation))) return null
    return save(response, sentAt)
  }
  return submitOrder()
}

export async function resumeKeywordOrders(db: Database, source?: KeywordSource, stop?: AbortSignal) {
  for (const job of await work.due(db, source?.rates)) {
    if (stop?.aborted) return
    await processKeywordOrder(db, job, source, stop)
  }
}

// One installation account serves several workspaces. Every due order runs
// with the source of its own workspace, never with another workspace grant.
export async function resumeAccountOrders(
  db: Database,
  sources: KeywordSource[],
  resolve: (job: KeywordDelivery) => Promise<KeywordSource | undefined>,
  stop?: AbortSignal,
) {
  // Even an installation without a profile must settle expired orders.
  if (!sources.length) return resumeKeywordOrders(db, undefined, stop)
  const seen = new Set<string>()
  for (const source of sources) {
    for (const job of await work.due(db, source.rates)) {
      if (stop?.aborted) return
      if (seen.has(job.id)) continue
      seen.add(job.id)
      await processKeywordOrder(db, job, await resolve(job), stop)
    }
  }
}
