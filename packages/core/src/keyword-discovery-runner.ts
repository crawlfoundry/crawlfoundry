import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import {
  runLimits,
  type ExpansionGroup,
  type Rejections,
} from '@crawlfoundry/contracts/keyword-discovery'
import { keywordDiscovery as store, suggestions, type Database, type Tx } from '@crawlfoundry/database'
import { decimal, eurOfCents, eurOfUsd, units } from './amount.ts'
import { apiRoot, products, reviewsResultRoot } from './providers/dataforseo-products.ts'
import { dataAccount, refusalOf } from './providers/dataforseo-client.ts'
import {
  discoveryOrder,
  discoveryReceipt,
  maximumUsd,
  read,
  readLater,
  type DiscoveryReading,
  type PaidRequest,
} from './providers/dataforseo-discovery.ts'
import { asksMarket } from './providers/dataforseo-orders.ts'
import type { MarketSupplier } from './providers/market-supplier.ts'
import type { DataForSeoProfile, ProviderScope } from './provider-settings.ts'
import { connectedQuestion, questionPlan, type QuestionResult } from './discovery-questions.ts'
import { askFanout } from './keyword-discovery-fanout.ts'
import { expansions, fold, type Found } from './keyword-discovery-text.ts'
import {
  cacheDays,
  cacheKey,
  collectedSources,
  lookupSuggestions,
  suggestionsFor,
} from './keyword-discovery-sources.ts'
import { metricInput } from './keyword-discovery-enrich.ts'
import { saveFound, storeDiscoveryRows } from './keyword-discovery-rows.ts'
import { discoverySupplier } from './keyword-discovery-grant.ts'
import { suggestionGap, type DiscoveryDeps } from './keyword-discovery.ts'
import { suggestionTransport } from './suggestions.ts'
import { logError, logEvent } from './log.ts'
import { ideasFit } from './supplier-ideas.ts'
import { storeBought } from './data-storage.ts'
import { supplierPurchase } from './supplier-runner.ts'
import { purchasing, untilStop, type Purchase } from './purchase-stop.ts'
import { LeaseLost } from './lease-lost.ts'

const day = 86400000
const maxLookupsPerTask = 400
// The worker waits at most this long for the shared Google pace per lookup.
const lookupPatience = 30000
// SQL ends an order 30 minutes after its start and refuses later answers. The
// last request leaves early enough to be stored.
const orderPatience = 25 * 60000
// A purchase can appear in the free listing a moment after its answer.
const receiptDelays = [2000, 6000]
// Consecutive refusals of single terms. More than that is no longer about terms.
const refusalPatience = 10
// Consecutive requests the account check held back, for example without a balance.
const checkPatience = 5
// Requests without a research that are on their way at the same time. The supplier takes
// seconds for one of them, and the first request leaves alone to check the account once.
const marketLanes = 4
// Waits between free looks at an order the supplier has taken, usually done within a minute.
const laterDelays = [10000, 10000, 15000, 20000]

// How long one free account check covers the next requests of an order. The
// supplier allows six checks a minute, an order can hold two hundred requests.
const checkValid = 60000

// Product names in log lines are lower case, see log-record.ts.
const productName = (request: PaidRequest) =>
  request.product.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())
function logUnread(
  event: 'discovery.refused' | 'discovery.unreadable',
  request: PaidRequest,
  { problem, code }: Extract<DiscoveryReading, { ok: false }>,
) {
  logEvent('warn', event, {
    kind: productName(request) + (problem ? '.' + problem : ''),
    ...(code !== undefined && { code: String(code) }),
  })
}

// Starts each work after the one before has ended, however it ended.
function oneByOne() {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(work: () => Promise<T>) => {
    const mine = last.then(work)
    last = mine.catch(() => undefined)
    return mine
  }
}

// Stable, opaque tag of one supplier request or AI reservation in an order.
function requestId(order: string, index: number) {
  const h = createHash('sha256')
    .update(order + ':' + index)
    .digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export type RunnerDeps = Omit<DiscoveryDeps, 'channel'> & {
  collectOnly?: boolean
  aiOnly?: boolean
  supplier: (scope: ProviderScope) => MarketSupplier | undefined
  // The account before a change of the source. It finishes started research.
  former?: () => DataForSeoProfile | undefined
  // Waits between free receipt lookups, in milliseconds. Tests shorten them.
  receiptDelays?: readonly number[]
  laterDelays?: readonly number[]
}

type Lease = {
  id: string
  task: store.Claimed
  run: store.RunRow
  // Runs inside the lease. A lost lease throws LeaseLost and stops all work.
  inLease: <T>(work: (tx: Tx) => Promise<T>) => Promise<T>
  // Writes the durable intent of one paid part right before it leaves.
  intent: (step: number, part: number, maximumEur: string) => Promise<boolean>
  // Steps that already have an intent from any generation. They never leave again.
  sent: Set<number>
  // Set when the module was switched off or the person lost write access.
  flags: { revoked: boolean; limited: boolean }
  purchase: Purchase
}
// What a purchase needs of its research. Other market data belongs to none and names it itself.
type Search = Pick<store.RunRow, 'market' | 'language'>
type Buying = Omit<Lease, 'run'> & { run: Search | store.RunRow }
// Of the website, to recognize its own places on a result page.
const Owned = z.object({ domain: z.string().optional() })
const Named = z.object({ market: z.string(), language: z.enum(['de', 'en', 'fr', 'es']) })

type Approved = NonNullable<ReturnType<typeof discoverySupplier>>
// One request of an order and the account that sends it.
type Sending = { account: NonNullable<ReturnType<typeof dataAccount>>; index: number }
// What a request delivered.
type Delivery = Pick<Extract<DiscoveryReading, { ok: true }>, 'rows' | 'bought'>
type Sent = {
  order: ReturnType<typeof discoveryOrder>
  sentAt: number
  // Whether any answer came back, readable or not.
  arrived: boolean
  reading: DiscoveryReading
}

// The web server claims AI tasks and the market worker claims the rest. Each transaction binds the claimed
// lease, so RLS confines writes to the task's workspace. A paid request
// leaves only after its intent is committed. A takeover never repeats a step
// with an intent: without a receipt it stays unresolved.
export function discoveryRunner(db: Database, deps: RunnerDeps) {
  // Takes one task: the wanted one, or the next in fair order. Returns false
  // when nothing is due.
  const transaction = deps.aiOnly ? db.entry : db.process
  const step = (wanted: string | null = null) => purchasing(db, (purchase) => next(wanted, purchase))
  async function next(wanted: string | null, purchase: Purchase): Promise<boolean> {
    const lease = randomUUID()
    const claimed = await transaction((tx) =>
      store.claim(tx, lease, wanted, deps.collectOnly, deps.aiOnly),
    )
    if (claimed === null) return false
    if (claimed === 'skipped') return true
    const task = claimed
    const inLease = <T>(work: (tx: Tx) => Promise<T>) =>
      transaction(async (tx) => {
        if (!(await store.bindLease(tx, task.id, lease))) throw new LeaseLost()
        return work(tx)
      })
    const flags = { revoked: false, limited: false }
    const base: Omit<Lease, 'run'> = {
      id: lease,
      task,
      inLease,
      sent: new Set(task.sends.map((s) => s.step)),
      flags,
      purchase,
      intent: async (at, part, maximumEur) => {
        const decision = await transaction((tx) =>
          store.intent(tx, task.id, lease, at, part, maximumEur),
        )
        if (decision === 'revoked') flags.revoked = true
        if (decision === 'limit') flags.limited = true
        if (decision === 'lost' || decision === 'sent') throw new LeaseLost()
        return decision === 'ok'
      },
    }
    try {
      const { runId } = task
      if (task.kind.startsWith('supplier_')) {
        if (
          task.kind === 'supplier_ideas' &&
          !task.sends.some((s) => s.state === 'sent') &&
          !(await inLease((tx) => ideasFit(tx, task)))
        ) {
          await close(base, {
            state: task.found ? 'partial' : 'failed',
            found: task.found,
            issue: 'limit',
            progress: task.progress,
          })
          return true
        }
        await supplierPurchase(db, deps, { ...base, close: (outcome) => close(base, outcome) })
        return true
      }
      if (runId === null) {
        await supplier({ ...base, run: Named.parse(task.plan) })
        return true
      }
      const run = await inLease((tx) => store.runById(tx, task.workspaceId, runId, true))
      if (!run) {
        await close(base, { state: 'failed', found: 0, issue: null, progress: {} })
        return true
      }
      const state: Lease = { ...base, run }
      if (task.kind === 'collect') await collect(state)
      else if (task.kind === 'fanout') await fanout(state)
      else await supplier(state)
    } catch (error) {
      // A lost lease stops here. The next claim takes the task over or closes it.
      if (error instanceof LeaseLost) return true
      logError('discovery.task_failed', error, { kind: task.kind })
      await close(base, { state: 'failed', found: task.found, issue: 'busy', progress: {} }).catch(
        (closing: unknown) => {
          if (!(closing instanceof LeaseLost)) logError('discovery.close_failed', closing)
        },
      )
    }
    return true
  }

  // Closes the task from its durable sends: open ones make it unresolved.
  async function close(
    lease: Pick<Lease, 'id' | 'task' | 'inLease'>,
    outcome: Parameters<typeof store.finish>[3],
  ) {
    const closed = await lease.inLease((tx) => store.finish(tx, lease.task.id, lease.id, outcome))
    if (!closed) throw new LeaseLost()
  }

  const beat = (lease: Buying, progress: object, found: number) =>
    lease.inLease(async (tx) => {
      if (!(await store.beat(tx, lease.task.id, lease.id, progress, found))) throw new LeaseLost()
    })

  // Free autocomplete groups with a 7 day installation cache, one shared pace
  // for the installation and partial failure.
  async function collect(lease: Lease) {
    const { task, run } = lease
    const { stop } = lease.purchase
    const plan = z
      .object({ seeds: z.array(z.string()).max(100), groups: z.array(z.string()) })
      .parse(task.plan)
    const config = (await db.process(suggestions.state)).enabled ? deps.autocomplete() : undefined
    let refusal: 'not_configured' | 'rate_limited' | undefined
    const language = run.language
    const items = plan.seeds
      .flatMap((seed) => expansions(seed, language, plan.groups as ExpansionGroup[]))
      .slice(0, maxLookupsPerTask)
    const state = collectedSources(task.progress.collected, items)
    const progress = (final: boolean) => {
      const out: Record<string, unknown> = {}
      for (const [source, s] of Object.entries(state)) {
        if (!s.total) {
          out[source] = { state: 'skipped', found: 0, done: 0, total: 0, issue: null }
          continue
        }
        const value = !final
          ? 'running'
          : s.failed === 0
            ? 'done'
            : s.failed >= s.total
              ? 'failed'
              : 'partial'
        out[source] = {
          state: value,
          found: s.found,
          done: s.done,
          total: s.total,
          issue: s.failed ? (refusal ?? (s.failed >= s.total ? 'busy' : 'rate_limited')) : null,
        }
      }
      return out
    }
    if (!config) {
      const none = { state: 'unavailable', found: 0, done: 0, total: 0, issue: 'not_configured' }
      await lease.inLease((tx) =>
        store.updateRun(
          tx,
          task.workspaceId,
          run.id,
          { sources: { autocomplete: none, questions: none } },
          Date.now(),
        ),
      )
      return close(lease, { state: 'failed', found: 0, issue: 'unavailable', progress: {} })
    }
    let found = task.found
    let failuresInRow = 0
    const send = suggestionTransport(db.process, config, deps.send?.autocomplete)
    let batch: Found[] = []
    let excluded: Rejections = {}
    const flush = async () => {
      await lease.inLease(async (tx) => {
        await store.countRejected(tx, task.workspaceId, run.id, excluded)
        const { inserted, changed } = await saveFound(tx, task.workspaceId, run, batch)
        found = Math.min(runLimits.candidates, found + inserted)
        if (!(await store.beat(tx, task.id, lease.id, { collected: state }, found)))
          throw new LeaseLost()
        await store.updateRun(
          tx,
          task.workspaceId,
          run.id,
          { sources: progress(false), resultsChanged: changed },
          Date.now(),
        )
      })
      excluded = {}
      batch = []
    }
    for (const item of items.slice(state.autocomplete.done + state.questions.done)) {
      if (stop.aborted) throw new LeaseLost()
      const bucket = state[item.group === 'questions' ? 'questions' : 'autocomplete']
      const key = cacheKey(config, item.phrase, language, run.market)
      let list = await db.process((tx) => store.cached(tx, key, Date.now() - cacheDays * day))
      if (!list) {
        // After five failures in a row the supplier is treated as down.
        if (refusal || failuresInRow >= 5) {
          bucket.failed++
          bucket.done++
          continue
        }
        const wait = await db.process((tx) => store.takeSlot(tx, suggestionGap, lookupPatience))
        if (wait === null) {
          refusal = (await db.process(suggestions.state)).enabled ? 'rate_limited' : 'not_configured'
          bucket.failed++
          bucket.done++
          continue
        }
        if (wait > 0) await untilStop(delay(wait), stop, undefined)
        if (stop.aborted) throw new LeaseLost()
        try {
          const fresh = await untilStop(
            lookupSuggestions(config, item.phrase, language, run.market, send, excluded),
            stop,
            null,
          )
          if (!fresh) throw new LeaseLost()
          list = fresh
          failuresInRow = 0
          await db.process((tx) => store.cache(tx, key, fresh, Date.now()))
        } catch (error) {
          if (error instanceof LeaseLost) throw error
          // The error can carry a gateway address. Only the count is kept.
          const state = await db.process(suggestions.state)
          if (!state.enabled) refusal = 'not_configured'
          else if (state.retryAfter) refusal = 'rate_limited'
          failuresInRow++
          bucket.failed++
          bucket.done++
          continue
        }
      }
      bucket.done++
      const accepted = suggestionsFor(list, item, language, excluded)
      batch.push(...accepted)
      bucket.found += accepted.length
      if (bucket.done % 20 === 0) await flush()
    }
    await flush()
    const failed = state.autocomplete.failed + state.questions.failed
    const total = state.autocomplete.total + state.questions.total
    if (failed) logEvent('warn', 'discovery.lookups_failed', { count: failed })
    await lease.inLease((tx) =>
      store.updateRun(tx, task.workspaceId, run.id, { sources: progress(true) }, Date.now()),
    )
    await close(lease, {
      state: failed === 0 ? 'completed' : failed >= total ? 'failed' : 'partial',
      found,
      issue: failed ? 'busy' : null,
      progress: {},
    })
  }

  // DataForSEO purchases: metrics, related keywords, competitor keywords and result pages.
  // Step i is request i. A step with an intent never leaves again.
  async function supplier(lease: Buying) {
    const { task, run, purchase } = lease
    const approved = discoverySupplier(deps, task, run)
    // An id_list receipt or a late answer proves cost, never delivery.
    const earlier = z
      .int()
      .nonnegative()
      .max(lease.sent.size)
      .parse(task.progress.delivered ?? 0)
    const account = approved && dataAccount(approved.market, deps.send?.dataforseo, checkValid)
    const open = new Set(task.sends.filter((s) => s.state === 'sent').map((s) => s.step))
    if (!approved || !account || (open.size && !account.repeats))
      return close(lease, {
        state: earlier ? 'partial' : 'failed',
        found: task.found,
        issue: 'unavailable',
        progress: {},
      })
    const { plan } = approved
    const totalUsd = decimal(plan.requests.reduce((sum, r) => sum + units(maximumUsd(r)), 0n))
    const at = Date.now()
    const { steps, tickets, startedAt } = progressOf(task, at)
    let succeeded = 0
    let refused = 0
    let held = 0
    // Why the account of the supplier itself turned a request away.
    let reason: 'balance' | 'refused' | undefined
    const blame = (why: string) => {
      if (why === 'balance' || why === 'account') reason = why === 'balance' ? 'balance' : 'refused'
    }
    let found = task.found
    // A run holds a fixed number of candidates. Rows beyond it are not bought.
    let room =
      'id' in run
        ? runLimits.candidates - (await lease.inLease((tx) => store.discoverySize(tx, run.id)))
        : runLimits.candidates
    let full = false
    // Answers are stored one after the other, so the progress of the order adds up. One
    // account check at a time covers the requests that wait for it.
    const inTurn = oneByOne()
    const check = oneByOne()
    // Buys one request. False: the order buys nothing further.
    const buy = async (index: number, request: PaidRequest): Promise<boolean> => {
      // Through Connect a step that already left returns its first result.
      const repeated = open.has(index)
      // Taken and paid already. Its result is still to be fetched.
      const taken = steps.has(index) ? undefined : tickets.get(index)
      if (taken) return later(index, request, taken)
      if ((lease.sent.has(index) && !repeated) || lease.flags.revoked) return true
      // A stopping service buys nothing more. The next claim continues with this request.
      if (purchase.stop.aborted) throw new LeaseLost()
      full = !repeated && request.product !== 'metrics' && !asksMarket(request) && room < request.limit
      // Leave seven minutes for the account check, the live answer and its receipt.
      const patience = request.product === 'liveSerp' && !repeated ? 23 * 60000 : orderPatience
      if (full || Date.now() - startedAt > patience) return false
      const sent = await send(lease, approved, { account, index, repeated, totalUsd, check })
      if (sent === 'stopped') return true
      if (typeof sent === 'string') {
        blame(sent)
        return ++held < checkPatience
      }
      held = 0
      const { reading } = sent
      if (!reading.ok && reading.costUsd === '0') {
        if (reading.code) blame(refusalOf(reading.code))
        await inTurn(() => turnedDown(lease, request, index, reading, found))
        // Below 40500 the code is about the account or our speed, not about the term.
        return (reading.code ?? 0) >= 40500 && ++refused < refusalPatience
      }
      if (!reading.ok) logUnread('discovery.unreadable', request, reading)
      const { costEur, answer, ticket } = await settle(lease, approved, { account, index, sent })
      if (ticket && costEur !== null) {
        await inTurn(() => take(index, ticket, answer))
        return later(index, request, ticket)
      }
      if (!reading.ok || costEur === null) {
        if (costEur === null) logEvent('warn', 'discovery.unreceipted', { kind: productName(request) })
        await receipt(lease, answer)
        return costEur !== null
      }
      return inTurn(() => keep(index, request, reading, answer))
    }
    // Receipt and ticket commit together, so a takeover fetches the result and never orders again.
    const take = async (index: number, ticket: string, answer: (tx: Tx) => Promise<boolean>) => {
      tickets.set(index, ticket)
      const progress = { tickets: Object.fromEntries(tickets), startedAt }
      await lease
        .inLease(async (tx) => {
          if (!(await answer(tx)) || !(await store.beat(tx, task.id, lease.id, progress, found)))
            throw new LeaseLost()
        })
        .catch((error: unknown) => unstored(error, answer, task.kind))
    }
    // Asks for the result of a taken order until it is there. That is free.
    const later = async (index: number, request: PaidRequest, ticket: string): Promise<boolean> => {
      const market = { market: run.market as 'DE' }
      const order = discoveryOrder(request, market, run.language, requestId(task.id, index))
      const part = plan.relayParts?.[index]
      const bound = part ? account.for({ ...part, part: index + 1 }) : account
      const look = bound.review(request.product, () => Promise.resolve(true))
      const waits = deps.laterDelays ?? laterDelays
      for (let n = 0; Date.now() - startedAt <= orderPatience; n++) {
        await untilStop(delay(waits[Math.min(n, waits.length - 1)]), purchase.stop, undefined)
        if (purchase.stop.aborted) throw new LeaseLost()
        await beat(lease, {}, found)
        const raw = await look({ method: 'GET', url: reviewsResultRoot + ticket }).catch(() => null)
        const bought = raw === null ? 'waiting' : readLater(raw, order, ticket)
        if (bought === undefined) {
          logUnread('discovery.unreadable', request, { ok: false, costUsd: null, problem: 'result' })
          return true
        }
        if (bought !== 'waiting')
          return inTurn(() => keep(index, request, { rows: [], bought }, () => Promise.resolve(true)))
      }
      return false
    }
    // Rows and receipt commit together, so a takeover never buys them again.
    let hasDemand = task.progress.hasDemand === true
    const keep = async (
      index: number,
      request: PaidRequest,
      reading: Delivery,
      answer: (tx: Tx) => Promise<boolean>,
    ) => {
      const stored = await lease
        .inLease(async (tx) => {
          const { count, inserted } = await apply(
            tx,
            lease,
            { index, request, reading, keys: plan.keys ?? [] },
            Date.now(),
            startedAt,
          )
          const next = Math.min(runLimits.candidates, found + count)
          if (
            task.plan.googleQuestions === true &&
            reading.rows.some((row) => (row.stats?.volume ?? 0) > 0)
          )
            hasDemand = true
          const progress = {
            ...(hasDemand && { hasDemand }),
            delivered: earlier + succeeded + 1,
            steps: [...steps, index],
            startedAt,
          }
          if (!(await store.beat(tx, task.id, lease.id, progress, next)) || !(await answer(tx)))
            throw new LeaseLost()
          return { found: next, inserted }
        })
        .catch((error: unknown) => unstored(error, answer, task.kind))
      if (stored === null) return false
      found = stored.found
      room -= stored.inserted
      steps.add(index)
      succeeded++
      refused = 0
      return true
    }
    // Without a research no request depends on another. Everything else goes in order.
    const waiting = plan.requests.entries()
    let going = true
    const lane = async (most = Infinity) => {
      for (let n = 0; going && n < most; n++) {
        const { value, done } = waiting.next()
        if (done) return
        const [index, request] = value
        going = (await buy(index, request)) && going
      }
    }
    if (task.runId === null) {
      await lane(1)
      const lanes = await Promise.allSettled(
        Array.from({ length: marketLanes }, () =>
          lane().catch((error: unknown) => {
            going = false
            throw error
          }),
        ),
      )
      const lost = lanes.find((end) => end.status === 'rejected')
      if (lost) throw lost.reason as Error
    } else await lane()
    const done = succeeded + earlier
    const complete = done === plan.requests.length
    await close(lease, {
      state: complete ? 'completed' : done ? 'partial' : 'failed',
      found,
      issue: lease.flags.revoked ? 'unavailable' : complete ? null : full ? 'limit' : 'busy',
      progress: !complete && !lease.flags.revoked && reason ? { reason } : {},
    })
  }
  // Rechecks access, budget and account, writes the intent and sends one request.
  // 'held' never left. 'stopped' has no answer to use, because access ended or
  // the final check refused. An answer that did not arrive reads as unknown cost.
  async function send(
    lease: Buying,
    { binding, plan }: Approved,
    {
      account,
      index,
      repeated,
      totalUsd,
      check,
    }: Sending & { repeated: boolean; totalUsd: string; check: ReturnType<typeof oneByOne> },
  ): Promise<'held' | 'account' | 'balance' | 'stopped' | Sent> {
    const { task, run, purchase } = lease
    const request = plan.requests[index]!
    const maximum = maximumUsd(request)
    let allowed = false
    const permit = permission(lease, binding, request, index)
    const alive = () => permit(false)
    const part = account.for({
      operation: task.id,
      product: 'keywordDiscovery',
      ...(task.plan.googleQuestions === true && { once: true }),
      part: index + 1,
      parts: plan.requests.length,
      totalUsd,
      ...(plan.relayParts && { ...plan.relayParts[index]!, once: true }),
    })
    const retrieve = () => part.review(request.product, async () => (allowed = await alive()))
    const prepared = repeated
      ? retrieve()
      : await untilStop(
          check(() =>
            part.prepare(request.product, maximum, async () => (allowed = await permit(true)), alive),
          ),
          purchase.stop,
          null,
        )
    if (purchase.stop.aborted) throw new LeaseLost()
    if (typeof prepared !== 'function')
      return prepared === 'account' || prepared === 'balance' ? prepared : 'held'
    const marketRef = { market: run.market as 'DE' }
    const order = discoveryOrder(request, marketRef, run.language, requestId(task.id, index))
    const sentAt = Date.now()
    let raw: string | undefined
    try {
      const submitted = {
        method: 'POST' as const,
        url: apiRoot + products[request.product].path,
        body: JSON.stringify([order.sent]),
      }
      raw = await prepared(submitted).catch(async (error: unknown) => {
        if (!plan.relayParts || !allowed || repeated) throw error
        return retrieve()(submitted)
      })
      if (!allowed) return 'stopped'
      const { domain } = Owned.parse(task.plan)
      return { order, sentAt, arrived: true, reading: read(raw, order, domain) }
    } catch {
      if (!allowed && purchase.stop.aborted) throw new LeaseLost()
      if (lease.flags.revoked || !allowed) return 'stopped'
      return { order, sentAt, arrived: raw !== undefined, reading: { ok: false, costUsd: null } }
    }
  }
  // The permission of one request, checked again in SQL. With dispatch it also
  // writes the intent, right before the request leaves.
  function permission(lease: Buying, binding: Approved['binding'], request: PaidRequest, index: number) {
    const { task, purchase } = lease
    const maximum = maximumUsd(request)
    return async (dispatch: boolean) => {
      if (dispatch && !purchase.leave()) return false
      const decision = await db.process((tx) =>
        store.labsPermission(tx, task.id, lease.id, index, binding, request, maximum, dispatch),
      )
      if (decision === 'lost') throw new LeaseLost()
      if (decision !== 'ok') lease.flags.revoked = true
      return decision === 'ok'
    }
  }
  // The proven cost of an answer and the write that settles its intent. Without
  // a proven amount the intent stays open and is never sent again.
  async function settle(
    lease: Buying,
    { binding, plan }: Approved,
    { account, index, sent }: Sending & { sent: Sent },
  ) {
    const { task, purchase } = lease
    const { order, sentAt, arrived, reading } = sent
    const request = plan.requests[index]!
    const alive = () => permission(lease, binding, request, index)(false)
    let ticket = reading.ok ? reading.ticket : undefined
    const { proof, missing } =
      reading.ok || account.repeats
        ? { proof: reading.ok ? reading.receipt : null, missing: false }
        : await listed(purchase, (absent) =>
            discoveryReceipt(
              account.review(request.product, alive),
              order,
              sentAt,
              reading.receipt,
              absent,
              (id) => {
                ticket = id
              },
            ),
          )
    const costEur =
      proof?.hash && proof.usd && units(proof.usd) <= units(maximumUsd(request))
        ? eurOfUsd(proof.usd, plan.eurPerUsd)
        : null
    const answer = (tx: Tx) =>
      !arrived && missing && !proof
        ? store.markLost(tx, task.id, lease.id, index)
        : store.answer(tx, task.id, lease.id, index, 0, costEur, proof ?? undefined)
    return { costEur, answer, ticket }
  }
  // Steps with stored rows, which a later order of this run does not buy again, orders the
  // supplier has taken, and the start of the whole order across deliveries.
  function progressOf({ progress }: store.Claimed, at: number) {
    return {
      steps: new Set(z.array(z.int().nonnegative()).parse(progress.steps ?? [])),
      tickets: new Map(
        Object.entries(z.record(z.string(), z.string()).parse(progress.tickets ?? {})).map(
          ([index, ticket]) => [Number(index), ticket] as const,
        ),
      ),
      startedAt: z.int().parse(progress.startedAt ?? at),
    }
  }
  // The supplier refused one term and charged nothing. The others go on.
  async function turnedDown(
    lease: Buying,
    request: PaidRequest,
    index: number,
    reading: Extract<DiscoveryReading, { ok: false }>,
    found: number,
  ) {
    logUnread('discovery.refused', request, reading)
    await receipt(lease, (tx) =>
      store.answer(tx, lease.task.id, lease.id, index, 0, '0', reading.receipt),
    )
    await beat(lease, {}, found)
  }
  // id_list can recover a unique receipt but never a lost live payload. An absent
  // or contradictory amount leaves the original intent open. Only an answer that
  // is not listed yet is worth another free look.
  async function listed(
    purchase: Purchase,
    look: (absent: () => void) => ReturnType<typeof discoveryReceipt>,
  ) {
    let missing = false
    const once = () => {
      missing = false
      return look(() => {
        missing = true
      })
    }
    let proof = await once()
    for (const wait of deps.receiptDelays ?? receiptDelays) {
      if (proof || !missing || purchase.stop.aborted) break
      await untilStop(delay(wait), purchase.stop, undefined)
      proof = await once()
    }
    return { proof, missing }
  }
  // A delivery that could not be stored. The supplier billed it, so its receipt
  // is recorded on its own. Nothing further is bought into the same defect.
  async function unstored(
    error: unknown,
    receipts: (tx: Tx) => Promise<unknown>,
    kind: store.Claimed['kind'],
  ) {
    await transaction(receipts)
    if (error instanceof LeaseLost) throw error
    logError('discovery.store_failed', error, { kind })
    return null
  }
  // Records a receipt also after the lease is gone, for the reconciliation.
  async function receipt(lease: Buying, answer: (tx: Tx) => Promise<boolean>) {
    await lease.inLease(answer).catch(async (error: unknown) => {
      if (!(error instanceof LeaseLost)) throw error
      await db.process(answer)
      throw error
    })
  }
  async function apply(
    tx: Tx,
    lease: Buying,
    {
      index,
      request,
      reading,
      keys,
    }: {
      index: number
      request: PaidRequest
      reading: Delivery
      keys: string[]
    },
    at: number,
    startedAt: number,
  ) {
    const { task, run } = lease
    if (asksMarket(request)) {
      if (!reading.bought) throw new Error('Market data without content')
      const count = await storeBought(tx, task, { index, request, found: reading.bought }, Date.now())
      return { count, inserted: 0 }
    }
    if (request.product === 'metrics') {
      const byKey = new Map(reading.rows.map((r) => [fold(r.phrase), r]))
      const rows = keys.flatMap((key, i) => {
        const hit = byKey.get(key)
        const phrase = hit?.phrase ?? request.keywords[i] ?? key
        // A keyword without data is stored as measured, so it is never bought twice.
        return (
          metricInput(key, phrase, hit?.stats ?? {}, hit?.measuredAt ?? at, at) ?? {
            key,
            phrase,
            volume: null,
            difficulty: null,
            competition: null,
            cpc: null,
            intent: null,
            trend: [],
            measuredAt: at,
          }
        )
      })
      const changed = await store.upsertMetrics(tx, task.workspaceId, run.market, run.language, rows)
      if (changed && 'id' in run)
        await store.updateRun(tx, task.workspaceId, run.id, { resultsChanged: true }, at)
      const count = rows.filter(
        (r) =>
          r.volume !== null ||
          r.difficulty !== null ||
          r.competition !== null ||
          r.cpc !== null ||
          r.intent !== null ||
          r.trend.length > 0,
      ).length
      return { count, inserted: 0 }
    }
    // The purchase that delivered a row stays in its provenance (filter "order").
    const provenance: Found['provenance'] =
      request.product === 'domainSnapshot' || request.product === 'gap'
        ? { source: 'competitor', domain: request.domain, order: task.id }
        : {
            source: 'related',
            ...(task.plan.googleQuestions === true && { group: 'questions' }),
            seed: 'keyword' in request ? request.keyword : (request.keywords[0] ?? ''),
            order: task.id,
          }
    if (!('id' in run)) throw new Error('Keywords without a research')
    const result = await storeDiscoveryRows(
      tx,
      task.workspaceId,
      run,
      reading.rows,
      provenance,
      at,
      at,
      startedAt,
    )
    return { count: result.inserted, inserted: result.inserted }
  }

  // AI fanout: one step per prompt and model, in the order of the quote.
  async function fanout(lease: Lease) {
    const { task, run, purchase } = lease
    const { plan, progress } = questionPlan(task)
    let { delivered, exposed } = progress
    let found = task.found
    const connect = task.plan.channel === 'connect'
    const pendingStep = task.sends.find((s) => s.state === 'sent')?.step
    const stop = (issue: 'unavailable' | 'limit' | 'model_price') =>
      close(lease, { state: delivered ? 'partial' : 'failed', found, issue, progress: {} })
    if (!plan || (!connect && pendingStep !== undefined)) return stop('unavailable')

    const profile = deps.profile()
    const cells = plan.prompts.flatMap((prompt) => plan.models.map((model) => ({ prompt, model })))
    for (const [cell, { prompt, model }] of cells.entries()) {
      if (lease.sent.has(cell) && pendingStep !== cell) continue
      if (purchase.stop.aborted) throw new LeaseLost()
      const authorize = async (part: number, maximumEur: string) => {
        if (!purchase.leave()) throw new LeaseLost()
        return lease.intent(cell, part, maximumEur)
      }
      const stored = connect && cell === pendingStep && task.progress.savedStep === cell
      const result: QuestionResult = connect
        ? await connectedQuestion(
            deps.connect,
            task.plan.binding,
            model,
            { question: prompt.text, market: run.market, language: run.language },
            requestId(task.id, cell),
            cell === pendingStep,
            () => authorize(0, eurOfCents(model.maximumCents)),
            () => transaction((tx) => store.currentQuestion(tx, task.id, lease.id, cell)),
            stored,
          )
        : await askFanout(
            profile,
            deps.meter,
            model,
            { ...prompt, market: run.market as Prompt['market'], language: run.language },
            requestId(task.id, cell),
            authorize,
            deps.send?.ai,
          )
      if (lease.flags.limited || (task.plan.channel === 'cloud' && result.limited)) return stop('limit')
      const pending = result.parts.some((p) => p.costEur === null)
      if (connect && pending) throw new LeaseLost()
      const saved = stored ? task.progress.savedAnswer === true : result.state !== 'failed'
      if (!stored) {
        const next = {
          delivered: delivered + Number(saved),
          exposed: exposed + Number(saved && result.state !== 'not_exposed'),
          ...(connect && { savedStep: cell, savedAnswer: saved }),
        }
        const total = await saveCell(
          lease,
          result,
          cell,
          { ...prompt, provider: model.provider, model: model.model },
          next,
          found,
        )
        if (total === null) break
        found = total
        ;({ delivered, exposed } = next)
      }
      if (result.settle) {
        const receipt = await result.settle(saved)
        if (
          !receipt ||
          !(await lease.inLease((tx) =>
            store.settleQuestion(
              tx,
              task.id,
              lease.id,
              cell,
              receipt.sale,
              receipt.cents,
              receipt.state,
            ),
          ))
        )
          throw new LeaseLost()
      }
      if (pending || lease.flags.revoked) break
      if (result.reason) return stop(result.reason)
    }
    const done = delivered === cells.length
    await close(lease, {
      state: done ? 'completed' : delivered ? 'partial' : 'failed',
      found,
      issue: lease.flags.revoked ? 'unavailable' : !done ? 'busy' : exposed ? null : 'not_exposed',
      progress: {},
    })
  }

  async function saveCell(
    lease: Lease,
    result: QuestionResult,
    cell: number,
    prompt: { text: string; seed: string; provider: string; model: string },
    next: object,
    found: number,
  ) {
    const { task, run } = lease
    const answers = (tx: Tx) =>
      Promise.all(
        result.parts.map((p) => store.answer(tx, task.id, lease.id, cell, p.part, p.costEur, p.receipt)),
      )
    const identity = {
      prompt: prompt.text,
      seed: prompt.seed,
      provider: prompt.provider,
      model: prompt.model,
    }
    const candidates = result.queries.map((phrase): Found => ({
      phrase,
      provenance: {
        source: result.state === 'stated' ? 'fanout_stated' : 'fanout',
        ...identity,
        order: task.id,
      },
    }))
    return lease
      .inLease(async (tx) => {
        if (
          result.settle &&
          result.state !== 'failed' &&
          !(await store.currentQuestion(tx, task.id, lease.id, cell))
        )
          throw new LeaseLost()
        await store.insertFanout(
          tx,
          task.workspaceId,
          run.id,
          task.id,
          {
            ...identity,
            state: result.state,
            queries: result.queries.slice(0, 25),
            language: run.language,
          },
          Date.now(),
          !!result.settle,
        )
        const recorded = await answers(tx)
        if (recorded.includes(false) && !result.parts.some((p) => p.costEur === null))
          throw new Error('Unconfirmed discovery receipt')
        const { inserted, changed } = await saveFound(tx, task.workspaceId, run, candidates)
        if (changed)
          await store.updateRun(tx, task.workspaceId, run.id, { resultsChanged: true }, Date.now())
        const total = Math.min(runLimits.candidates, found + inserted)
        if (!(await store.beat(tx, task.id, lease.id, next, total))) throw new LeaseLost()
        return total
      })
      .catch((error: unknown) => {
        if (result.settle) throw new LeaseLost()
        return unstored(error, answers, task.kind)
      })
  }

  // Housekeeping: expired quotes, released holds, old suggestions.
  async function sweep() {
    const result = deps.collectOnly
      ? { expired: 0, removed: 0, released: 0 }
      : await db.process((tx) => store.sweep(tx))
    await db.process((tx) => store.pruneCache(tx, Date.now() - cacheDays * day))
    return result
  }
  return { step, sweep }
}
