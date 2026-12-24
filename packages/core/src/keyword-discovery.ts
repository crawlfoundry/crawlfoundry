import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  Candidate,
  CandidateDetail,
  CandidatePage,
  CompetitorSuggestions,
  ConfirmDiscovery,
  DiscoveryBudget,
  DiscoveryOrder,
  DiscoveryOrderId,
  DiscoveryOrders,
  DiscoveryReceipt,
  DiscoverySource,
  FanoutMatrix,
  FanoutModels,
  LiveSuggest,
  type LiveSuggestions,
  SaveCandidates,
  SavedCandidates,
  SearchConsoleStarts,
  Topics,
  runLimits,
} from '@crawlfoundry/contracts/keyword-discovery'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { ImportKeywords, Intent, Phrase, importLimit } from '@crawlfoundry/contracts/keywords'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  keywordDiscovery as store,
  keywords,
  localVolume,
  modules,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, workspaceCommand } from './access.ts'
import { checkQuietPurchase } from './account.ts'
import { requireMarketService } from './market-service.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { importKeywords } from './keywords.ts'
import { placeOf } from './market-places.ts'
import type { AutocompleteConfig } from './providers/autocomplete.ts'
import type { InstallationProfile, ProviderScope } from './provider-settings.ts'
import type { MarketSupplier } from './providers/market-supplier.ts'
import type { Transport } from './providers/provider-http.ts'
import type { VisibilityMeter } from './providers/visibility-providers.ts'
import { fanoutModels, queryOrigin } from './keyword-discovery-fanout.ts'
import { candidateDetail, receiptOf } from './keyword-discovery-detail.ts'
import { discoveryRuns, findRun } from './keyword-discovery-runs.ts'
import { fold, opportunity } from './keyword-discovery-text.ts'
import { cacheDays, cacheKey, lookupSuggestions, searchFigures } from './keyword-discovery-sources.ts'
import {
  candidateFilter,
  csv,
  purchasedReading,
  refreshEnrichment,
  stale,
  toCandidate,
} from './keyword-discovery-enrich.ts'
import { applyRows, budgetOf, discoveryQuotes } from './keyword-discovery-quote.ts'
import { logEvent } from './log.ts'
import { limitCode } from './spending.ts'

export { metricInput, purchasedReading, csv } from './keyword-discovery-enrich.ts'
export { discoveryPrice } from './keyword-discovery-quote.ts'

const day = 86400000
// Platforms are no competitors: social networks, video and image sites,
// marketplaces, directories and encyclopedias. Subdomains count as well.
const platformHosts = [
  'facebook.com',
  'instagram.com',
  'youtube.com',
  'tiktok.com',
  'pinterest.com',
  'pinterest.de',
  'linkedin.com',
  'x.com',
  'twitter.com',
  'reddit.com',
  'wikipedia.org',
  'amazon.de',
  'amazon.com',
  'ebay.de',
  'ebay.com',
  'pexels.com',
  'unsplash.com',
  'shutterstock.com',
  'istockphoto.com',
  'gettyimages.com',
  'gettyimages.de',
  'adobe.com',
  'google.com',
  'google.de',
  'yelp.com',
  'yelp.de',
  'gelbeseiten.de',
  'dasoertliche.de',
  'flickr.com',
  'behance.net',
  'vimeo.com',
  'quora.com',
]
// Live suggestions per person and minute, and the longest wait for the
// installation-wide Google pace before a live request gives up.
const livePerMinute = 30
const livePatience = 2000
// One Google suggestion request per 250 ms for the whole installation.
export const suggestionGap = 250

export type DiscoveryDeps = {
  profile: () => InstallationProfile
  autocomplete: () => AutocompleteConfig | undefined
  meter: VisibilityMeter
  // Sales channel of the workspace. Without Connect it is self-hosted.
  channel?: (scope: ProviderScope) => RateCard['channel']
  // The hosted account of the Cloud, paid from the balance of the customer.
  hosted?: ((scope: ProviderScope) => MarketSupplier) | undefined
  // Recorded transports for tests. Production uses the real HTTPS clients.
  send?: { dataforseo?: Transport; autocomplete?: Transport; ai?: Transport } | undefined
}

type Run = store.RunRow
// Paid requests of an order with stored results, and all of them. The plan and
// the counter belong to the worker, an order without them shows no progress.
const Steps = z.object({
  plan: z.union([
    z.object({ requests: z.array(z.unknown()) }).transform((p) => p.requests.length),
    z
      .object({ prompts: z.array(z.unknown()), models: z.array(z.unknown()) })
      .transform((p) => p.prompts.length * p.models.length),
  ]),
  progress: z.object({ delivered: z.int().nonnegative().default(0) }),
})
function stepsOf(t: store.TaskRow) {
  const { data } = Steps.safeParse(t)
  return data && { progress: { done: Math.min(data.progress.delivered, data.plan), total: data.plan } }
}
function order(run: Run, t: store.TaskRow): DiscoveryOrder {
  return DiscoveryOrder.parse({
    id: t.id as DiscoveryOrder['id'],
    run: run.number,
    kind: t.kind as DiscoveryOrder['kind'],
    state: t.state,
    maximumCents: t.maximum_cents,
    chargedCents: t.charged_cents,
    heldCents: t.held_cents,
    heldUntil: t.held_cents > 0 ? t.held_until : null,
    found: t.found,
    createdAt: t.created_at,
    acceptedAt: t.accepted_at,
    finishedAt: t.finished_at,
    issue: t.issue,
    canCancel: t.can_cancel,
    ...stepsOf(t),
  })
}

// place null: nothing is known about the town. retired: nothing new can be bought for it.
async function townOf(tx: Tx, run: Run, place: number) {
  const town = await localVolume.townOf(tx, run.market, place)
  return { place: town ? placeOf(town) : null, retired: town?.retired ?? true }
}

export function keywordDiscoveryService(db: Database, deps: DiscoveryDeps) {
  const now = () => Date.now()
  const quotes = discoveryQuotes(db, deps)

  // Reads a run after its stored enrichment is current. A change since the
  // last refresh (new candidates, saved keywords, six hours) refreshes once.
  async function current<S extends z.ZodType>(
    actor: Principal,
    site: WorkspaceId,
    number: number,
    schema: S,
    load: (tx: Tx, s: Scope, run: Run) => Promise<z.input<S>>,
  ) {
    const state = await moduleQuery(
      'keywords',
      db,
      actor,
      site,
      z.object({ id: z.uuid(), stale: z.boolean() }),
      async (tx, s) => {
        const run = await findRun(tx, s, number)
        return { id: run.id, stale: stale(run, now()) }
      },
    )
    if (state.stale) await refreshEnrichment(db, actor, site, state.id, now())
    return moduleQuery('keywords', db, actor, site, schema, async (tx, s) =>
      load(tx, s, await findRun(tx, s, number)),
    )
  }

  function candidates(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const query = candidateFilter(raw)
    return current(actor, site, number, CandidatePage, async (tx, s, run) => {
      const page = await store.candidatePage(tx, s.site, run, query)
      const sources = Object.fromEntries(
        DiscoverySource.options.map((k) => [k, page.sources[k] ?? 0]),
      ) as Record<string, number>
      // Purchases that delivered candidates, newest first.
      const purchases = (await store.tasks(tx, s.site, run.id))
        .filter((t) => t.kind === 'related' || t.kind === 'competitor' || t.kind === 'fanout')
        .sort((a, b) => b.created_at - a.created_at)
      const delivered = new Map(page.orders.map((o) => [o.id, o.count]))
      const orders = purchases.flatMap((t) =>
        delivered.has(t.id)
          ? [{ id: t.id as DiscoveryOrderId, kind: t.kind as 'related', count: delivered.get(t.id)! }]
          : [],
      )
      return {
        run: run.number,
        total: page.total,
        page: query.page,
        pageSize: query.pageSize,
        rows: page.rows.map(toCandidate),
        counts: {
          tabs: page.tabs,
          sources,
          intents: Object.fromEntries(Intent.options.map((k) => [k, page.intents[k] ?? 0])) as Record<
            Intent,
            number
          >,
          orders,
        },
        terms: page.terms,
        questions: page.questions,
        ...(page.local &&
          query.place !== undefined && {
            local: { ...page.local, ...(await townOf(tx, run, query.place)) },
          }),
      }
    })
  }

  function detail(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    return current(actor, site, number, CandidateDetail, (tx, s, run) =>
      candidateDetail(tx, s, run, raw),
    )
  }

  function receipt(actor: Principal, site: WorkspaceId, number: number, id: string) {
    const orderId = DiscoveryOrderId.parse(id)
    return moduleQuery('keywords', db, actor, site, DiscoveryReceipt, async (tx, s) => {
      if (!(await settings.preferences(tx, s)).canBuy) throw new Fault('forbidden')
      const run = await findRun(tx, s, number)
      const t = await store.task(tx, s.site, orderId)
      if (!t || t.run_id !== run.id || t.kind === 'collect') throw new Fault('not_found')
      return receiptOf(run, t)
    })
  }

  function topics(actor: Principal, site: WorkspaceId, number: number) {
    return current(actor, site, number, Topics, async (tx, s, run) => {
      const stored = await store.topics(tx, s.site, run)
      return {
        run: run.number,
        unassigned: stored.unassigned,
        topics: stored.topics.map((t) => ({
          id: t.id,
          name: t.name.slice(0, 120),
          count: t.members,
          volume: t.measured ? t.volume : null,
          difficulty: t.difficulty,
          measured: t.measured,
          opportunity: opportunity({
            volume: t.measured ? t.volume : null,
            difficulty: t.difficulty,
            position: t.best,
          }),
          examples: t.examples,
        })),
      }
    })
  }

  function fanout(actor: Principal, site: WorkspaceId, number: number) {
    return moduleQuery('keywords', db, actor, site, FanoutMatrix, async (tx, s) => {
      const run = await findRun(tx, s, number)
      const cells = await store.fanoutCells(tx, s.site, run.id)
      const models: { provider: string; model: string }[] = []
      const prompts: { id: number; text: string; seed: string }[] = []
      const modelIndex = (p: string, m: string) => {
        let i = models.findIndex((x) => x.provider === p && x.model === m)
        if (i < 0) i = models.push({ provider: p, model: m }) - 1
        return i
      }
      const promptIndex = (text: string, seed: string) => {
        let i = prompts.findIndex((x) => x.text === text)
        if (i < 0) i = prompts.push({ id: prompts.length, text, seed }) - 1
        return i
      }
      const queries = new Map<
        string,
        {
          key: string
          origin: 'observed' | 'stated'
          query: string
          seen: { prompt: number; model: number }[]
        }
      >()
      const out = cells.map((c) => {
        const prompt = promptIndex(c.prompt, c.seed)
        const model = modelIndex(c.provider, c.model)
        // Observed and stated queries stay apart, also for the same phrase.
        const origin = c.state === 'stated' ? 'stated' : 'observed'
        for (const q of c.queries) {
          const key = fold(q)
          if (!key) continue
          const entry = queries.get(origin + ' ' + key) ?? { key, origin, query: q, seen: [] }
          if (!entry.seen.some((x) => x.prompt === prompt && x.model === model))
            entry.seen.push({ prompt, model })
          queries.set(origin + ' ' + key, entry)
        }
        return { prompt, model, state: c.state, queries: c.queries.length }
      })
      const volumes = await store.volumes(tx, s.site, run, [
        ...new Set([...queries.values()].map((q) => q.key)),
      ])
      return {
        run: run.number,
        models,
        prompts,
        cells: out,
        queries: [...queries.values()].flatMap((q) => {
          const phrase = Candidate.shape.phrase.safeParse(q.query)
          if (!phrase.success) return []
          const volume = volumes.get(q.key) ?? null
          return [{ ...q, query: phrase.data, hasVolume: volume !== null && volume > 0, volume }]
        }),
      }
    })
  }

  function orders(actor: Principal, site: WorkspaceId, number: number) {
    return moduleQuery('keywords', db, actor, site, DiscoveryOrders, async (tx, s) => {
      const run = await findRun(tx, s, number)
      // Whoever only reads the website sees what was found, not what it cost.
      const { canBuy } = await settings.preferences(tx, s)
      const tasks = canBuy ? await store.tasks(tx, s.site, run.id) : []
      return {
        run: run.number,
        orders: tasks.filter((t) => t.kind !== 'collect').map((t) => order(run, t)),
      }
    })
  }

  function confirm(
    actor: Principal,
    site: WorkspaceId,
    number: number,
    key: string,
    raw: unknown,
    quietCents?: number,
  ) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    const consent = ConfirmDiscovery.parse(raw)
    const idem = z.uuid().parse(key)
    // The admission locks the payer, then the module and the website.
    return workspaceCommand(db, actor, site, async (tx, s, queue) => {
      await modules.ensure(tx, s, 'keywords')
      const run = await findRun(tx, s, number)
      const t = await store.task(tx, s.site, consent.id)
      if (!t || t.run_id !== run.id || t.kind === 'collect') throw new Fault('not_found')
      if (t.state === 'quoted') await requireMarketService(db, tx)
      if (t.state === 'quoted' && quietCents !== undefined) {
        if (quietCents !== t.maximum_cents) throw new Fault('conflict')
        await checkQuietPurchase(tx, quietCents, t.maximum_cents)
      }
      // A changed tariff since the quote never buys at the old price.
      const tariff = quotes.tariff(t.plan.meter === 'dataforseo' ? 'dataforseo' : 'ai', s)
      if (t.state === 'quoted' && !tariff && t.plan.channel !== 'selfhost')
        throw new Fault('unavailable')
      if (t.state === 'quoted' && (!tariff || tariff.priceVersion !== t.plan.priceVersion))
        throw new Fault('conflict')
      const decision = await store.admit(tx, s, t.id, idem, consent.maximumCents, consent.priceVersion)
      if (decision === 'not_found') throw new Fault('not_found')
      if (decision === 'limit') throw new Fault(await limitCode(tx, consent.maximumCents))
      if (decision === 'channel') throw new Fault('unavailable')
      if (decision === 'conflict' || decision === 'expired') throw new Fault('conflict')
      if (decision === 'ok')
        await store.enqueue(tx, queue, { id: t.id, workspaceId: s.site, organizationId: s.org })
      return order(run, (await store.task(tx, s.site, t.id))!)
    })
  }

  // Selectable fanout models. Members see names and maximums, never keys.
  function models(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, FanoutModels, () =>
      Promise.resolve({
        models: fanoutModels(deps.profile()).map((m) => ({
          label: m.label,
          provider: m.provider,
          model: m.model,
          maximumCents: m.maximumCents,
          exposesQueries: queryOrigin(m.provider, m.model).startsWith('observed'),
          queryOrigin: queryOrigin(m.provider, m.model),
        })),
      }),
    )
  }
  // Free starting points without a seed: the Search Console queries with the
  // most clicks and those on positions 8 to 20.
  function starts(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, SearchConsoleStarts, async (tx, s) => {
      const search = await store.searchQueries(tx, s.site)
      const rows = (search?.rows ?? []).flatMap((r) => {
        const phrase = Phrase.safeParse(r.name.replace(/["“”]/gu, '').trim()).data
        return phrase ? [{ phrase, ...searchFigures(r) }] : []
      })
      const top = [...rows]
        .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
        .filter((r) => r.clicks > 0 || r.impressions > 0)
        .slice(0, 25)
      const near = rows
        .filter((r) => r.position !== null && r.position >= 8 && r.position <= 20)
        .sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks)
        .slice(0, 25)
      return {
        source: rows.length ? ('search_console' as const) : ('none' as const),
        fetchedAt: rows.length ? (search?.fetchedAt ?? null) : null,
        period: rows.length ? (search?.period ?? null) : null,
        queries: rows.length,
        top,
        near,
      }
    })
  }

  // Known competitors of the website from data already stored. Free.
  function competitors(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, CompetitorSuggestions, async (tx, s) => ({
      domain: s.domain,
      competitors: (
        await store.competitorSuggestions(tx, s.site, marketDomain(s.domain), platformHosts, 50)
      ).flatMap((r) => {
        const domain = WebsiteDomain.safeParse(r.domain).data
        if (!domain) return []
        return [
          {
            domain,
            label: r.label,
            origins: r.origins as CompetitorSuggestions['competitors'][number]['origins'],
            keywords: r.keywords,
            shared: r.shared,
            best: r.best,
            analyzedAt: r.analyzed && /^\d{4}-\d{2}-\d{2}$/.test(r.analyzed) ? r.analyzed : null,
          },
        ]
      }),
    }))
  }

  function budget(actor: Principal, site: WorkspaceId) {
    return moduleQuery('keywords', db, actor, site, DiscoveryBudget, (tx, s) => budgetOf(tx, s))
  }

  // Live suggestions while typing: base autocomplete only, cached for 7 days
  // installation-wide, 30 lookups per person and minute and one shared pace
  // for the whole installation.
  async function live(actor: Principal, site: WorkspaceId, raw: unknown): Promise<LiveSuggestions> {
    const input = LiveSuggest.parse(raw)
    const config = deps.autocomplete()
    if (!config) throw new Fault('unavailable')
    const key = cacheKey(config, input.phrase, input.language, input.market)
    const hit = await moduleCommand('keywords', db, actor, site, async (tx, s) => {
      const found = await store.cached(tx, key, now() - cacheDays * day)
      if (found) return { found }
      if (!(await store.takeUsage(tx, s, livePerMinute, 'live')))
        throw new Fault('rate_limited', { retryAfter: 60 })
      const wait = await store.takeSlot(tx, suggestionGap, livePatience)
      if (wait === null) throw new Fault('rate_limited', { retryAfter: 1 })
      return { wait }
    })
    if ('found' in hit) return { suggestions: hit.found.slice(0, 20), cached: true }
    if (hit.wait > 0) await new Promise((resolve) => setTimeout(resolve, hit.wait))
    let suggestions: string[]
    try {
      suggestions = await lookupSuggestions(
        config,
        input.phrase,
        input.language,
        input.market,
        deps.send?.autocomplete,
      )
    } catch {
      // The lookup error can carry the address of a gateway. Only the event is logged.
      logEvent('warn', 'discovery.live_lookup_failed')
      throw new Fault('unavailable')
    }
    await db.entry((tx) => store.cache(tx, key, suggestions, now()))
    return { suggestions: suggestions.slice(0, 20), cached: false }
  }

  // Saves candidates through the existing keyword import, 200 at a time.
  async function save(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const input = SaveCandidates.parse(raw)
    const { run, rows } = await moduleQuery(
      'keywords',
      db,
      actor,
      site,
      z.object({ run: z.custom<Run>(), rows: z.array(z.custom<store.CandidateRow>()) }),
      async (tx, s) => {
        const run = await findRun(tx, s, number)
        return { run, rows: await store.candidatesByKey(tx, s.site, run, [...new Set(input.keys)]) }
      },
    )
    if (rows.length !== new Set(input.keys).size) throw new Fault('not_found')
    if (run.language !== 'de' && run.language !== 'en')
      return SavedCandidates.parse({
        added: 0,
        existing: 0,
        skipped: rows.length,
        reason: 'language_unsupported',
        measured: 0,
      })
    let added = 0
    let existing = 0
    let measured = 0
    const origin = (sources: string[]) =>
      sources.includes('search_console')
        ? 'search_console'
        : sources.includes('audit')
          ? 'audit'
          : sources.includes('competitor')
            ? 'domains'
            : sources.includes('autocomplete') || sources.includes('questions')
              ? 'autocomplete'
              : 'manual'
    const groups = new Map<string, store.CandidateRow[]>()
    for (const row of rows) {
      const o = origin(row.sources)
      groups.set(o, [...(groups.get(o) ?? []), row])
    }
    for (const [source, members] of groups)
      for (let i = 0; i < members.length; i += importLimit) {
        const batch = members.slice(i, i + importLimit)
        const request = (withMetrics: boolean) =>
          ImportKeywords.parse({
            market: run.market,
            language: run.language,
            device: 'desktop',
            location: null,
            engine: 'google',
            source,
            list: input.list,
            tracked: input.tracked,
            maximumCents: 0,
            entries: batch.map((r) => {
              const metrics = withMetrics ? purchasedReading(r) : null
              return metrics
                ? { phrase: r.phrase, topic: null, metrics }
                : { phrase: r.phrase, topic: null }
            }),
          })
        const withMetrics = batch.filter((r) => purchasedReading(r)).length
        // A keyword with a newer or conflicting reading keeps its timeline:
        // the batch is saved again without readings.
        const result = await importKeywords(db, actor, site, request(true)).catch(
          async (error: unknown) => {
            if (!withMetrics || !(error instanceof Fault) || error.code !== 'conflict') throw error
            return { ...(await importKeywords(db, actor, site, request(false))), unmeasured: true }
          },
        )
        if (!('unmeasured' in result)) measured += withMetrics
        added += result.changed
        existing += batch.length - result.changed
      }
    // The saved state of the run changed. Its enrichment refreshes on the next read.
    await moduleCommand('keywords', db, actor, site, (tx, s) =>
      store.updateRun(tx, s.site, run.id, {}, now()),
    )
    return SavedCandidates.parse({ added, existing, skipped: 0, reason: null, measured })
  }

  async function exportCsv(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const query = candidateFilter({ ...(raw as object), page: 1, pageSize: runLimits.pageSize })
    const { rows, town } = await current(
      actor,
      site,
      number,
      z.object({ rows: z.array(z.custom<store.CandidateRow>()), town: z.string().optional() }),
      async (tx, s, run) => {
        const selected = await store.candidateList(tx, s.site, run, query)
        const allowed = await keywords.discoveryExportKeys(
          tx,
          s,
          run.id,
          selected.map((row) => row.key),
        )
        const { place } =
          query.place === undefined ? { place: null } : await townOf(tx, run, query.place)
        return {
          rows: selected.filter((row) => allowed.has(row.key)),
          ...(place && { town: place.town }),
        }
      },
    )
    return csv(rows.map(toCandidate), town)
  }

  return {
    ...discoveryRuns(db, deps),
    candidates,
    detail,
    topics,
    fanout,
    orders,
    quote: quotes.quote,
    preview: quotes.preview,
    price: quotes.price,
    receipt,
    confirm,
    budget,
    models,
    starts,
    competitors,
    live,
    save,
    exportCsv,
    applyRows,
  }
}
export type KeywordDiscovery = ReturnType<typeof keywordDiscoveryService>
