import type { z } from 'zod'
import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  DiscoveryBudget,
  DiscoveryPreview,
  DiscoveryPrice,
  DiscoveryQuote,
  PriceDiscovery,
  QuoteDiscovery,
  metricAge,
  runLimits,
} from '@crawlfoundry/contracts/keyword-discovery'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { bestHit, DomainKeyword } from '@crawlfoundry/contracts/market-snapshots'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  dataSuppliers,
  keywordDiscovery as store,
  settings,
  spendLimits,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { digest, Fault } from './access.ts'
import { requireMarketService } from './market-service.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { ceilingCents, quotePrice, type PriceInput } from './pricing.ts'
import { decimal, units } from './amount.ts'
import { isLinkLogin } from './connect-relay/account.ts'
import { keywordIssue } from '@crawlfoundry/contracts/keywords'
import { products } from './providers/dataforseo-products.ts'
import { discoveryStats, maximumUsd, type DiscoveryRequest } from './providers/dataforseo-discovery.ts'
import { questionOffer } from './discovery-questions.ts'
import { fanoutPrompts, fold } from './keyword-discovery-text.ts'
import { candidateFilter } from './keyword-discovery-enrich.ts'
import { storeDiscoveryRows, type DiscoveryRow } from './keyword-discovery-rows.ts'
import { competitorReuse, relatedComparison, relatedPurchase } from './keyword-discovery-related.ts'
import { secondUnconfirmed } from './purchases/consent.ts'
import { ideasOffer, suppliesIdeas } from './supplier-ideas.ts'
import {
  discoveryAccount,
  discoveryBinding,
  expansionNames,
  hostedBinding,
  metricKeys,
} from './keyword-discovery-grant.ts'
import type { DiscoveryDeps } from './keyword-discovery.ts'

const quoteMinutes = 10
// Quotes per person and minute.
const quotesPerMinute = 20
// Rows of a competitor order without a wish, and the fewest one can ask for.
const competitorRows = 500
const fewestRows = 10
// The supplier sells at most this many rows of one domain per request.
const hostedRows = 1000

// "All results" follows the same filters and order as the candidate table.
// Explicit keys are checked against this run, even across several pages.
async function metricSelection(
  tx: Tx,
  s: Scope,
  run: store.RunRow,
  request: Extract<ReturnType<typeof QuoteDiscovery.parse>, { kind: 'metrics' }>,
) {
  if (request.keys && request.filter) throw new Fault('invalid_request')
  if (!request.keys) return store.candidateList(tx, s.site, run, candidateFilter(request.filter ?? {}))
  const wanted = new Set(request.keys)
  const selected = await store.candidatesByKey(tx, s.site, run, [...wanted])
  if (selected.length !== wanted.size) throw new Fault('not_found')
  return selected
}

async function metricsOrder(
  tx: Tx,
  s: Scope,
  run: store.RunRow,
  request: Purchase<'metrics'>,
  at: number,
) {
  const selected = await metricSelection(tx, s, run, request)
  const pending = new Set(
    (await store.openOrders(tx, s.site, 'metrics'))
      .filter((order) => order.market === run.market && order.language === run.language)
      .flatMap(({ plan }) => metricKeys(plan)),
  )
  const times = await store.metricTimes(
    tx,
    s.site,
    run,
    selected.map((r) => r.key),
  )
  const status = (key: string) => {
    const time = times.get(key)
    return time === undefined ? 'missing' : time < at - metricAge ? 'outdated' : 'current'
  }
  const needed = selected.filter((r) => request.fresh || status(r.key) !== 'current')
  const wanted = needed.filter((r) => !pending.has(r.key))
  const eligible = ({ phrase }: { phrase: string }) => !keywordIssue(phrase, 'metrics')
  const long = wanted.filter((row) => !eligible(row))
  const short = wanted.filter(eligible)
  const buy = short.slice(0, runLimits.metricsPerOrder)
  const metrics = { missing: 0, outdated: 0, current: 0 }
  for (const row of buy) metrics[status(row.key)]++
  const rest = [...long, ...short.slice(buy.length)]
  const omitted = rest.length
    ? {
        count: rest.length,
        phrases: rest.slice(0, runLimits.selection).map((r) => r.phrase),
        reason: long.length ? ('length' as const) : ('purchase' as const),
        ...(long.length && { lengthCount: long.length }),
      }
    : null
  return {
    buy,
    metrics,
    reused: selected.length - needed.length,
    pending: needed.length > wanted.length,
    omitted,
  }
}

type Purchase<K> = Extract<z.output<typeof QuoteDiscovery>, { kind: K }>
// The keywords a purchase of related keywords starts from. Selected candidates
// expand like seeds, and results name them as origin.
async function wantedOf(
  tx: Tx,
  s: Scope,
  run: store.RunRow,
  { seeds, keys, filter }: Purchase<'related'>,
  selected: (keys: string[]) => Promise<string[]>,
) {
  if ([seeds, keys, filter].filter(Boolean).length > 1) throw new Fault('invalid_request')
  if (seeds?.some((seed) => !run.seeds.some((x) => fold(x) === fold(seed))))
    throw new Fault('invalid_request')
  const wanted = keys
    ? await selected(keys)
    : filter
      ? (await store.candidateList(tx, s.site, run, candidateFilter(filter))).map((r) => r.phrase)
      : (seeds ?? run.seeds)
  if (!wanted.length) throw new Fault('invalid_request')
  return wanted
}
function selectedModels(
  request: Purchase<'fanout'>,
  available: Awaited<ReturnType<typeof questionOffer>>['models'],
) {
  const models = request.models.map((m) => {
    const found = available.find((x) => x.provider === m.provider && x.model === m.model)
    if (!found) throw new Fault('invalid_request')
    return found
  })
  if (new Set(models.map((m) => m.provider + '\n' + m.model)).size !== models.length)
    throw new Fault('invalid_request')
  if (request.prompts && request.keys) throw new Fault('invalid_request')
  return models
}

// Own questions, or the generated ones for as many keywords as one purchase takes.
function questionsOf(request: Purchase<'fanout'>, wanted: string[], run: store.RunRow) {
  if (request.prompts)
    return {
      prompts: [...new Set(request.prompts)].map((text) => ({ text, seed: run.seeds[0]! })),
      subjects: [],
      omitted: null,
    }
  const each = fanoutPrompts(['x'], run.language, request.scope).length
  const subjects = wanted.slice(0, Math.floor(runLimits.prompts / each))
  const phrases = wanted.slice(subjects.length)
  return {
    prompts: fanoutPrompts(subjects, run.language, request.scope),
    subjects,
    omitted: phrases.length ? { count: phrases.length, phrases, reason: 'purchase' as const } : null,
  }
}
// What the questions usually cost, rounded up to a cent and never above the maximum.
function usualCents(models: { estimatedEur?: string | undefined }[], prompts: number, maximum: number) {
  if (models.some((m) => m.estimatedEur === undefined)) return null
  const usual = models.reduce((sum, m) => sum + units(m.estimatedEur ?? '0'), 0n)
  return Math.min(maximum, ceilingCents(decimal(usual * BigInt(prompts))))
}

// The price of a discovery offer goes through the shared price path, so every
// channel uses its one markup (cloud 50 %, connect 40 %, self-hosted none).
// Self-hosted installations pay the supplier directly: the binding maximum is
// the supplier exposure, rounded up once for the whole offer.
export function discoveryPrice(input: PriceInput) {
  const offer = quotePrice(input)
  const maximumCents =
    offer.basis.channel === 'selfhost' ? ceilingCents(offer.purchase.totalEur) : offer.maximumCents
  return { offer, maximumCents }
}

// The tightest rest of the registered money limits, null without one.
export async function purchaseRoom(tx: Tx, s: Scope, cents: number) {
  const { limit, limits, blocked } = await spendLimits.purchase(tx, s, cents, 'keywords')
  const budget = DiscoveryBudget.parse({ remainingCents: limit?.remainingCents ?? null, limits })
  return { limit, budget, blocked }
}
export async function budgetOf(tx: Tx, s: Scope): Promise<DiscoveryBudget> {
  return (await purchaseRoom(tx, s, 0)).budget
}
// The limit that stops a purchase of maximumCents: the one with the smallest
// rest among those the maximum exceeds.
export function blockingOf(budget: DiscoveryBudget, maximumCents: number) {
  const over = budget.limits
    .filter((l) => maximumCents > Math.max(0, l.maximumCents - l.usedCents))
    .sort((x, y) => x.maximumCents - x.usedCents - (y.maximumCents - y.usedCents))
  return over[0] ?? null
}

async function storedCompetitor(
  tx: Tx,
  site: string,
  run: store.RunRow,
  request: Purchase<'competitor'>,
  ownDomain: string,
  at: number,
) {
  const { language, market } = run
  if (language !== 'de' && language !== 'en') return null
  const since = new Date(at - metricAge).toISOString().slice(0, 10)
  const snapshot = (domain: string) => store.storedSnapshot(tx, site, domain, market, language, since)
  const stored = await snapshot(request.domain)
  if (!stored) return null
  const own = request.gapOnly ? await snapshot(ownDomain) : null
  if (request.gapOnly && own?.partial !== false) return null
  const ownKeys = new Set(
    (own?.rows ?? []).flatMap((r) => DomainKeyword.safeParse(r).data?.phrase ?? []).map(fold),
  )
  const rows = stored.rows
    .flatMap((r) => DomainKeyword.safeParse(r).data ?? [])
    .filter((r) => !ownKeys.has(fold(r.phrase)))
    .slice(0, request.limit ?? competitorRows)
  return { rows, measuredAt: stored.measuredAt }
}

// Applies supplier or reused rows: candidates with provenance and metrics.
export async function applyRows(
  tx: Tx,
  s: Pick<Scope, 'site'>,
  run: store.RunRow,
  rows: DiscoveryRow[],
  provenance: Record<string, unknown> & { source: string },
  at: number,
  measuredAt: number,
) {
  const result = await storeDiscoveryRows(tx, s.site, run, rows, provenance, at, measuredAt)
  return result.merged
}

export function discoveryQuotes(
  db: Database,
  deps: DiscoveryDeps,
  supportsVolume?: (actor: Principal, site: WorkspaceId) => Promise<boolean>,
) {
  const now = () => Date.now()
  const channelOf = (s: Scope): RateCard['channel'] =>
    deps.channel?.({ org: s.org, site: s.site, customer: s.customer }) ?? 'selfhost'

  // Current tariff of a purchase kind. A changed account, rate or model list
  // starts a new version and invalidates older quotes.
  function tariff(s: Scope) {
    if (channelOf(s) === 'cloud')
      return hostedBinding(deps.hosted?.({ org: s.org, site: s.site, customer: s.customer }))
    const account = deps.profile().dataforseo
    if (!account || account.validUntil <= now() || !account.settings.keywords) return null
    return discoveryBinding(account)
  }

  async function bothAvailable(tx: Tx, s: Scope) {
    const own = deps.profile().dataforseo
    if (channelOf(s) !== 'selfhost' || !own || isLinkLogin(own.settings.login)) return false
    const terms = tariff(s)
    if (!terms?.eurPerUsd || !(await store.discoveryEpoch(tx, terms, 0))) return false
    const offer = await dataSuppliers.offer(tx, s)
    return !!offer && !offer.binding.sale
  }

  async function roomFor(tx: Tx, s: Scope, run: store.RunRow) {
    const used = await store.discoverySize(tx, run.id)
    return runLimits.candidates - used - (await store.plannedRows(tx, s.site, run.id))
  }

  // Rows of a competitor order: the wish, or as many as the operator allows.
  // null: the operator has not enabled domain data. SQL checks the wish again.
  function rowLimit(wish: number | undefined, s: Scope, room: number) {
    const allowed =
      channelOf(s) === 'cloud' ? hostedRows : (deps.profile().dataforseo?.settings.domainRows ?? 0)
    if (allowed < fewestRows) return null
    if (room < (wish ?? fewestRows)) throw new Fault('limit_reached')
    return wish ?? Math.min(competitorRows, allowed, room)
  }

  function usdLines(requests: DiscoveryRequest[]) {
    const lines = new Map<string, { quantity: number; unitPrice: string }>()
    for (const r of requests) {
      const { baseUsd, rowUsd } = products[r.product]
      const req = lines.get(r.product + ':request') ?? { quantity: 0, unitPrice: baseUsd }
      req.quantity += 1
      lines.set(r.product + ':request', req)
      const rows = r.product === 'metrics' ? r.keywords.length : r.limit
      if (rowUsd && rows) {
        const row = lines.get(r.product + ':row') ?? { quantity: 0, unitPrice: rowUsd }
        row.quantity += rows
        lines.set(r.product + ':row', row)
      }
    }
    return [...lines.entries()].map(([id, l]) => ({ id, ...l }))
  }

  async function calculate(
    actor: Principal,
    site: WorkspaceId,
    number: number,
    raw: unknown,
    comparing = false,
  ) {
    const request = QuoteDiscovery.parse(raw)
    const googleQuestions = request.kind === 'related' && request.modes.includes('questions')
    const profile = googleQuestions ? deps.profile().dataforseo : undefined
    const linked = profile && isLinkLogin(profile.settings.login)
    const volumeFilter = googleQuestions && linked && (await supportsVolume?.(actor, site))
    const ai = request.kind === 'fanout' ? await questionOffer(db, deps, actor, site) : null
    const payment = async (tx: Tx, s: Scope) => {
      const source = ai?.channel ?? channelOf(s)
      // The signed installation rate already includes the Connect fee.
      if (googleQuestions && source !== 'cloud' && profile !== deps.profile().dataforseo)
        throw new Fault('conflict')
      const relay = linked && source !== 'cloud'
      const connect =
        relay && profile ? await store.googleQuestionTerms(tx, s, profile.grantId) : ai?.connect
      if ((source === 'connect' || relay) && !connect) throw new Fault('not_configured')
      const channel: RateCard['channel'] = relay ? 'selfhost' : source
      const wallet = channel !== 'selfhost' || !!relay
      return { relay, channel, connect, wallet }
    }
    return async (tx: Tx, s: Scope) => {
      const run = await store.runByNumber(tx, s.site, number)
      if (!run) throw new Fault('not_found')
      const { relay, channel, connect, wallet } = await payment(tx, s)
      const at = now()
      const empty = { lines: [] as DiscoveryQuote['lines'], externalUsd: null, eurPerUsd: null }
      let inProgress: number | undefined
      let availableRows: number | undefined
      let comparison: DiscoveryPreview['comparison']
      const result = async (
        fields: {
          reused: number
          purchased: number
          metrics?: DiscoveryPreview['metrics']
          subjects?: string[]
          omitted?: DiscoveryPreview['omitted']
          emptyCents?: number
          estimatedCents?: number | null
          lines: DiscoveryQuote['lines']
          maximumCents: number
          externalUsd: string | null
          eurPerUsd: string | null
          priceVersion: number
          supplier?: 'seranking'
        },
        plan?: object,
        apply?: () => Promise<number>,
        blocked?: 'unavailable' | 'pending',
      ) => {
        const { budget, limit, blocked: full } = await purchaseRoom(tx, s, fields.maximumCents)
        return {
          run: run.id,
          plan,
          apply,
          preview: DiscoveryPreview.parse({
            ...(inProgress && { inProgress }),
            ...(availableRows !== undefined && { availableRows }),
            ...(comparison && { comparison }),
            previewId: digest(
              JSON.stringify([
                s.site,
                s.org,
                s.customer,
                s.binding,
                s.stamp,
                run.id,
                request,
                fields,
                plan,
              ]),
            ),
            run: run.number,
            kind: request.kind,
            ...fields,
            subjects: fields.subjects ?? [],
            omitted: fields.omitted ?? null,
            estimatedCents: fields.estimatedCents ?? null,
            ...(connect && { connect }),
            payer: wallet ? 'wallet' : 'operator',
            walletCents: wallet ? fields.maximumCents : 0,
            createdAt: at,
            expiresAt: Math.min(at + quoteMinutes * 60000, ai?.expiresAt ?? Infinity),
            budget,
            limit,
            blocked:
              blocked ??
              (full
                ? 'budget'
                : wallet &&
                    fields.maximumCents &&
                    (connect
                      ? fields.maximumCents > connect.availableCents
                      : !(await store.affordable(tx, s, fields.maximumCents)))
                  ? 'balance'
                  : null),
            blocking: limit?.remainingCents == null ? null : blockingOf(budget, fields.maximumCents),
          }),
        }
      }
      const free = (reused: number, apply?: () => Promise<number>, blocked?: 'pending') =>
        result(
          { reused, purchased: 0, ...empty, maximumCents: 0, priceVersion: 1 },
          undefined,
          apply,
          blocked,
        )
      // Supplier purchases: exact USD lines converted once with the stored rate.
      // Phrases of selected candidates. Every key must belong to the run.
      const selected = async (keys: readonly string[]) => {
        const rows = await store.candidatesByKey(tx, s.site, run, [...new Set(keys)])
        if (rows.length !== new Set(keys).size) throw new Fault('not_found')
        const order = new Map(keys.map((k, i) => [k, i]))
        return rows.sort((a, b) => order.get(a.key)! - order.get(b.key)!).map((r) => r.phrase)
      }
      const dataforseo = async (
        requests: DiscoveryRequest[],
        selection: object,
        reused: number,
        subjects: string[] = [],
        omitted: DiscoveryPreview['omitted'] = null,
        metrics?: DiscoveryPreview['metrics'],
      ) => {
        if (request.kind === 'related' || request.kind === 'competitor') {
          const names = new Set(expansionNames({ ...selection, requests }))
          const open = await store.openOrders(tx, s.site, request.kind)
          if (open.some(({ plan }) => expansionNames(plan).some((name) => names.has(name))))
            return free(reused, undefined, 'pending')
        }
        const t = tariff(s)
        if (!t?.eurPerUsd) throw new Fault('not_configured')
        const domainRows = requests.reduce(
          (n, r) => (r.product === 'domainSnapshot' || r.product === 'gap' ? Math.max(n, r.limit) : n),
          0,
        )
        const epoch = await store.discoveryEpoch(tx, t, domainRows)
        if (!epoch) throw new Fault('not_configured')
        const lines = usdLines(requests)
        const { offer, maximumCents } = discoveryPrice({
          priceVersion: t.priceVersion,
          channel,
          currency: 'USD',
          eurPerUnit: t.eurPerUsd,
          lines,
        })
        const emptyPrice = googleQuestions
          ? discoveryPrice({
              priceVersion: t.priceVersion,
              channel,
              currency: 'USD',
              eurPerUnit: t.eurPerUsd,
              lines: lines.filter(({ id }) => id.endsWith(':request')),
            })
          : null
        const own = channel === 'cloud' ? null : deps.profile().dataforseo
        const plan = {
          ...selection,
          ...(googleQuestions && { googleQuestions, subjects }),
          meter: 'dataforseo',
          channel,
          epoch,
          binding: t,
          ...(own && { account: discoveryAccount(own) }),
          priceVersion: t.priceVersion,
          eurPerUsd: t.eurPerUsd,
          requests,
          maximumUsd: requests.map(maximumUsd),
          lines: lines.map((l) => ({ ...l, currency: 'USD' })),
        }
        return result(
          {
            reused,
            subjects,
            omitted,
            ...(metrics && { metrics }),
            ...(emptyPrice && { emptyCents: emptyPrice.maximumCents }),
            purchased: requests.reduce(
              (n, r) => n + (r.product === 'metrics' ? r.keywords.length : r.limit),
              0,
            ),
            // Paid from the balance, the buyer sees the price and never our purchase.
            lines: wallet ? [] : lines.map((l) => ({ ...l, currency: 'USD' as const })),
            maximumCents,
            externalUsd: wallet ? null : offer.purchase.total,
            eurPerUsd: wallet ? null : t.eurPerUsd,
            priceVersion: t.priceVersion,
          },
          plan,
        )
      }

      const related = async (choice: Purchase<'related'>) => {
        const wanted = await wantedOf(tx, s, run, choice, selected)
        // One purchase has one supplier. A program needs the consent for it, and nobody silently
        // takes its place.
        if (choice.rowCap && !choice.supplier) throw new Fault('invalid_request')
        const explicit = choice.supplier
        if (explicit && !(await bothAvailable(tx, s))) throw new Fault('not_configured')
        const second = explicit
          ? explicit === 'seranking'
          : channel === 'selfhost' && !relay && (await suppliesIdeas(tx, s))
        if (
          second &&
          actor.kind !== 'session' &&
          !(await dataSuppliers.shared(tx, s, 'keywordDiscovery'))
        )
          throw secondUnconfirmed()
        const since = at - metricAge
        const kind = second ? 'supplier_ideas' : 'related'
        const history = (source: 'related' | 'supplier_ideas') =>
          store.researchOrders(tx, s.site, source, since, { run: run.id })
        const orders = await history(kind)
        const room = await roomFor(tx, s, run)
        if (comparing && choice.rowCap) availableRows = Math.max(0, room)
        if (comparing && !explicit && actor.kind === 'session' && (await bothAvailable(tx, s))) {
          const other = await history(second ? 'related' : 'supplier_ideas')
          comparison = relatedComparison(
            choice,
            wanted,
            [...orders, ...other],
            room,
            since,
            second ? 'seranking' : 'dataforseo',
          )
        }
        const {
          requests,
          subjects,
          reused,
          omitted,
          inProgress: running,
        } = relatedPurchase(
          choice,
          wanted,
          orders,
          room,
          since,
          second,
          channel === 'cloud' || !linked || volumeFilter === true,
        )
        if (comparing) inProgress = running
        if (!requests.length) {
          // Nothing left to buy, or the run holds as many keywords as it can.
          if (omitted) throw new Fault('limit_reached')
          return free(reused)
        }
        if (second) {
          const offer = await ideasOffer(tx, s, run, requests)
          if (!offer)
            throw new Fault((await settings.preferences(tx, s)).canBuy ? 'not_configured' : 'forbidden')
          const { plan, ...price } = offer
          return result(
            {
              ...(googleQuestions && { emptyCents: 0 }),
              ...{ reused, subjects, omitted, ...price, supplier: 'seranking' },
              ...{ externalUsd: null, eurPerUsd: null },
              purchased: price.lines.reduce((sum, { quantity }) => sum + quantity, 0),
            },
            googleQuestions ? { ...plan, googleQuestions, subjects } : plan,
          )
        }
        return dataforseo(
          requests,
          { market: run.market, language: run.language },
          reused,
          subjects,
          omitted,
        )
      }
      switch (request.kind) {
        case 'metrics': {
          const { buy, metrics, reused, omitted, pending } = await metricsOrder(tx, s, run, request, at)
          if (!buy.length)
            return result(
              { reused, purchased: 0, ...empty, omitted, metrics, maximumCents: 0, priceVersion: 1 },
              undefined,
              undefined,
              pending ? 'pending' : undefined,
            )
          return dataforseo(
            [{ product: 'metrics', keywords: buy.map((r) => r.phrase) }],
            { keys: buy.map((r) => r.key), market: run.market, language: run.language },
            reused,
            [],
            omitted,
            metrics,
          )
        }
        case 'related':
          return related(request)
        case 'competitor': {
          // The address is a domain name for the supplier. It is never fetched here.
          const { domain } = request
          const ownDomain = marketDomain(s.domain)
          if (domain === ownDomain && request.gapOnly) throw new Fault('invalid_request')
          const stored = await storedCompetitor(tx, s.site, run, request, ownDomain, at)
          if (stored) {
            const { rows } = stored
            return free(rows.length, () =>
              applyRows(
                tx,
                s,
                run,
                rows.map((row) => {
                  const hit = bestHit(row, domain, 'organic')
                  return {
                    phrase: row.phrase,
                    stats: discoveryStats(row.stats, row.serpLinks),
                    ...(hit && { rank: hit.position, ...(!hit.cut && { page: hit.url }) }),
                  }
                }),
                { source: 'competitor', domain },
                at,
                stored.measuredAt,
              ),
            )
          }
          const reused = competitorReuse(
            await store.researchOrders(tx, s.site, 'competitor', at - metricAge, { run: run.id }),
            request,
          )
          if (reused !== undefined) return free(reused)
          const t = tariff(s)
          if (!t) throw new Fault('not_configured')
          const limit = rowLimit(request.limit, s, await roomFor(tx, s, run))
          if (limit === null)
            return result(
              { reused: 0, purchased: 0, ...empty, maximumCents: 0, priceVersion: t.priceVersion },
              undefined,
              undefined,
              'unavailable',
            )
          return dataforseo(
            [
              request.gapOnly
                ? { product: 'gap', domain, own: ownDomain, limit }
                : { product: 'domainSnapshot', domain, limit },
            ],
            { market: run.market, language: run.language, domain },
            0,
          )
        }
        case 'fanout': {
          if (!ai?.binding || !ai.models.length) throw new Fault('not_configured')
          const t = ai.binding
          const models = selectedModels(request, ai.models)
          const { prompts, subjects, omitted } = questionsOf(
            request,
            request.keys ? await selected(request.keys) : run.seeds,
            run,
          )
          const lines = models.map((m) => ({
            id: m.provider + ':' + m.model,
            quantity: prompts.length,
            unitPrice: decimal(BigInt(m.maximumCents), 100n),
          }))
          const maximumCents =
            channel === 'connect'
              ? models[0]!.maximumCents * prompts.length
              : discoveryPrice({
                  priceVersion: t.priceVersion,
                  channel,
                  currency: 'EUR',
                  eurPerUnit: '1',
                  lines,
                }).maximumCents
          if (maximumCents > 100000000) throw new Fault('limit_reached')
          const plan = {
            meter: 'ai',
            binding: t,
            channel,
            priceVersion: t.priceVersion,
            models,
            prompts,
            lines: lines.map((l) => ({ ...l, currency: 'EUR' })),
            market: run.market,
            language: run.language,
          }
          return result(
            {
              reused: 0,
              subjects,
              omitted,
              estimatedCents: wallet ? null : usualCents(models, prompts.length, maximumCents),
              purchased: prompts.length * models.length,
              lines: wallet ? [] : lines.map((l) => ({ ...l, currency: 'EUR' as const })),
              maximumCents,
              externalUsd: null,
              eurPerUsd: null,
              priceVersion: t.priceVersion,
            },
            plan,
          )
        }
      }
    }
  }

  // Preparing a price reads the same selection and limits as a quote, but it
  // never spends an offer slot, stores an order or adds available rows.
  async function preview(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const load = await calculate(actor, site, number, raw, true)
    return moduleQuery('keywords', db, actor, site, DiscoveryPreview, async (tx, s) => {
      if (!s.writable) throw new Fault('forbidden')
      return (await load(tx, s)).preview
    })
  }

  async function quote(
    actor: Principal,
    site: WorkspaceId,
    number: number,
    raw: unknown,
    expected?: string,
  ) {
    const load = await calculate(actor, site, number, raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await store.takeUsage(tx, s, quotesPerMinute, 'quote')))
        throw new Fault('rate_limited', { retryAfter: 60 })
      const { run, preview, plan, apply } = await load(tx, s)
      const { previewId, ...value } = preview
      if (value.blocked === 'unavailable') throw new Fault('not_configured')
      if (value.blocked === 'pending') throw new Fault('conflict')
      if (plan && value.kind !== 'fanout') await requireMarketService(db, tx)
      const id = randomUUID()
      if (plan) {
        if (expected !== undefined && (previewId !== expected || value.blocked))
          throw new Fault('conflict')
        const { kind, maximumCents, expiresAt, createdAt } = value
        // The second supplier's plan names the research itself.
        const task =
          value.supplier === 'seranking' ? { run: null, kind: 'supplier_ideas' as const } : { run, kind }
        await store.insertTask(tx, s, { id, ...task, plan, maximumCents, expiresAt }, createdAt)
      } else await apply?.()
      return DiscoveryQuote.parse({ id, ...value, ...(expected !== undefined && { previewId }) })
    })
  }

  // The highest price of a competitor order before a domain is chosen. The
  // supplier price does not depend on the domain. Nothing is stored.
  function price(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const request = PriceDiscovery.parse(raw)
    return moduleQuery('keywords', db, actor, site, DiscoveryPrice, async (tx, s) => {
      const run = await store.runByNumber(tx, s.site, number)
      if (!run) throw new Fault('not_found')
      const channel = channelOf(s)
      if (channel === 'connect') throw new Fault('not_configured')
      const wallet = channel === 'cloud'
      const t = tariff(s)
      const limit = rowLimit(request.limit, s, await roomFor(tx, s, run))
      if (!t?.eurPerUsd || !(await store.discoveryEpoch(tx, t, limit ?? 0)))
        throw new Fault('not_configured')
      if (limit === null)
        return {
          kind: 'competitor' as const,
          maximumCents: 0,
          lines: [],
          externalUsd: '0',
          eurPerUsd: t.eurPerUsd,
          priceVersion: t.priceVersion,
          budget: await budgetOf(tx, s),
          limit: null,
          blocked: 'unavailable' as const,
          blocking: null,
        }
      const domain = marketDomain(s.domain)
      const lines = usdLines([
        request.gapOnly
          ? { product: 'gap', domain, own: domain, limit }
          : { product: 'domainSnapshot', domain, limit },
      ])
      const { offer, maximumCents } = discoveryPrice({
        priceVersion: t.priceVersion,
        channel,
        currency: 'USD',
        eurPerUnit: t.eurPerUsd,
        lines,
      })
      const { budget, limit: cap, blocked } = await purchaseRoom(tx, s, maximumCents)
      return {
        kind: 'competitor' as const,
        maximumCents,
        limit: cap,
        lines: wallet ? [] : lines.map((l) => ({ ...l, currency: 'USD' as const })),
        externalUsd: wallet ? null : offer.purchase.total,
        eurPerUsd: wallet ? null : t.eurPerUsd,
        priceVersion: t.priceVersion,
        budget,
        blocked: blocked
          ? ('budget' as const)
          : wallet && !(await store.affordable(tx, s, maximumCents))
            ? ('balance' as const)
            : null,
        blocking: cap?.remainingCents == null ? null : blockingOf(budget, maximumCents),
      }
    })
  }

  return { quote, preview, price, tariff }
}
