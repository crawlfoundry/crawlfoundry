import { isDeepStrictEqual } from 'node:util'
import { KeywordDelivery, RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { keywordWork as work, type Database } from '@crawlfoundry/database'
import type { Transport } from './providers/provider-http.ts'
import type { KeywordDataBatch, KeywordDataOutcome } from './providers/keyword-data.ts'
import { decimal, units } from './amount.ts'
import { keywordAccount, recoverKeywords } from './providers/dataforseo-keywords.ts'
import { cloudBinding, isCloudCard } from './cloud-metrics.ts'
import { cloudReview } from './cloud-review.ts'
import { batch, basis, pricedUnits, rateScope, validatePlan } from './keyword-quote.ts'
import { resume, update } from './keyword-receipt.ts'
import { connectOrder } from './connect-worker.ts'
import { liveConnectSource, type ConnectClient } from './connect.ts'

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
      receipt = await recoverKeywords(send, request, claim.sentAt)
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
  const perCheck = pollSlots * pollRounds
  const offset = ((claim.checks - 1) * perCheck) % pending.length
  const next = [...pending.slice(offset), ...pending.slice(0, offset)].slice(0, perCheck)
  if (!(await work.canPoll(db, job, claim.generation))) return
  const until = Date.now() + pollBudgetMs
  for (let at = 0; at < next.length && Date.now() < until && !signal.aborted; at += pollSlots)
    await Promise.all(next.slice(at, at + pollSlots).map(read))
  async function read({ i, ticket }: (typeof next)[number]) {
    const fetched = await request.poll(send, ticket, claim.domain)
    const result = fetched.items[0]
    // A provider can report a partial amount while pages are still queued.
    // Keep the accepted ticket as the ceiling until a final result arrives.
    if (!result || result.state === 'pending' || fetched.costUsd === null) return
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
  const serp = { ...item.serp, depth: item.serp.results.length }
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
    return (
      q.kind === 'metrics' &&
      !plan.rates.direct &&
      !plan.rates.connectTest &&
      q.externalUsd === null &&
      q.maximumCents > 0
    )
  const { direct } = rates
  return (
    !!direct &&
    direct.organizationId === job.organizationId &&
    direct.workspaceId === job.workspaceId &&
    isDeepStrictEqual(plan.rates.direct, direct)
  )
}

export async function processKeywordOrder(
  db: Database,
  input: KeywordDelivery,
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
  const save = (value: KeywordDataBatch | null, at = claim.sentAt) =>
    work.save(db, job, generation, update(claim, at, value))
  if (
    provider?.connect &&
    plan.rates.connectTest &&
    plan.scope === rateScope(provider.rates) &&
    claim.sentAt !== null
  )
    return connectOrder(db, job, claim, provider.connect, signal)
  if (!provider || !matchesSource(job, claim, provider.rates)) return save(null)
  if (!allowed) {
    if (claim.sentAt !== null && isCloudCard(provider.rates)) {
      const receipt = await cloudReview(db, job, claim, provider, signal)
      if (receipt) {
        const result = update(claim, claim.sentAt, receipt)
        if (result.action === 'ready')
          return work.save(db, job, generation, { ...result, action: 'blocked', readings: [] })
      }
    }
    return save(null)
  }
  if (claim.sentAt !== null && now >= claim.sentAt + 86400000) return save(resume(claim))
  const purchaseWindow = (at: number) =>
    at < Math.min(q.expiresAt, provider.rates.validUntil) &&
    Math.floor(at / 86400000) === Math.floor(q.createdAt / 86400000)
  const account = keywordAccount(provider)
  const authorize = async () =>
    !signal.aborted &&
    (claim.sentAt !== null || purchaseWindow(Date.now())) &&
    (await work.canPoll(db, job, generation))
  const reviewDispatched = async (sentAt: number) => {
    if (provider.connect || plan.rates.connectTest) return save(null)
    const read = provider.simulate ?? account?.review(q.kind, authorize)
    if (!read) return save(null)
    const send: Transport = (input) => bounded(signal, () => read(input))
    let reply = resume(claim)
    if (
      reply?.costUsd == null &&
      (account || provider.lookup) &&
      (await work.canPoll(db, job, generation))
    ) {
      reply = await lookup(claim, provider, send, signal, reply)
    }
    if (reply && !signal.aborted && now < sentAt + 86400000)
      await poll(db, job, claim, send, reply, signal)
    return save(reply)
  }
  if (claim.sentAt !== null) return reviewDispatched(claim.sentAt)
  const submitOrder = async () => {
    if (signal.aborted || now >= q.expiresAt || !isDeepStrictEqual(plan.rates, provider.rates))
      return save(null)
    const measured = new Map(
      q.items.flatMap((item) => (item.measuredAt === null ? [] : [[item.id, item.measuredAt] as const])),
    )
    // The claim checks current versions and permits only completed, independent
    // deliveries to advance them. Reconstruct the frozen quote with its original
    // revisions while checking the live keyword identity and tracking flag.
    const approved = new Map(q.items.map((item) => [item.id, item.version]))
    const quoted = targets.map((term) => ({ ...term, version: approved.get(term.id) ?? term.version }))
    try {
      validatePlan(plan, provider.rates, quoted, measured, now)
    } catch {
      return save(null)
    }
    if (provider.connect) return connectOrder(db, job, claim, provider.connect, signal)
    const request = batch(plan, targets)
    let submit: Transport | null | undefined = provider.simulate
    if (account) {
      const maximum = isCloudCard(provider.rates)
        ? basis(provider.rates, q.kind, q.depth, pricedUnits(q.items).length).purchase.total
        : q.externalUsd
      if (!maximum || !purchaseWindow(now) || !purchaseWindow(Date.now())) return save(null)
      submit = await bounded(signal, () =>
        account.prepare(q.kind, maximum, authorize, () =>
          Promise.resolve(!signal.aborted && purchaseWindow(Date.now())),
        ),
      )
        .then((value) => (typeof value === 'function' ? value : null))
        .catch(() => null)
      if (signal.aborted || !purchaseWindow(Date.now())) return save(null)
    }
    if (!submit) return save(null)
    const sentAt = await work.dispatch(db, job, generation, provider.rates, request.tags)
    if (!sentAt) return save(null)
    if (account && !purchaseWindow(sentAt)) return save(null, sentAt)
    const response = await request.submit((input) => bounded(signal, () => submit(input)))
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
