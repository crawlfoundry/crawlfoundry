import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Prompt } from '@crawlfoundry/contracts/documents'
import { runLimits, type ExpansionGroup } from '@crawlfoundry/contracts/keyword-discovery'
import { keywordDiscovery as store, type Database, type Tx } from '@crawlfoundry/database'
import { usdCostCents } from './pricing.ts'
import { decimal, scale, units } from './amount.ts'
import { apiRoot, products } from './providers/dataforseo-products.ts'
import { dataAccount } from './providers/dataforseo-client.ts'
import { body, maximumUsd, read, type DiscoveryRequest } from './providers/dataforseo-discovery.ts'
import type { MarketSupplier } from './providers/market-supplier.ts'
import type { ProviderScope } from './provider-settings.ts'
import { askFanout, type FanoutModel } from './keyword-discovery-fanout.ts'
import { expansions, fold, merge, questionOf, type Found } from './keyword-discovery-text.ts'
import { cacheDays, cacheKey, lookupSuggestions } from './keyword-discovery-sources.ts'
import { metricInput, type DiscoveryDeps } from './keyword-discovery.ts'

const day = 86400000
// Polite pace for the free web suggestions: one lookup per 250 ms per process.
const lookupGap = 250
const maxLookupsPerTask = 400

class LeaseLost extends Error {}
// Stable reservation id of one AI request inside an order.
function requestId(order: string, index: number) {
  const h = createHash('sha256')
    .update(order + ':' + index)
    .digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export type RunnerDeps = DiscoveryDeps & {
  supplier: (scope: ProviderScope) => MarketSupplier | undefined
}

// Executes discovery tasks in the app process, which holds the provider keys.
// Each transaction binds the claimed lease, so RLS confines writes to the
// task's workspace and a lost lease stops every further write and request.
export function discoveryRunner(db: Database, deps: RunnerDeps) {
  let last = 0
  async function pace() {
    const wait = last + lookupGap - Date.now()
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    last = Date.now()
  }

  async function step(): Promise<boolean> {
    const lease = randomUUID()
    const claimed = await db.entry((tx) => store.claim(tx, lease))
    if (claimed === null) return false
    if (claimed === 'skipped') return true
    const task = claimed
    const inLease = <T>(run: (tx: Tx) => Promise<T>) =>
      db.entry(async (tx) => {
        if (!(await store.bindLease(tx, task.id, lease))) throw new LeaseLost()
        return run(tx)
      })
    const authorize = () => inLease(() => Promise.resolve(true)).catch(() => false)
    const run = await inLease((tx) => store.runById(tx, task.workspaceId, task.runId)).catch(
      () => undefined,
    )
    if (!run) {
      await inLease((tx) =>
        store.finish(
          tx,
          task.id,
          { state: 'failed', chargedCents: 0, found: 0, issue: null, progress: {} },
          Date.now(),
        ),
      ).catch(() => undefined)
      return true
    }
    try {
      if (task.kind === 'collect') await collect(task, run, inLease)
      else if (task.kind === 'fanout') await fanout(task, run, inLease, authorize)
      else await supplier(task, run, inLease, authorize)
    } catch (error) {
      if (error instanceof LeaseLost) return true
      // A dispatched purchase whose outcome is unknown keeps its maximum as cost.
      const sent = task.kind !== 'collect' && (await dispatched(inLease, task.id, task.workspaceId))
      await inLease(async (tx) => {
        await store.finish(
          tx,
          task.id,
          {
            state: sent ? 'unresolved' : 'failed',
            chargedCents: sent ? task.maximumCents : 0,
            found: 0,
            issue: 'provider',
            progress: {},
          },
          Date.now(),
        )
        if (task.plan.meter === 'dataforseo' && !sent) await store.settleUsage(tx, task.id, 0)
      }).catch(() => undefined)
    }
    return true
  }
  async function dispatched(inLease: InLease, id: string, site: string) {
    return inLease(async (tx) => !!(await store.task(tx, site, id))?.progress.dispatched).catch(
      () => true,
    )
  }

  type InLease = <T>(run: (tx: Tx) => Promise<T>) => Promise<T>
  async function save(inLease: InLease, task: store.Claimed, run: store.RunRow, found: Found[]) {
    const { rows } = merge([], found)
    if (!rows.length) return 0
    return inLease((tx) =>
      store.upsertCandidates(
        tx,
        task.workspaceId,
        run.id,
        rows.map((r) => ({
          key: r.key,
          phrase: r.phrase,
          words: r.words,
          question: questionOf(r.phrase, run.language),
          sources: [...new Set(r.provenance.map((p) => p.source))],
          provenance: r.provenance,
        })),
        Date.now(),
        runLimits.candidates,
      ),
    )
  }

  // Free autocomplete groups with a 7 day installation cache and partial failure.
  async function collect(task: store.Claimed, run: store.RunRow, inLease: InLease) {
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
      await inLease(async (tx) => {
        const none = { state: 'unavailable', found: 0, done: 0, total: 0, issue: 'not_configured' }
        await store.updateRun(
          tx,
          task.workspaceId,
          run.id,
          { sources: { autocomplete: none, questions: none } },
          Date.now(),
        )
        await store.finish(
          tx,
          task.id,
          { state: 'failed', chargedCents: 0, found: 0, issue: 'unavailable', progress: {} },
          Date.now(),
        )
      })
      return
    }
    let found = 0
    let failuresInRow = 0
    let batch: Found[] = []
    const flush = async () => {
      found += await save(inLease, task, run, batch)
      batch = []
      await inLease(async (tx) => {
        await store.renew(tx, task.id, {}, found, Date.now())
        await store.updateRun(tx, task.workspaceId, run.id, { sources: progress(false) }, Date.now())
      })
    }
    for (const item of items) {
      const bucket = state[item.group === 'questions' ? 'questions' : 'autocomplete']
      const key = cacheKey(config, item.phrase, language, run.market)
      let list = await db.entry((tx) => store.cached(tx, key, Date.now() - cacheDays * day))
      if (!list) {
        // After five failures in a row the supplier is treated as down.
        if (failuresInRow >= 5) {
          bucket.failed++
          bucket.done++
          continue
        }
        await pace()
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
          await db.entry((tx) => store.cache(tx, key, fresh, Date.now()))
        } catch {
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
        batch.push({
          phrase,
          provenance: { source, seed: item.seed, group: item.group, prompt: item.phrase },
        })
        bucket.found++
      }
      if (bucket.done % 20 === 0) await flush()
    }
    await flush()
    const all = state.autocomplete.failed + state.questions.failed
    const total = state.autocomplete.total + state.questions.total
    await inLease(async (tx) => {
      await store.updateRun(tx, task.workspaceId, run.id, { sources: progress(true) }, Date.now())
      await store.finish(
        tx,
        task.id,
        {
          state: all === 0 ? 'completed' : all >= total ? 'failed' : 'partial',
          chargedCents: 0,
          found,
          issue: all ? 'provider' : null,
          progress: {},
        },
        Date.now(),
      )
    })
  }

  // DataForSEO purchases: metrics, related keywords and competitor keywords.
  async function supplier(
    task: store.Claimed,
    run: store.RunRow,
    inLease: InLease,
    authorize: () => Promise<boolean>,
  ) {
    const plan = z
      .object({
        eurPerUsd: z.string(),
        requests: z.array(z.custom<DiscoveryRequest>((v) => typeof v === 'object' && v !== null)),
        keys: z.array(z.string()).optional(),
        domain: z.string().optional(),
      })
      .parse(task.plan)
    const scope = { org: task.organizationId, site: task.workspaceId, customer: task.customerId }
    const market = deps.supplier(scope)
    const fail = (issue: 'unavailable' | 'provider') =>
      inLease(async (tx) => {
        await store.finish(
          tx,
          task.id,
          { state: 'failed', chargedCents: 0, found: 0, issue, progress: {} },
          Date.now(),
        )
        await store.settleUsage(tx, task.id, 0)
      })
    if (!market?.dataforseo) return fail('unavailable')
    const account = dataAccount(market, deps.send?.dataforseo)
    // The marker commits before the first paid request leaves.
    await inLease((tx) => store.renew(tx, task.id, { dispatched: true }, 0, Date.now()))
    let costUsd = 0n
    let succeeded = 0
    let found = 0
    const at = Date.now()
    const marketRef = { market: run.market as 'DE' }
    for (const request of plan.requests) {
      const transport = await account.prepare(request.product, maximumUsd(request), authorize)
      if (!transport) continue
      let raw: string
      try {
        raw = await transport({
          method: 'POST',
          url: apiRoot + products[request.product].path,
          body: JSON.stringify(body(request, marketRef, run.language)),
        })
      } catch {
        // Unknown outcome: the request maximum counts as spent.
        costUsd += units(maximumUsd(request))
        continue
      }
      const reading = read(raw, marketRef, run.language)
      costUsd += units(reading.costUsd ?? maximumUsd(request))
      if (!reading.ok) continue
      succeeded++
      if (request.product === 'metrics') {
        const byKey = new Map(reading.rows.map((r) => [fold(r.phrase), r]))
        const keys = plan.keys ?? []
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
        await inLease((tx) => store.upsertMetrics(tx, task.workspaceId, run.market, run.language, rows))
        found += reading.rows.length
        continue
      }
      const provenance: Found['provenance'] =
        request.product === 'domainSnapshot' || request.product === 'gap'
          ? { source: 'competitor', domain: request.domain }
          : {
              source: 'related',
              seed: 'keyword' in request ? request.keyword : (request.keywords[0] ?? ''),
            }
      const rows: Found[] = reading.rows.map((r) => ({ phrase: r.phrase, provenance }))
      found += await save(inLease, task, run, rows)
      const { rows: merged } = merge([], rows)
      const keep = new Set(merged.map((r) => r.key))
      const metrics = reading.rows.flatMap((r) => {
        const key = fold(r.phrase)
        return keep.has(key) ? (metricInput(key, r.phrase, r.stats, at) ?? []) : []
      })
      await inLease((tx) => store.upsertMetrics(tx, task.workspaceId, run.market, run.language, metrics))
    }
    const usd = decimal(costUsd, scale)
    const charged = Math.min(task.maximumCents, costUsd === 0n ? 0 : usdCostCents(usd, plan.eurPerUsd))
    await inLease(async (tx) => {
      await store.finish(
        tx,
        task.id,
        {
          state: succeeded === plan.requests.length ? 'completed' : succeeded ? 'partial' : 'failed',
          chargedCents: charged,
          found,
          issue: succeeded === plan.requests.length ? null : 'provider',
          progress: { costUsd: usd },
        },
        Date.now(),
      )
      await store.settleUsage(tx, task.id, charged)
    })
  }

  // AI fanout: every prompt against every chosen model, metered per request.
  async function fanout(
    task: store.Claimed,
    run: store.RunRow,
    inLease: InLease,
    authorize: () => Promise<boolean>,
  ) {
    const plan = z
      .object({
        models: z.array(
          z.object({ provider: z.string(), model: z.string(), maximumCents: z.int().min(0) }),
        ),
        prompts: z.array(z.object({ text: z.string(), seed: z.string() })),
      })
      .parse(task.plan)
    const profile = deps.profile()
    await inLease((tx) => store.renew(tx, task.id, { dispatched: true }, 0, Date.now()))
    let charged = 0
    let ok = 0
    let failed = 0
    let exposed = 0
    let found = 0
    let index = 0
    for (const prompt of plan.prompts)
      for (const model of plan.models) {
        const id = requestId(task.id, index++)
        if (charged + model.maximumCents > task.maximumCents) {
          failed++
          continue
        }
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
          id,
          authorize,
          deps.send?.ai,
        )
        charged += result.costCents
        if (result.state === 'failed') failed++
        else ok++
        if (result.state !== 'not_exposed') exposed++
        await inLease((tx) =>
          store.insertFanout(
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
          ),
        )
        found += await save(
          inLease,
          task,
          run,
          result.queries.map((phrase) => ({
            phrase,
            provenance: {
              source: 'fanout',
              seed: prompt.seed,
              prompt: prompt.text.slice(0, 400),
              provider: model.provider,
              model: model.model,
            },
          })),
        )
        await inLease((tx) => store.renew(tx, task.id, { charged }, found, Date.now()))
      }
    await inLease((tx) =>
      store.finish(
        tx,
        task.id,
        {
          state: failed === 0 ? 'completed' : ok ? 'partial' : 'failed',
          chargedCents: Math.min(charged, task.maximumCents),
          found,
          issue: ok && !exposed ? 'not_exposed' : failed ? 'provider' : null,
          progress: { charged },
        },
        Date.now(),
      ),
    )
  }

  async function prune() {
    await db.entry((tx) => store.pruneCache(tx, Date.now() - cacheDays * day))
  }
  return { step, prune }
}
