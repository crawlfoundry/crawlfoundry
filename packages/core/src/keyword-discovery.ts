import { directMarkets } from './providers/dataforseo-questions.ts'
import type { CheckAccounts } from './domain-checks.ts'
import { broaderSeed, discoveryPage } from './keyword-discovery-groups.ts'
import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { QuestionSources } from '@crawlfoundry/contracts/connect-link'
import { clientOf, isLinkLogin, LinkSecret } from './connect-relay/account.ts'
import {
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
  LiveSuggestions,
  StartMarket,
  SearchConsoleStarts,
  Topics,
  runLimits,
} from '@crawlfoundry/contracts/keyword-discovery'
import { SupplierFailure } from '@crawlfoundry/contracts/data-suppliers'
import { researchCsv } from '@crawlfoundry/contracts/research'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { Intent } from '@crawlfoundry/contracts/keywords'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  keywordDiscovery as store,
  keywords,
  localVolume,
  modules,
  settings,
  suggestions as suggestionStore,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, requireBuyer, resolveScope, workspaceCommand } from './access.ts'
import { checkQuietPurchase } from './account.ts'
import { requireMarketService } from './market-service.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { placeOf } from './market-places.ts'
import type { AutocompleteConfig } from './providers/autocomplete.ts'
import type { InstallationProfile, ProviderScope } from './provider-settings.ts'
import type { MarketSupplier } from './providers/market-supplier.ts'
import type { Transport } from './providers/provider-http.ts'
import type { VisibilityMeter } from './providers/visibility-providers.ts'
import type { TextAccess } from './connect-texts.ts'
import { questionOffer } from './discovery-questions.ts'
import { queryOrigin } from './keyword-discovery-fanout.ts'
import { candidateDetail, receiptOf } from './keyword-discovery-detail.ts'
import { currentRun, discoveryRuns, findRun } from './keyword-discovery-runs.ts'
import { saveCandidates } from './keyword-discovery-save.ts'
import { fanoutMatrix, runTopics, searchStarts } from './keyword-discovery-views.ts'
import { cacheDays, cacheKey, lookupSuggestions } from './keyword-discovery-sources.ts'
import { candidateFilter, toCandidate } from './keyword-discovery-enrich.ts'
import { applyRows, budgetOf, discoveryQuotes } from './keyword-discovery-quote.ts'
import { expansionNames, metricKeys } from './keyword-discovery-grant.ts'
import { coveredPlan } from './keyword-discovery-related.ts'
import { logEvent } from './log.ts'
import { limitCode } from './spending.ts'
import { ideaNames } from './supplier-ideas.ts'
import {
  mergeQuestions,
  questionQueries,
  requireSuggestions,
  suggestionGap,
  suggestionTransport,
} from './suggestions.ts'

export { metricInput, purchasedReading } from './keyword-discovery-enrich.ts'
export { fold as foldPhrase } from './keyword-discovery-text.ts'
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
export { suggestionGap }

export type DiscoveryDeps = {
  checkAccounts?: CheckAccounts
  profile: () => InstallationProfile
  autocomplete: () => AutocompleteConfig | undefined
  meter: VisibilityMeter
  connect?: TextAccess
  // Sales channel of the workspace. Without Connect it is self-hosted.
  channel?: (scope: ProviderScope) => RateCard['channel']
  // The hosted account of the Cloud, paid from the balance of the customer.
  hosted?: ((scope: ProviderScope) => MarketSupplier) | undefined
  // Recorded transports for tests. Production uses the real HTTPS clients.
  send?:
    | { dataforseo?: Transport; seranking?: Transport; autocomplete?: Transport; ai?: Transport }
    | undefined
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
  progress: z.object({
    delivered: z.int().nonnegative().default(0),
    asked: z.int().nonnegative().default(0),
    reason: SupplierFailure.nullish().catch(null),
  }),
})
function metricNames(plan: store.TaskRow['plan']) {
  return metricKeys(plan).map((key) => JSON.stringify([plan.market, plan.language, key]))
}

async function checkPurchase(tx: Tx, s: Scope, run: Run, task: store.TaskRow) {
  const { kind } = task
  const expansion = kind === 'related' || kind === 'competitor'
  if (kind === 'metrics' || kind === 'supplier_ideas' || expansion) {
    const namesOf = expansion ? expansionNames : kind === 'metrics' ? metricNames : ideaNames
    const names = new Set(namesOf(task.plan))
    const others = await store.researchOrders(tx, s.site, kind, task.created_at, { except: task.id })
    for (const other of others) {
      const plan = coveredPlan(other)
      if (plan && namesOf(plan).some((name) => names.has(name))) throw new Fault('conflict')
    }
  }
  if (expansion || kind === 'supplier_ideas') {
    const planned = await store.plannedRows(tx, s.site, run.id)
    if (planned + (await store.discoverySize(tx, run.id)) > runLimits.candidates)
      throw new Fault('conflict')
  }
}

// People see what was bought. Who delivered it is a detail of the order.
const kindOf = (t: store.TaskRow) =>
  (t.kind === 'supplier_ideas' ? 'related' : t.kind) as DiscoveryOrder['kind']
function stepsOf(t: store.TaskRow) {
  const { data } = Steps.safeParse(t)
  if (!data) return undefined
  const { delivered, asked, reason } = data.progress
  const second = t.kind === 'supplier_ideas'
  return {
    progress: { done: Math.min(second ? asked : delivered, data.plan), total: data.plan },
    ...(second && { supplier: 'seranking' as const, ...(reason && { reason }) }),
  }
}
function order(run: Run, t: store.TaskRow): DiscoveryOrder {
  return DiscoveryOrder.parse({
    id: t.id as DiscoveryOrder['id'],
    run: run.number,
    kind: kindOf(t),
    state: t.state,
    maximumCents: t.maximum_cents,
    chargedCents: t.charged_cents,
    heldCents: t.held_cents,
    heldUntil: t.held_cents > 0 ? t.held_until : null,
    found: t.found,
    ...(t.plan.googleQuestions === true && {
      googleQuestions: true,
      ...(t.state === 'completed' &&
        !t.progress.hasDemand && {
          broaderSeed: broaderSeed(t.plan.subjects, run),
        }),
    }),
    createdAt: t.created_at,
    acceptedAt: t.accepted_at,
    finishedAt: t.finished_at,
    issue: t.issue,
    canCancel: t.can_cancel,
    ...stepsOf(t),
    ...t.account_issue,
  })
}

// place null: nothing is known about the town. retired: nothing new can be bought for it.
async function townOf(tx: Tx, run: Run, place: number) {
  const town = await localVolume.townOf(tx, run.market, place)
  return { place: town ? placeOf(town) : null, retired: town?.retired ?? true }
}

export function keywordDiscoveryService(db: Database, deps: DiscoveryDeps) {
  const now = () => Date.now()
  async function supportsVolume(actor: Principal, site: WorkspaceId): Promise<boolean> {
    // Older relay clients have no capability lookup.
    const features: {
      candidates: typeof candidates
      questionSources?: (actor: Principal, site: WorkspaceId) => Promise<{ googleQuestions: boolean }>
    } = service
    return (await features.questionSources?.(actor, site))?.googleQuestions === true
  }
  const quotes = discoveryQuotes(db, deps, supportsVolume)

  function candidates(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const query = candidateFilter(raw)
    return currentRun(db, actor, site, number, CandidatePage, async (tx, s, run) => {
      const page = await discoveryPage(tx, s.site, run, query)
      const sources = Object.fromEntries(
        DiscoverySource.options.map((k) => [k, page.sources[k] ?? 0]),
      ) as Record<DiscoverySource, number>
      // Purchases that delivered candidates, newest first.
      const purchases = (await store.tasks(tx, s.site, run.id))
        .filter((t) => ['related', 'competitor', 'fanout'].includes(kindOf(t)))
        .sort((a, b) => b.created_at - a.created_at)
      const delivered = new Map(page.orders.map((o) => [o.id, o.count]))
      const orders = purchases.flatMap((t) =>
        delivered.has(t.id)
          ? [{ id: t.id as DiscoveryOrderId, kind: kindOf(t) as 'related', count: delivered.get(t.id)! }]
          : [],
      )
      return {
        run: run.number,
        total: page.total,
        page: query.page,
        pageSize: query.pageSize,
        rows: page.rows,
        ...('groups' in page && { groups: page.groups }),
        counts: {
          excluded: page.excluded,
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
    return currentRun(db, actor, site, number, CandidateDetail, (tx, s, run) =>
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

  const topics = (actor: Principal, site: WorkspaceId, number: number) =>
    currentRun(db, actor, site, number, Topics, runTopics)
  const fanout = (actor: Principal, site: WorkspaceId, number: number) =>
    moduleQuery('keywords', db, actor, site, FanoutMatrix, async (tx, s) =>
      fanoutMatrix(tx, s, await findRun(tx, s, number)),
    )

  function orders(actor: Principal, site: WorkspaceId, number: number) {
    return moduleQuery('keywords', db, actor, site, DiscoveryOrders, async (tx, s) => {
      const run = await findRun(tx, s, number)
      // Whoever only reads the website sees what was found, not what it cost. Only owners
      // connect a program, and they see every purchase.
      const canBuy =
        actor.kind === 'session'
          ? (await settings.preferences(tx, s)).canBuy
          : actor.kind === 'api' || actor.kind === 'mcp'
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
    requireBuyer(actor)
    const consent = ConfirmDiscovery.parse(raw)
    const idem = z.uuid().parse(key)
    // The admission locks the payer, then the module and the website.
    return workspaceCommand(db, actor, site, async (tx, s, queue) => {
      await modules.ensure(tx, s, 'keywords')
      const run = await findRun(tx, s, number)
      const t = await store.task(tx, s.site, consent.id)
      if (!t || t.run_id !== run.id || t.kind === 'collect') throw new Fault('not_found')
      if (t.state === 'quoted' && t.kind !== 'fanout') await requireMarketService(db, tx)
      if (t.state === 'quoted' && quietCents !== undefined) {
        if (quietCents !== t.maximum_cents) throw new Fault('conflict')
        await checkQuietPurchase(tx, quietCents, t.maximum_cents)
      }
      // A changed tariff since the quote never buys at the old price.
      // The database checks account and price of the second supplier itself (data.supplier_funded).
      const tariff = t.kind === 'supplier_ideas' || t.kind === 'fanout' ? t.plan : quotes.tariff(s)
      if (t.state === 'quoted' && !tariff && t.plan.channel !== 'selfhost')
        throw new Fault('not_configured')
      if (t.state === 'quoted' && (!tariff || tariff.priceVersion !== t.plan.priceVersion))
        throw new Fault('conflict')
      const decision = await store.admit(tx, s, t.id, idem, consent.maximumCents, consent.priceVersion)
      if (decision === 'not_found') throw new Fault('not_found')
      if (decision === 'limit') throw new Fault(await limitCode(tx, consent.maximumCents))
      if (decision === 'channel') throw new Fault('not_configured')
      if (decision === 'conflict' || decision === 'expired') throw new Fault('conflict')
      if (decision === 'ok') {
        await checkPurchase(tx, s, run, t)
        // Every admission needs a delivery. Only the server can claim AI tasks.
        await store.enqueue(tx, queue, { id: t.id, workspaceId: s.site, organizationId: s.org })
      }
      return order(run, (await store.task(tx, s.site, t.id))!)
    })
  }

  async function directSources(
    actor: Principal,
    site: WorkspaceId,
    visibility: Principal,
  ): Promise<QuestionSources> {
    const account = deps.profile().dataforseo
    const empty: QuestionSources = {
      googleQuestions: !!account?.settings.keywords || !!deps.hosted,
      aiMarkets: [],
      aiUnavailable: 'unavailable',
    }
    const scope = async () => {
      const org = await moduleQuery('keywords', db, actor, site, z.string(), (_, s) =>
        Promise.resolve(s.org),
      )
      const same = await moduleQuery('visibility', db, visibility, site, z.boolean(), (_, s) =>
        Promise.resolve(s.org === org),
      )
      if (!same) throw new Fault('forbidden')
      return deps.checkAccounts?.(org)
    }
    const source = await scope()
    if (!source?.ai || source.relay || !source.config.dataforseo || source.config.validUntil <= now())
      return empty
    const aiMarkets = await directMarkets(
      source.config.dataforseo,
      deps.send?.dataforseo ?? source.send,
    ).catch(() => [])
    const current = await scope()
    if (!current?.ai || current.scope !== source.scope || current.config.validUntil <= now())
      return empty
    return {
      googleQuestions: !!account?.settings.keywords || !!deps.hosted,
      aiMarkets,
      ...(!aiMarkets.length && { aiUnavailable: 'unavailable' as const }),
    }
  }
  async function questionSources(actor: Principal, site: WorkspaceId, visibility?: Principal) {
    const empty: QuestionSources = { googleQuestions: false, aiMarkets: [] }
    const account = deps.profile().dataforseo
    const link = account?.opened && isLinkLogin(account.settings.login) ? account.grantId : null
    if (!link && visibility) return directSources(actor, site, visibility)
    const access = async () => {
      const offered = (who: Principal, feature: 'keywords' | 'visibility') =>
        moduleQuery(feature, db, who, site, z.boolean(), async (tx, s) =>
          link ? store.questionSource(tx, s, link, feature === 'visibility') : false,
        )
      const google = await offered(actor, 'keywords')
      const ai = !!visibility && (await offered(visibility, 'visibility'))
      const current = deps.profile().dataforseo
      if (
        !current?.opened ||
        current.settings.login !== account?.settings.login ||
        current.grantId !== link ||
        current.validUntil <= now()
      )
        return { google: false, ai: false }
      return { google: google && !!current.settings.keywords, ai: ai && !!current.checkAi }
    }
    const allowed = await access()
    if (!account || !link || account.validUntil <= now() || (!allowed.ai && !allowed.google))
      return empty
    let reply: QuestionSources | null
    try {
      const key = LinkSecret.parse(JSON.parse(account.password))
      if (key.link !== link) throw new Fault('unavailable')
      const timeout = 15_000
      const deadline = now() + timeout
      const signal = AbortSignal.timeout(timeout)
      reply = await clientOf(account.password, key).questionSources(allowed.ai, signal)
      if (signal.aborted || now() >= deadline) throw new Fault('unavailable')
    } catch {
      if (!visibility) throw new Fault('unavailable')
      return { ...empty, aiUnavailable: 'unavailable' as const }
    }
    const current = await access()
    if (!reply && allowed.ai && current.ai) return { ...empty, aiUnavailable: 'unavailable' as const }
    if (!reply || account.validUntil <= now()) return empty
    return {
      googleQuestions: allowed.google && current.google && reply.googleQuestions,
      aiMarkets: allowed.ai && current.ai ? reply.aiMarkets : [],
      ...(current.ai &&
        allowed.ai &&
        (reply.aiUnavailable || !reply.aiMarkets.length) && { aiUnavailable: 'unavailable' as const }),
    }
  }

  // Selectable fanout models. Members see names and maximums, never keys.
  async function models(actor: Principal, site: WorkspaceId) {
    const offer = await questionOffer(db, deps, actor, site)
    return FanoutModels.parse({
      ...(!offer.models.length && { unavailable: offer.reason }),
      models: offer.models.map((m) => {
        const origin = offer.channel === 'connect' ? 'stated' : queryOrigin(m.provider, m.model)
        return {
          label: m.label,
          provider: m.provider,
          model: m.model,
          maximumCents: offer.display(m),
          exposesQueries: origin.startsWith('observed'),
          queryOrigin: origin,
        }
      }),
    })
  }
  const starts = (actor: Principal, site: WorkspaceId, region?: StartMarket) =>
    moduleQuery('keywords', db, actor, site, SearchConsoleStarts, (tx, s) =>
      searchStarts(tx, s, region && StartMarket.parse(region)),
    )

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
    if (!config) throw new Fault('not_configured')
    const key = cacheKey(config, input.phrase, input.language, input.market)
    const admit = async (tx: Tx, s: Scope) => {
      const state = await suggestionStore.state(tx)
      if (!state.enabled) throw new Fault('not_configured')
      const found = await store.cached(tx, key, now() - cacheDays * day)
      if (found) return { found }
      requireSuggestions(state)
      if (!(await store.takeUsage(tx, s, livePerMinute, 'live')))
        throw new Fault('rate_limited', { retryAfter: 60 })
      const wait = await store.takeSlot(tx, suggestionGap, livePatience)
      if (wait === null) throw new Fault('rate_limited', { retryAfter: 1 })
      return { wait }
    }
    // A program needs no more than the right to read: nothing of the website changes.
    const hit = await (actor.kind === 'session'
      ? moduleCommand('keywords', db, actor, site, admit)
      : db.write(actor, async (tx) => {
          const s = await resolveScope(tx, site, 'read')
          await modules.ensure(tx, s, 'keywords')
          return admit(tx, s)
        }))
    if ('found' in hit) return { suggestions: hit.found.slice(0, 20), cached: true }
    if (hit.wait > 0) await new Promise((resolve) => setTimeout(resolve, hit.wait))
    let suggestions: string[]
    try {
      suggestions = await lookupSuggestions(
        config,
        input.phrase,
        input.language,
        input.market,
        suggestionTransport(db.entry, config, deps.send?.autocomplete),
      )
    } catch {
      // The lookup error can carry the address of a gateway. Only the event is logged.
      requireSuggestions(await db.entry(suggestionStore.state))
      logEvent('warn', 'discovery.live_lookup_failed')
      throw new Fault('unavailable')
    }
    await db.entry((tx) => store.cache(tx, key, suggestions, now()))
    return { suggestions: suggestions.slice(0, 20), cached: false }
  }

  // Questions people type around a phrase, from the same suggestions.
  async function questions(actor: Principal, site: WorkspaceId, input: LiveSuggest) {
    const { language, market } = input
    if (language !== 'de' && language !== 'en') return live(actor, site, input)
    const queries = questionQueries({
      phrase: input.phrase,
      language,
      market,
      vertical: 'web',
    })
    const outputs = []
    for (const { phrase } of queries) outputs.push(await live(actor, site, { ...input, phrase }))
    const merged = mergeQuestions(
      queries,
      outputs.map((output) => ({ source: 'autocomplete' as const, ...output })),
    )
    return LiveSuggestions.parse({
      suggestions: merged.suggestions.slice(0, 20),
      cached: merged.cached,
    })
  }

  // By key or by the filter of the table. A filter needs the current own positions.
  const save = (actor: Principal, site: WorkspaceId, number: number, raw: unknown) =>
    saveCandidates(db, actor, site, number, raw)

  async function exportFile(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const query = candidateFilter({ ...(raw as object), page: 1, pageSize: runLimits.pageSize })
    const { rows, town, omitted } = await currentRun(
      db,
      actor,
      site,
      number,
      z.object({
        rows: z.array(z.custom<store.CandidateRow>()),
        town: z.string().optional(),
        omitted: z.int().nonnegative(),
      }),
      async (tx, s, run) => {
        await keywords.exportingQuestions(tx)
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
          omitted: selected.length - allowed.size,
          ...(place && { town: place.town }),
        }
      },
    )
    return { text: researchCsv(rows.map(toCandidate), town), omitted }
  }

  const service = {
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
    questionSources,
    models,
    starts,
    competitors,
    // Whether this installation has a source for suggestions.
    suggests: async () => !!deps.autocomplete() && (await db.entry(suggestionStore.state)).enabled,
    live,
    questions,
    save,
    exportFile,
    exportCsv: async (...args: Parameters<typeof exportFile>) => (await exportFile(...args)).text,
    applyRows,
  }
  return service
}
export type KeywordDiscovery = ReturnType<typeof keywordDiscoveryService>

// Capabilities only get the database of their call. The server names the service behind it once.
const offered = new WeakMap<Database, KeywordDiscovery>()
export function offerResearch(db: Database, deps: DiscoveryDeps) {
  offered.set(db, keywordDiscoveryService(db, deps))
}
export function researchOf(db: Database) {
  const service = offered.get(db)
  if (!service) throw new Error('Keyword research is not set up for this database')
  return service
}
