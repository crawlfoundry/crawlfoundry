import { randomUUID } from 'node:crypto'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  DiscoveryBudget,
  DiscoveryPrice,
  DiscoveryQuote,
  PriceDiscovery,
  QuoteDiscovery,
  runLimits,
} from '@crawlfoundry/contracts/keyword-discovery'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { DomainKeyword } from '@crawlfoundry/contracts/market-snapshots'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import {
  keywordDiscovery as store,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { ceilingCents, quotePrice, type PriceInput } from './pricing.ts'
import { decimal } from './amount.ts'
import { products } from './providers/dataforseo-products.ts'
import { maximumUsd, type DiscoveryRequest } from './providers/dataforseo-discovery.ts'
import { fanoutModels } from './keyword-discovery-fanout.ts'
import { fanoutPrompts, fold, merge, questionOf } from './keyword-discovery-text.ts'
import { metricInput } from './keyword-discovery-enrich.ts'
import type { DiscoveryDeps } from './keyword-discovery.ts'

const day = 86400000
const quoteMinutes = 10
// Quotes per person and minute.
const quotesPerMinute = 20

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
  const { rows: merged } = merge(
    [],
    rows.map((r) => ({ phrase: r.phrase, provenance })),
  )
  const keep = new Set(merged.map((r) => r.key))
  await store.upsertCandidates(
    tx,
    s.site,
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
  const metrics = rows.flatMap((r) => {
    const key = fold(r.phrase)
    return keep.has(key) ? (metricInput(key, r.phrase, r.stats, at) ?? []) : []
  })
  await store.upsertMetrics(tx, s.site, run.market, run.language, metrics)
  await store.updateRun(tx, s.site, run.id, {}, at)
  return merged.length
}

export function discoveryQuotes(db: Database, deps: DiscoveryDeps) {
  const now = () => Date.now()
  const channelOf = (s: Scope): RateCard['channel'] =>
    deps.channel?.({ org: s.org, site: s.site, customer: s.customer }) ?? 'selfhost'

  // Current tariff of a purchase kind. A changed account, rate or model list
  // starts a new version and invalidates older quotes.
  function tariff(kind: 'dataforseo' | 'ai') {
    const profile = deps.profile()
    if (kind === 'dataforseo') {
      const account = profile.dataforseo
      if (!account || account.validUntil <= now() || !account.settings.keywords) return null
      return { priceVersion: account.priceVersion, eurPerUsd: account.settings.eurPerUsd }
    }
    const versions = Object.values(profile.ai).map((entry) => entry.version)
    return versions.length ? { priceVersion: Math.max(...versions), eurPerUsd: null } : null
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

  function quote(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const request = QuoteDiscovery.parse(raw)
    return moduleCommand('keywords', db, actor, site, async (tx, s): Promise<DiscoveryQuote> => {
      const run = await store.runByNumber(tx, s.site, number)
      if (!run) throw new Fault('not_found')
      // Discovery has no wallet yet: only the self-hosted channel can buy.
      const channel = channelOf(s)
      if (channel !== 'selfhost') throw new Fault('unavailable')
      if (!(await store.takeUsage(tx, s, quotesPerMinute, 'quote'))) throw new Fault('limit_reached')
      const at = now()
      const budget = await budgetOf(tx, s)
      const id = randomUUID()
      const empty = { lines: [] as DiscoveryQuote['lines'], externalUsd: null, eurPerUsd: null }
      const result = (fields: {
        reused: number
        purchased: number
        subjects?: string[]
        lines: DiscoveryQuote['lines']
        maximumCents: number
        externalUsd: string | null
        eurPerUsd: string | null
        priceVersion: number
      }): DiscoveryQuote =>
        DiscoveryQuote.parse({
          id,
          run: run.number,
          kind: request.kind,
          ...fields,
          subjects: fields.subjects ?? [],
          payer: 'operator',
          walletCents: 0,
          createdAt: at,
          expiresAt: at + quoteMinutes * 60000,
          budget,
          blocked:
            budget.remainingCents !== null && fields.maximumCents > budget.remainingCents
              ? 'budget'
              : null,
          blocking: blockingOf(budget, fields.maximumCents),
        })
      const free = (reused: number) =>
        result({ reused, purchased: 0, ...empty, maximumCents: 0, priceVersion: 1 })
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
        plan: object,
        reused: number,
        subjects: string[] = [],
      ) => {
        const t = tariff('dataforseo')
        if (!t?.eurPerUsd) throw new Fault('unavailable')
        const lines = usdLines(requests)
        const { offer, maximumCents } = discoveryPrice({
          priceVersion: t.priceVersion,
          channel,
          currency: 'USD',
          eurPerUnit: t.eurPerUsd,
          lines,
        })
        await store.insertTask(
          tx,
          s,
          {
            id,
            run: run.id,
            kind: request.kind,
            plan: {
              ...plan,
              meter: 'dataforseo',
              channel,
              priceVersion: t.priceVersion,
              eurPerUsd: t.eurPerUsd,
              requests,
              maximumUsd: requests.map(maximumUsd),
              lines: lines.map((l) => ({ ...l, currency: 'USD' })),
            },
            maximumCents,
            expiresAt: at + quoteMinutes * 60000,
          },
          at,
        )
        return result({
          reused,
          subjects,
          purchased: requests.reduce(
            (n, r) => n + (r.product === 'metrics' ? r.keywords.length : r.limit),
            0,
          ),
          lines: lines.map((l) => ({ ...l, currency: 'USD' as const })),
          maximumCents,
          externalUsd: offer.purchase.total,
          eurPerUsd: t.eurPerUsd,
          priceVersion: t.priceVersion,
        })
      }

      switch (request.kind) {
        case 'metrics': {
          const rows = await store.candidateKeys(tx, s.site, run.id)
          const wanted = request.keys ? new Set(request.keys) : null
          const selected = rows.filter((r) => !wanted || wanted.has(r.key))
          if (wanted && selected.length !== wanted.size) throw new Fault('not_found')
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
            selected.length - buy.length,
          )
        }
        case 'related': {
          if (request.seeds && request.keys) throw new Fault('invalid_request')
          // Selected candidates expand like seeds. Results name them as origin.
          const seeds = request.keys ? await selected(request.keys) : (request.seeds ?? run.seeds)
          if (!request.keys && seeds.some((seed) => !run.seeds.some((x) => fold(x) === fold(seed))))
            throw new Fault('invalid_request')
          const requests: DiscoveryRequest[] = []
          for (const mode of request.modes) {
            if (mode === 'ideas') {
              for (let i = 0; i < seeds.length; i += 20)
                requests.push({
                  product: 'keywordIdeas',
                  keywords: seeds.slice(i, i + 20),
                  limit: request.limit,
                })
            } else
              for (const seed of seeds)
                requests.push({
                  product: mode === 'related' ? 'relatedKeywords' : 'keywordSuggestions',
                  keyword: seed,
                  limit: request.limit,
                })
          }
          return dataforseo(requests, { market: run.market, language: run.language }, 0, seeds)
        }
        case 'competitor': {
          // The address is a domain name for the supplier. It is never fetched here.
          const domain = WebsiteDomain.parse(request.domain)
          if (domain === s.domain && request.gapOnly) throw new Fault('invalid_request')
          const language = run.language === 'de' || run.language === 'en' ? run.language : null
          const since = new Date(at - 30 * day).toISOString().slice(0, 10)
          const stored = language
            ? await store.storedSnapshot(tx, s.site, domain, run.market, language, since)
            : null
          const own =
            language && request.gapOnly
              ? await store.storedSnapshot(tx, s.site, s.domain, run.market, language, since)
              : null
          if (stored && (!request.gapOnly || own)) {
            // The domain analysis already bought these rows. Reuse them at no cost.
            const ownKeys = new Set(
              (own ?? []).flatMap((r) => DomainKeyword.safeParse(r).data?.phrase ?? []).map(fold),
            )
            const rows = stored
              .flatMap((r) => DomainKeyword.safeParse(r).data ?? [])
              .filter((r) => !ownKeys.has(fold(r.phrase)))
              .slice(0, request.limit)
            await applyRows(
              tx,
              s,
              run,
              rows.map((r) => ({ phrase: r.phrase, stats: r.stats ?? null })),
              { source: 'competitor', domain },
              at,
            )
            return free(rows.length)
          }
          return dataforseo(
            [
              request.gapOnly
                ? { product: 'gap', domain, own: s.domain, limit: request.limit }
                : { product: 'domainSnapshot', domain, limit: request.limit },
            ],
            { market: run.market, language: run.language, domain },
            0,
          )
        }
        case 'fanout': {
          const t = tariff('ai')
          if (!t) throw new Fault('unavailable')
          const available = fanoutModels(deps.profile())
          const models = request.models.map((m) => {
            const found = available.find((x) => x.provider === m.provider && x.model === m.model)
            if (!found) throw new Fault('invalid_request')
            return found
          })
          if (new Set(models.map((m) => m.provider + '\n' + m.model)).size !== models.length)
            throw new Fault('invalid_request')
          if (request.prompts && request.keys) throw new Fault('invalid_request')
          const subjects = request.keys ? await selected(request.keys) : run.seeds
          const questions = request.prompts
            ? request.prompts.map((text) => ({ text, seed: run.seeds[0]! }))
            : fanoutPrompts(subjects, run.language, request.scope)
          const prompts = questions.slice(0, 60)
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
          await store.insertTask(
            tx,
            s,
            {
              id,
              run: run.id,
              kind: 'fanout',
              plan: {
                meter: 'ai',
                channel,
                priceVersion: t.priceVersion,
                models,
                prompts,
                lines: lines.map((l) => ({ ...l, currency: 'EUR' })),
                market: run.market,
                language: run.language,
              },
              maximumCents,
              expiresAt: at + quoteMinutes * 60000,
            },
            at,
          )
          return result({
            reused: 0,
            subjects: request.prompts ? [] : [...new Set(prompts.map((p) => p.seed))],
            purchased: prompts.length * models.length,
            lines: lines.map((l) => ({ ...l, currency: 'EUR' as const })),
            maximumCents,
            externalUsd: null,
            eurPerUsd: null,
            priceVersion: t.priceVersion,
          })
        }
      }
    })
  }

  // The highest price of a competitor order before a domain is chosen. The
  // supplier price does not depend on the domain. Nothing is stored.
  function price(actor: Principal, site: WorkspaceId, number: number, raw: unknown) {
    const request = PriceDiscovery.parse(raw)
    return moduleQuery('keywords', db, actor, site, DiscoveryPrice, async (tx, s) => {
      const run = await store.runByNumber(tx, s.site, number)
      if (!run) throw new Fault('not_found')
      if (channelOf(s) !== 'selfhost') throw new Fault('unavailable')
      const t = tariff('dataforseo')
      if (!t?.eurPerUsd) throw new Fault('unavailable')
      const lines = usdLines([
        request.gapOnly
          ? { product: 'gap', domain: s.domain, own: s.domain, limit: request.limit }
          : { product: 'domainSnapshot', domain: s.domain, limit: request.limit },
      ])
      const { offer, maximumCents } = discoveryPrice({
        priceVersion: t.priceVersion,
        channel: 'selfhost',
        currency: 'USD',
        eurPerUnit: t.eurPerUsd,
        lines,
      })
      const budget = await budgetOf(tx, s)
      return {
        kind: 'competitor' as const,
        maximumCents,
        lines: lines.map((l) => ({ ...l, currency: 'USD' as const })),
        externalUsd: offer.purchase.total,
        eurPerUsd: t.eurPerUsd,
        priceVersion: t.priceVersion,
        budget,
        blocked:
          budget.remainingCents !== null && maximumCents > budget.remainingCents
            ? ('budget' as const)
            : null,
        blocking: blockingOf(budget, maximumCents),
      }
    })
  }

  return { quote, price, tariff }
}
