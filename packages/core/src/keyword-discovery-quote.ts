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
  runLimits,
} from '@crawlfoundry/contracts/keyword-discovery'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { DomainKeyword } from '@crawlfoundry/contracts/market-snapshots'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import {
  dataSuppliers,
  keywordDiscovery as store,
  settings,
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
import { products } from './providers/dataforseo-products.ts'
import { maximumUsd, type DiscoveryRequest } from './providers/dataforseo-discovery.ts'
import { fanoutModels } from './keyword-discovery-fanout.ts'
import { fanoutPrompts, fold } from './keyword-discovery-text.ts'
import { candidateFilter } from './keyword-discovery-enrich.ts'
import { storeDiscoveryRows } from './keyword-discovery-rows.ts'
import { relatedPurchase } from './keyword-discovery-related.ts'
import { secondUnconfirmed } from './purchases/consent.ts'
import { ideasOffer, suppliesIdeas } from './supplier-ideas.ts'
import { discoveryAccount, discoveryBinding, hostedBinding } from './keyword-discovery-grant.ts'
import type { DiscoveryDeps } from './keyword-discovery.ts'

const day = 86400000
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
  if (request.filter) return store.candidateList(tx, s.site, run, candidateFilter(request.filter))
  if (!request.keys) return store.candidateKeys(tx, s.site, run.id)
  const wanted = new Set(request.keys)
  const selected = await store.candidatesByKey(tx, s.site, run, [...wanted])
  if (selected.length !== wanted.size) throw new Fault('not_found')
  return selected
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
// Own questions, or the generated ones for as many keywords as one purchase takes.
function questionsOf(request: Purchase<'fanout'>, wanted: string[], run: store.RunRow) {
  if (request.prompts)
    return {
      prompts: request.prompts.map((text) => ({ text, seed: run.seeds[0]! })),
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
export async function budgetOf(tx: Tx, s: Scope): Promise<DiscoveryBudget> {
  const limits = (await store.limits(tx, s)).map((l) => ({
    ...l,
    maximumCents: Math.min(l.maximumCents, 2147483647),
    usedCents: Math.min(l.usedCents, 2147483647),
  }))
  const rests = limits.map((l) => Math.max(0, l.maximumCents - l.usedCents))
  return DiscoveryBudget.parse({ remainingCents: rests.length ? Math.min(...rests) : null, limits })
}
// The limit that stops a purchase of maximumCents: the one with the smallest
// rest among those the maximum exceeds.
export function blockingOf(budget: DiscoveryBudget, maximumCents: number) {
  const over = budget.limits
    .filter((l) => maximumCents > Math.max(0, l.maximumCents - l.usedCents))
    .sort((x, y) => x.maximumCents - x.usedCents - (y.maximumCents - y.usedCents))
  return over[0] ?? null
}

// Applies supplier or reused rows: candidates with provenance and metrics.
export async function applyRows(
  tx: Tx,
  s: Pick<Scope, 'site'>,
  run: store.RunRow,
  rows: { phrase: string; stats: unknown }[],
  provenance: Record<string, unknown> & { source: string },
  at: number,
) {
  const result = await storeDiscoveryRows(tx, s.site, run, rows, provenance, at)
  return result.merged
}

export function discoveryQuotes(db: Database, deps: DiscoveryDeps) {
  const now = () => Date.now()
  const channelOf = (s: Scope): RateCard['channel'] =>
    deps.channel?.({ org: s.org, site: s.site, customer: s.customer }) ?? 'selfhost'

  // Current tariff of a purchase kind. A changed account, rate or model list
  // starts a new version and invalidates older quotes.
  function tariff(kind: 'dataforseo' | 'ai', s: Scope) {
    if (channelOf(s) === 'cloud')
      return kind === 'dataforseo'
        ? hostedBinding(deps.hosted?.({ org: s.org, site: s.site, customer: s.customer }))
        : null
    const profile = deps.profile()
    if (kind === 'dataforseo') {
      const account = profile.dataforseo
      if (!account || account.validUntil <= now() || !account.settings.keywords) return null
      return discoveryBinding(account)
    }
    const versions = Object.values(profile.ai).map((entry) => entry.version)
    return versions.length ? { priceVersion: Math.max(...versions), eurPerUsd: null } : null
  }

  // Rows of a competitor order: the wish, or as many as the operator allows.
  // null: the operator has not enabled domain data. SQL checks the wish again.
  function rowLimit(wish: number | undefined, s: Scope) {
    const allowed =
      channelOf(s) === 'cloud' ? hostedRows : (deps.profile().dataforseo?.settings.domainRows ?? 0)
    return allowed < fewestRows ? null : (wish ?? Math.min(competitorRows, allowed))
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

  function calculate(actor: Principal, number: number, raw: unknown) {
    const request = QuoteDiscovery.parse(raw)
    return async (tx: Tx, s: Scope) => {
      const run = await store.runByNumber(tx, s.site, number)
      if (!run) throw new Fault('not_found')
      // Connect buys through its own service, which offers no research yet.
      const channel = channelOf(s)
      if (channel === 'connect') throw new Fault('not_configured')
      const wallet = channel === 'cloud'
      const at = now()
      const budget = await budgetOf(tx, s)
      const empty = { lines: [] as DiscoveryQuote['lines'], externalUsd: null, eurPerUsd: null }
      const result = async (
        fields: {
          reused: number
          purchased: number
          subjects?: string[]
          omitted?: DiscoveryPreview['omitted']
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
        blocked?: 'unavailable',
      ) => ({
        run: run.id,
        plan,
        apply,
        preview: DiscoveryPreview.parse({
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
          payer: wallet ? 'wallet' : 'operator',
          walletCents: wallet ? fields.maximumCents : 0,
          createdAt: at,
          expiresAt: at + quoteMinutes * 60000,
          budget,
          blocked:
            blocked ??
            (budget.remainingCents !== null && fields.maximumCents > budget.remainingCents
              ? 'budget'
              : wallet && fields.maximumCents && !(await store.affordable(tx, s, fields.maximumCents))
                ? 'balance'
                : null),
          blocking: blockingOf(budget, fields.maximumCents),
        }),
      })
      const free = (reused: number, apply?: () => Promise<number>) =>
        result({ reused, purchased: 0, ...empty, maximumCents: 0, priceVersion: 1 }, undefined, apply)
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
      ) => {
        const t = tariff('dataforseo', s)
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
        const own = channel === 'cloud' ? null : deps.profile().dataforseo
        const plan = {
          ...selection,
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

      switch (request.kind) {
        case 'metrics': {
          const selected = await metricSelection(tx, s, run, request)
          // Fresh readings of this market are reused at no cost.
          const fresh = request.fresh
            ? new Set<string>()
            : await store.measuredSince(
                tx,
                s.site,
                run.market,
                run.language,
                selected.map((r) => r.key),
                at - 30 * day,
              )
          const buy = selected.filter((r) => !fresh.has(r.key)).slice(0, runLimits.metricsPerOrder)
          if (!buy.length) return free(selected.length)
          return dataforseo(
            [{ product: 'metrics', keywords: buy.map((r) => r.phrase) }],
            { keys: buy.map((r) => r.key), market: run.market, language: run.language },
            fresh.size,
          )
        }
        case 'related': {
          const wanted = await wantedOf(tx, s, run, request, selected)
          // One purchase has one supplier. A program needs the consent for it, and nobody silently
          // takes its place.
          const second = channel === 'selfhost' && (await suppliesIdeas(tx, s))
          if (
            second &&
            actor.kind !== 'session' &&
            !(await dataSuppliers.shared(tx, s, 'keywordDiscovery'))
          )
            throw secondUnconfirmed()
          const { requests, subjects, reused, omitted } = relatedPurchase(
            request,
            wanted,
            await store.tasks(tx, s.site, run.id),
            runLimits.candidates - (run.candidates ?? 0),
            at - 30 * day,
            second,
          )
          if (!requests.length) {
            // Nothing left to buy, or the run holds as many keywords as it can.
            if (omitted) throw new Fault('limit_reached')
            return free(reused)
          }
          if (second) {
            const offer = await ideasOffer(tx, s, run, requests)
            if (!offer)
              throw new Fault(
                (await settings.preferences(tx, s)).canBuy ? 'not_configured' : 'forbidden',
              )
            const { plan, ...price } = offer
            return result(
              {
                ...{ reused, subjects, omitted, ...price, supplier: 'seranking' },
                ...{ externalUsd: null, eurPerUsd: null },
                purchased: price.lines.reduce((sum, { quantity }) => sum + quantity, 0),
              },
              plan,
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
        case 'competitor': {
          // The address is a domain name for the supplier. It is never fetched here.
          const { domain } = request
          const ownDomain = marketDomain(s.domain)
          if (domain === ownDomain && request.gapOnly) throw new Fault('invalid_request')
          const language = run.language === 'de' || run.language === 'en' ? run.language : null
          const since = new Date(at - 30 * day).toISOString().slice(0, 10)
          const stored = language
            ? await store.storedSnapshot(tx, s.site, domain, run.market, language, since)
            : null
          const own =
            language && request.gapOnly
              ? await store.storedSnapshot(tx, s.site, ownDomain, run.market, language, since)
              : null
          if (stored && (!request.gapOnly || own)) {
            // The domain analysis already bought these rows. Reuse them at no cost.
            const ownKeys = new Set(
              (own ?? []).flatMap((r) => DomainKeyword.safeParse(r).data?.phrase ?? []).map(fold),
            )
            const rows = stored
              .flatMap((r) => DomainKeyword.safeParse(r).data ?? [])
              .filter((r) => !ownKeys.has(fold(r.phrase)))
              .slice(0, request.limit ?? competitorRows)
            return free(rows.length, () =>
              applyRows(
                tx,
                s,
                run,
                rows.map((r) => ({ phrase: r.phrase, stats: r.stats ?? null })),
                { source: 'competitor', domain },
                at,
              ),
            )
          }
          const t = tariff('dataforseo', s)
          if (!t) throw new Fault('not_configured')
          const limit = rowLimit(request.limit, s)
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
          const t = tariff('ai', s)
          if (!t) throw new Fault('not_configured')
          const available = fanoutModels(deps.profile())
          const models = request.models.map((m) => {
            const found = available.find((x) => x.provider === m.provider && x.model === m.model)
            if (!found) throw new Fault('invalid_request')
            return found
          })
          if (new Set(models.map((m) => m.provider + '\n' + m.model)).size !== models.length)
            throw new Fault('invalid_request')
          if (request.prompts && request.keys) throw new Fault('invalid_request')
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
          const { maximumCents } = discoveryPrice({
            priceVersion: t.priceVersion,
            channel,
            currency: 'EUR',
            eurPerUnit: '1',
            lines,
          })
          if (maximumCents > 100000000) throw new Fault('limit_reached')
          const plan = {
            meter: 'ai',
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
              estimatedCents: usualCents(models, prompts.length, maximumCents),
              purchased: prompts.length * models.length,
              lines: lines.map((l) => ({ ...l, currency: 'EUR' as const })),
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
  function preview(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const load = calculate(actor, number, raw)
    return moduleQuery('keywords', db, actor, site, DiscoveryPreview, async (tx, s) => {
      if (!s.writable) throw new Fault('forbidden')
      return (await load(tx, s)).preview
    })
  }

  function quote(actor: Principal, site: WorkspaceId, number: number, raw: unknown, expected?: string) {
    const load = calculate(actor, number, raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await store.takeUsage(tx, s, quotesPerMinute, 'quote')))
        throw new Fault('rate_limited', { retryAfter: 60 })
      const { run, preview, plan, apply } = await load(tx, s)
      const { previewId, ...value } = preview
      if (value.blocked === 'unavailable') throw new Fault('not_configured')
      if (plan) await requireMarketService(db, tx)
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
      const t = tariff('dataforseo', s)
      const limit = rowLimit(request.limit, s)
      if (!t?.eurPerUsd || !(await store.discoveryEpoch(tx, t, limit ?? 0)))
        throw new Fault('not_configured')
      const budget = await budgetOf(tx, s)
      if (limit === null)
        return {
          kind: 'competitor' as const,
          maximumCents: 0,
          lines: [],
          externalUsd: '0',
          eurPerUsd: t.eurPerUsd,
          priceVersion: t.priceVersion,
          budget,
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
      return {
        kind: 'competitor' as const,
        maximumCents,
        lines: wallet ? [] : lines.map((l) => ({ ...l, currency: 'USD' as const })),
        externalUsd: wallet ? null : offer.purchase.total,
        eurPerUsd: wallet ? null : t.eurPerUsd,
        priceVersion: t.priceVersion,
        budget,
        blocked:
          budget.remainingCents !== null && maximumCents > budget.remainingCents
            ? ('budget' as const)
            : wallet && !(await store.affordable(tx, s, maximumCents))
              ? ('balance' as const)
              : null,
        blocking: blockingOf(budget, maximumCents),
      }
    })
  }

  return { quote, preview, price, tariff }
}
