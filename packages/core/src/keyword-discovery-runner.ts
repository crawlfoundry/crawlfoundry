import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import { runLimits, type ExpansionGroup } from '@crawlfoundry/contracts/keyword-discovery'
import { keywordDiscovery as store, type Database, type Tx } from '@crawlfoundry/database'
import { eurOfUsd } from './amount.ts'
import { apiRoot, products } from './providers/dataforseo-products.ts'
import { dataAccount } from './providers/dataforseo-client.ts'
import {
  body,
  maximumUsd,
  read,
  type DiscoveryReading,
  type DiscoveryRequest,
} from './providers/dataforseo-discovery.ts'
import type { MarketSupplier } from './providers/market-supplier.ts'
import type { ProviderScope } from './provider-settings.ts'
import { askFanout, type FanoutModel } from './keyword-discovery-fanout.ts'
import {
  expansions,
  fold,
  merge,
  questionOf,
  relatesToSeed,
  type Found,
} from './keyword-discovery-text.ts'
import { cacheDays, cacheKey, lookupSuggestions } from './keyword-discovery-sources.ts'
import { metricInput } from './keyword-discovery-enrich.ts'
import { suggestionGap, type DiscoveryDeps } from './keyword-discovery.ts'

const day = 86400000
const maxLookupsPerTask = 400
// The worker waits at most this long for the shared Google pace per lookup.
const lookupPatience = 30000

class LeaseLost extends Error {}
// Stable reservation id of one AI request inside an order.
function requestId(order: string, index: number) {
  const h = createHash('sha256')
    .update(order + ':' + index)
    .digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export type RunnerDeps = Omit<DiscoveryDeps, 'channel'> & {
  supplier: (scope: ProviderScope) => MarketSupplier | undefined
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
  flags: { revoked: boolean }
}

// Executes discovery tasks in the worker. Each transaction binds the claimed
// lease, so RLS confines writes to the task's workspace. A paid request
// leaves only after its intent is committed. A takeover never repeats a step
// with an intent: without a receipt it stays unresolved.
export function discoveryRunner(db: Database, deps: RunnerDeps) {
  // Takes one task: the wanted one, or the next in fair order. Returns false
  // when nothing is due.
  async function step(wanted: string | null = null): Promise<boolean> {
    const lease = randomUUID()
    const claimed = await db.process((tx) => store.claim(tx, lease, wanted))
    if (claimed === null) return false
    if (claimed === 'skipped') return true
    const task = claimed
    const inLease = <T>(work: (tx: Tx) => Promise<T>) =>
      db.process(async (tx) => {
        if (!(await store.bindLease(tx, task.id, lease))) throw new LeaseLost()
        return work(tx)
      })
    const flags = { revoked: false }
    const base: Omit<Lease, 'run'> = {
      id: lease,
      task,
      inLease,
      sent: new Set(task.sends.map((s) => s.step)),
      flags,
      intent: async (at, part, maximumEur) => {
        const decision = await db.process((tx) => store.intent(tx, task.id, lease, at, part, maximumEur))
        if (decision === 'revoked') flags.revoked = true
        if (decision === 'lost') throw new LeaseLost()
        return decision === 'ok'
      },
    }
    try {
      const run = await inLease((tx) => store.runById(tx, task.workspaceId, task.runId))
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
      console.error('Keyword discovery: task failed', task.kind)
      await close(base, { state: 'failed', found: task.found, issue: 'provider', progress: {} }).catch(
        (closing: unknown) => {
          if (!(closing instanceof LeaseLost))
            console.error('Keyword discovery: closing a failed task failed')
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

  async function save(lease: Lease, found: Found[]) {
    const { rows } = merge([], found)
    if (!rows.length) return 0
    return lease.inLease((tx) =>
      store.upsertCandidates(
        tx,
        lease.task.workspaceId,
        lease.run.id,
        rows.map((r) => ({
          key: r.key,
          phrase: r.phrase,
          words: r.words,
          question: questionOf(r.phrase, lease.run.language),
          sources: [...new Set(r.provenance.map((p) => p.source))],
          provenance: r.provenance,
        })),
        Date.now(),
        runLimits.candidates,
      ),
    )
  }
  const beat = (lease: Lease, progress: object, found: number) =>
    lease.inLease(async (tx) => {
      if (!(await store.beat(tx, lease.task.id, lease.id, progress, found))) throw new LeaseLost()
    })

  // Free autocomplete groups with a 7 day installation cache, one shared pace
  // for the installation and partial failure.
  async function collect(lease: Lease) {
    const { task, run } = lease
    const plan = z
      .object({ seeds: z.array(z.string()).max(100), groups: z.array(z.string()) })
      .parse(task.plan)
    const config = deps.autocomplete()
    const language = run.language
    const items = plan.seeds
      .flatMap((seed) => expansions(seed, language, plan.groups as ExpansionGroup[]))
      .slice(0, maxLookupsPerTask)
    const state = {
      autocomplete: { done: 0, total: 0, found: 0, failed: 0 },
      questions: { done: 0, total: 0, found: 0, failed: 0 },
    }
    for (const item of items) state[item.group === 'questions' ? 'questions' : 'autocomplete'].total++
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
          issue: s.failed ? (s.failed >= s.total ? 'provider' : 'rate_limited') : null,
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
    let batch: Found[] = []
    const flush = async () => {
      found = Math.min(runLimits.candidates, found + (await save(lease, batch)))
      batch = []
      await beat(lease, {}, found)
      await lease.inLease((tx) =>
        store.updateRun(tx, task.workspaceId, run.id, { sources: progress(false) }, Date.now()),
      )
    }
    for (const item of items) {
      const bucket = state[item.group === 'questions' ? 'questions' : 'autocomplete']
      const key = cacheKey(config, item.phrase, language, run.market)
      let list = await db.process((tx) => store.cached(tx, key, Date.now() - cacheDays * day))
      if (!list) {
        // After five failures in a row the supplier is treated as down.
        if (failuresInRow >= 5) {
          bucket.failed++
          bucket.done++
          continue
        }
        const wait = await db.process((tx) => store.takeSlot(tx, suggestionGap, lookupPatience))
        if (wait === null) {
          bucket.failed++
          bucket.done++
          continue
        }
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
        try {
          list = await lookupSuggestions(
            config,
            item.phrase,
            language,
            run.market,
            deps.send?.autocomplete,
          )
          failuresInRow = 0
          const fresh = list
          await db.process((tx) => store.cache(tx, key, fresh, Date.now()))
        } catch {
          // The error can carry a gateway address. Only the count is kept.
          failuresInRow++
          bucket.failed++
          bucket.done++
          continue
        }
      }
      bucket.done++
      const source = item.group === 'questions' ? 'questions' : 'autocomplete'
      for (const phrase of list) {
        // Questions only keep phrases that really are questions.
        if (source === 'questions' && !questionOf(phrase, language)) continue
        if (!relatesToSeed(phrase, item.seed, language)) continue
        batch.push({
          phrase,
          provenance: { source, seed: item.seed, group: item.group, prompt: item.phrase },
        })
        bucket.found++
      }
      if (bucket.done % 20 === 0) await flush()
    }
    await flush()
    const failed = state.autocomplete.failed + state.questions.failed
    const total = state.autocomplete.total + state.questions.total
    if (failed) console.error('Keyword discovery: suggestion lookups failed', failed)
    await lease.inLease((tx) =>
      store.updateRun(tx, task.workspaceId, run.id, { sources: progress(true) }, Date.now()),
    )
    await close(lease, {
      state: failed === 0 ? 'completed' : failed >= total ? 'failed' : 'partial',
      found,
      issue: failed ? 'provider' : null,
      progress: {},
    })
  }

  // DataForSEO purchases: metrics, related keywords and competitor keywords.
  // Step i is request i. A step with an intent never leaves again.
  async function supplier(lease: Lease) {
    const { task, run } = lease
    const plan = z
      .object({
        eurPerUsd: z.string(),
        requests: z.array(z.custom<DiscoveryRequest>((v) => typeof v === 'object' && v !== null)),
        keys: z.array(z.string()).optional(),
      })
      .parse(task.plan)
    const scope = { org: task.organizationId, site: task.workspaceId, customer: task.customerId }
    const market = deps.supplier(scope)
    if (!market?.dataforseo)
      return close(lease, { state: 'failed', found: task.found, issue: 'unavailable', progress: {} })
    const account = dataAccount(market, deps.send?.dataforseo)
    let succeeded = 0
    let found = task.found
    const at = Date.now()
    const marketRef = { market: run.market as 'DE' }
    // Requests sent by an earlier generation count as handled here. Their
    // receipt, if any, is already stored with their rows.
    const earlier = task.sends.filter((s) => s.state === 'answered').length
    for (const [index, request] of plan.requests.entries()) {
      if (lease.sent.has(index) || lease.flags.revoked) continue
      const maximumEur = eurOfUsd(maximumUsd(request), plan.eurPerUsd)
      let allowed = false
      const alive = async () => (await lease.inLease(() => Promise.resolve(true))) === true
      const prepared = await account.prepare(
        request.product,
        maximumUsd(request),
        async () => (allowed = await lease.intent(index, 0, maximumEur)),
        alive,
      )
      const transport = typeof prepared === 'function' ? prepared : null
      if (!transport) continue
      let raw: string
      try {
        raw = await transport({
          method: 'POST',
          url: apiRoot + products[request.product].path,
          body: JSON.stringify(body(request, marketRef, run.language)),
        })
      } catch {
        // Unknown outcome without receipt: the intent stays open and the task
        // ends unresolved with this maximum on hold.
        if (lease.flags.revoked || !allowed) continue
        console.error('Keyword discovery: supplier request without receipt', request.product)
        continue
      }
      const reading = read(raw, marketRef, run.language)
      const costEur = reading.costUsd ? eurOfUsd(reading.costUsd, plan.eurPerUsd) : maximumEur
      const answer = (tx: Tx) => store.answer(tx, task.id, lease.id, index, 0, costEur)
      if (!reading.ok) {
        await receipt(lease, answer)
        continue
      }
      // Rows and receipt commit together, so a takeover never buys them again.
      const added = await lease
        .inLease(async (tx) => {
          const n = await apply(tx, lease, request, reading, plan.keys ?? [], at)
          await answer(tx)
          return n
        })
        .catch(async (error: unknown) => {
          if (!(error instanceof LeaseLost)) throw error
          await db.process(answer)
          throw error
        })
      succeeded++
      found = Math.min(runLimits.candidates, found + added)
      await beat(lease, {}, found)
    }
    const total = plan.requests.length
    const done = succeeded + earlier
    await close(lease, {
      state: lease.flags.revoked ? 'failed' : done === total ? 'completed' : done ? 'partial' : 'failed',
      found,
      issue: lease.flags.revoked ? 'unavailable' : done === total ? null : 'provider',
      progress: {},
    })
  }
  // Records a receipt also after the lease is gone, for the reconciliation.
  async function receipt(lease: Lease, answer: (tx: Tx) => Promise<boolean>) {
    await lease.inLease(answer).catch(async (error: unknown) => {
      if (!(error instanceof LeaseLost)) throw error
      await db.process(answer)
      throw error
    })
  }
  async function apply(
    tx: Tx,
    lease: Lease,
    request: DiscoveryRequest,
    reading: Extract<DiscoveryReading, { ok: true }>,
    keys: string[],
    at: number,
  ) {
    const { task, run } = lease
    if (request.product === 'metrics') {
      const byKey = new Map(reading.rows.map((r) => [fold(r.phrase), r]))
      const rows = keys.flatMap((key, i) => {
        const hit = byKey.get(key)
        const phrase = hit?.phrase ?? request.keywords[i] ?? key
        // A keyword without data is stored as measured, so it is never bought twice.
        return (
          metricInput(key, phrase, hit?.stats ?? {}, at) ?? {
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
      await store.upsertMetrics(tx, task.workspaceId, run.market, run.language, rows)
      return 0
    }
    // The purchase that delivered a row stays in its provenance (filter "order").
    const provenance: Found['provenance'] =
      request.product === 'domainSnapshot' || request.product === 'gap'
        ? { source: 'competitor', domain: request.domain, order: task.id }
        : {
            source: 'related',
            seed: 'keyword' in request ? request.keyword : (request.keywords[0] ?? ''),
            order: task.id,
          }
    const { rows: merged } = merge(
      [],
      reading.rows.map((r) => ({ phrase: r.phrase, provenance })),
    )
    const added = await store.upsertCandidates(
      tx,
      task.workspaceId,
      run.id,
      merged.map((r) => ({
        key: r.key,
        phrase: r.phrase,
        words: r.words,
        question: questionOf(r.phrase, run.language),
        sources: [provenance.source],
        provenance: r.provenance,
      })),
      at,
      runLimits.candidates,
    )
    const keep = new Set(merged.map((r) => r.key))
    const metrics = reading.rows.flatMap((r) => {
      const key = fold(r.phrase)
      return keep.has(key) ? (metricInput(key, r.phrase, r.stats, at) ?? []) : []
    })
    await store.upsertMetrics(tx, task.workspaceId, run.market, run.language, metrics)
    await store.updateRun(tx, task.workspaceId, run.id, {}, at)
    return added
  }

  // AI fanout: every prompt against every chosen model. Step = one cell.
  async function fanout(lease: Lease) {
    const { task, run } = lease
    const plan = z
      .object({
        models: z.array(
          z.object({ provider: z.string(), model: z.string(), maximumCents: z.int().min(0) }),
        ),
        prompts: z.array(z.object({ text: z.string(), seed: z.string() })),
      })
      .parse(task.plan)
    const profile = deps.profile()
    let ok = 0
    let failed = 0
    let exposed = 0
    let found = task.found
    let index = -1
    // Cells of earlier generations: answered ones count as done.
    const earlier = new Set(task.sends.filter((s) => s.state === 'answered').map((s) => s.step))
    ok += earlier.size
    exposed += earlier.size
    for (const prompt of plan.prompts)
      for (const model of plan.models) {
        index++
        if (lease.sent.has(index)) continue
        if (lease.flags.revoked) {
          failed++
          continue
        }
        const cell = index
        const result = await askFanout(
          profile,
          deps.meter,
          model as FanoutModel,
          {
            text: prompt.text,
            seed: prompt.seed,
            market: run.market as Prompt['market'],
            language: run.language,
          },
          requestId(task.id, cell),
          (part, maximumEur) => lease.intent(cell, part, maximumEur),
          deps.send?.ai,
        )
        if (result.state === 'failed') failed++
        else ok++
        if (result.state !== 'not_exposed' && result.state !== 'failed') exposed++
        const answers = (tx: Tx) =>
          Promise.all(
            result.parts.flatMap((p) =>
              p.costEur === null ? [] : [store.answer(tx, task.id, lease.id, cell, p.part, p.costEur)],
            ),
          )
        await lease
          .inLease(async (tx) => {
            await store.insertFanout(
              tx,
              task.workspaceId,
              run.id,
              task.id,
              {
                prompt: prompt.text,
                seed: prompt.seed,
                provider: model.provider,
                model: model.model,
                state: result.state,
                queries: result.queries.slice(0, 25),
                language: run.language,
              },
              Date.now(),
            )
            await answers(tx)
          })
          .catch(async (error: unknown) => {
            if (!(error instanceof LeaseLost)) throw error
            await db.process(answers)
            throw error
          })
        found = Math.min(
          runLimits.candidates,
          found +
            (await save(
              lease,
              result.queries.map((phrase) => ({
                phrase,
                provenance: {
                  source: result.state === 'stated' ? 'fanout_stated' : 'fanout',
                  seed: prompt.seed,
                  prompt: prompt.text.slice(0, 400),
                  provider: model.provider,
                  model: model.model,
                  order: task.id,
                },
              })),
            )),
        )
        await beat(lease, {}, found)
      }
    await close(lease, {
      state:
        lease.flags.revoked && !ok ? 'failed' : failed === 0 ? 'completed' : ok ? 'partial' : 'failed',
      found,
      issue: lease.flags.revoked
        ? 'unavailable'
        : ok && !exposed
          ? 'not_exposed'
          : failed
            ? 'provider'
            : null,
      progress: {},
    })
  }

  // Housekeeping: expired quotes, released holds, old suggestions.
  async function sweep() {
    const result = await db.process((tx) => store.sweep(tx))
    await db.process((tx) => store.pruneCache(tx, Date.now() - cacheDays * day))
    return result
  }
  return { step, sweep }
}
