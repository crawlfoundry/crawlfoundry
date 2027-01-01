import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { PublicPage } from '@crawlfoundry/contracts/keywords'
import { reportKind, type MarketReport } from '@crawlfoundry/contracts/market-reports'
import {
  BrandQuery,
  KnownBrand,
  AnalysisPrices,
  AnalysisModule,
  AnalysisQuery,
  CompetitorAnalysis,
  CompetitorDuel,
  CompetitorPool,
  DuelQuery,
  PriceQuery,
  duelPointLimit,
  PoolChange,
  PoolQuery,
  PoolRemoval,
  PoolResult,
  platformHosts,
  poolHost,
  poolLimit,
  poolPageSize,
  PoolEntry,
} from '@crawlfoundry/contracts/competitors'
import {
  competitorAnalysis as analysis,
  competitors,
  rankings,
  settings,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import type { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { Fault } from './fault.ts'
import { knownBrand } from './known-brand.ts'
import { keywordOrderService, type KeywordPolicy } from './keyword-orders.ts'
import { previewMarket, storedMonths } from './market-orders.ts'
import type { StoredMonths } from './market-plan.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { requireIntent, volumesFrom } from './rankings-depth.ts'
import { displayRate, type SupplierSource } from './providers/market-supplier.ts'

// The competitor pool of a website (docs/competitors.md): readers of the
// keyword module see it, editors change it. Row security repeats both in SQL.

const day = 86400000
export function poolEntry(row: competitors.PoolRow): PoolEntry {
  return {
    host: row.host,
    label: row.label,
    state: row.state,
    sources: row.sources,
    evidence:
      row.seen_day === null
        ? null
        : {
            keywords: row.keywords,
            shared: row.shared,
            top10: row.top10,
            overlap: row.overlap,
            visibility: row.visibility,
            day: new Date(row.seen_day * day).toISOString().slice(0, 10),
          },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    confirmedAt: row.confirmed_at,
  }
}

const PoolEntryVersion = PoolEntry.shape.updatedAt.nullable()
export function competitorPoolService(db: Database) {
  // Older clients have no version. At least protect the interval of their own request.
  const current = (actor: Principal, id: WorkspaceId, host: string) =>
    moduleQuery('keywords', db, actor, id, PoolEntryVersion, async (tx, s) => {
      return (await competitors.entry(tx, s, host))?.updated_at ?? null
    })
  async function edit(
    actor: Principal,
    id: WorkspaceId,
    host: string,
    apply: (tx: Tx, s: Scope) => Promise<void>,
  ) {
    const written = await moduleCommand('keywords', db, actor, id, async (tx, s) => {
      await apply(tx, s)
      const row = await competitors.entry(tx, s, host)
      return { stamp: s.stamp, entry: row ? poolEntry(row) : null }
    })
    // Recheck access after commit. Undo must use this write's version, never a later editor's.
    return moduleQuery('keywords', db, actor, id, PoolResult, (_, s) => {
      if (s.stamp !== written.stamp) throw new Fault('forbidden')
      return Promise.resolve({ workspaceId: s.site, entry: written.entry })
    })
  }
  return {
    list(actor: Principal, id: WorkspaceId, input: PoolQuery) {
      const q = PoolQuery.parse(input)
      return moduleQuery('keywords', db, actor, WorkspaceId.parse(id), CompetitorPool, async (tx, s) => {
        const page = await competitors.list(tx, s, q.state, q.page, poolPageSize, platformHosts)
        return {
          workspaceId: s.site,
          state: q.state,
          page: q.page,
          pageSize: poolPageSize,
          total: page.counts[q.state],
          items: page.items.map(poolEntry),
          counts: page.counts,
          limit: poolLimit,
          canManage: s.writable,
        }
      })
    },

    // The name given in the pool, else the one titles of saved result pages agree on.
    brand(actor: Principal, id: WorkspaceId, input: BrandQuery) {
      const { domain } = BrandQuery.parse(input)
      const host = poolHost(domain)
      return moduleQuery('keywords', db, actor, WorkspaceId.parse(id), KnownBrand, async (tx, s) => ({
        workspaceId: s.site,
        domain,
        name:
          (await competitors.entry(tx, s, host))?.label?.trim() ||
          knownBrand(await competitors.titles(tx, s, host), host),
      }))
    },

    async change(actor: Principal, id: WorkspaceId, input: PoolChange) {
      const change = PoolChange.parse(input)
      const host = poolHost(change.domain)
      const expected =
        change.expectedUpdatedAt === undefined
          ? await current(actor, id, host)
          : change.expectedUpdatedAt
      return edit(actor, id, host, async (tx, s) => {
        if (host === rankings.ownHost(s.domain) || host.endsWith('.' + rankings.ownHost(s.domain)))
          throw new Fault('invalid_request')
        const done = await competitors.change(
          tx,
          s,
          host,
          change.state,
          change.source,
          change.label,
          poolLimit,
          expected,
        )
        if (done === 'conflict') throw new Fault('conflict', { reason: 'changed_since' })
        if (done === 'limit') throw new Fault('limit_reached')
      })
    },

    async remove(actor: Principal, id: WorkspaceId, input: PoolRemoval) {
      const { domain, expectedUpdatedAt } = PoolRemoval.parse(input)
      const host = poolHost(domain)
      const expected = expectedUpdatedAt ?? (await current(actor, id, host))
      return edit(actor, id, host, async (tx, s) => {
        if (expected === null) throw new Fault('not_found')
        const done = await competitors.remove(tx, s, host, expected)
        if (done === 'conflict') throw new Fault('conflict', { reason: 'changed_since' })
        if (!done) throw new Fault('not_found')
      })
    },
  }
}

// The competitor analysis (docs/competitors.md, "Analysis"): readers of the
// keyword module read the own measurement of the pool for free. Prices are
// previews only, a purchase always takes its own quote and confirmation.
export function competitorAnalysisService(
  base: Database,
  supplier?: SupplierSource,
  policy?: RateCard | KeywordPolicy,
) {
  // Rankings store provider measurements under the keyword profile of the
  // installation. Without it row security shows manual results only.
  const db = keywordOrderService(base, policy).db
  const read = <S extends z.ZodType>(
    actor: Principal,
    id: WorkspaceId,
    schema: S,
    load: (tx: Tx, s: Scope) => Promise<z.input<S> | undefined>,
  ) => moduleQuery('keywords', db, actor, WorkspaceId.parse(id), schema, load)
  // Both sides must be the own website or confirmed pool hosts. Any other
  // host answers like an unknown one.
  async function compared(tx: Tx, s: Scope, q: z.output<typeof DuelQuery>, most: number) {
    const own = rankings.ownHost(s.domain)
    const side = async (domain: string) => {
      const host = poolHost(domain)
      if (host === own) return null
      if (!(await analysis.confirmedHost(tx, s, host))) throw new Fault('not_found')
      return host
    }
    // The own website always stands on the left.
    const [first, second] = poolHost(q.b) === own ? [q.b, q.a] : [q.a, q.b]
    const a = await side(first)
    const b = await side(second)
    return { ...(await analysis.duel(tx, s, q, a, b, most)), a: a ?? own, b: b ?? own }
  }
  type Compared = Awaited<ReturnType<typeof compared>>
  return {
    analysis(actor: Principal, id: WorkspaceId, input: AnalysisQuery) {
      const q = AnalysisQuery.parse(input)
      return read(actor, id, CompetitorAnalysis, async (tx, s) => {
        await requireIntent(tx, s, actor, q.filter)
        const data = await analysis.standing(tx, s, q)
        const hosts = data.hosts.map((h) => ({
          host: h.host,
          label: h.label,
          own: h.ord === 0,
          keywords: h.keywords,
          top3: h.top3,
          top10: h.top10,
          bands: [h.b1, h.b2, h.b3, h.b4, h.b5],
          entered: h.entered,
          left: h.exited,
          ai: data.features ? h.ai : null,
          snippet: data.features ? h.snippet : null,
          local: data.features ? h.local : null,
        }))
        const standingOf = (t: analysis.Group) => ({
          topic: t.topic?.slice(0, 120) ?? null,
          keywords: t.keywords,
          top10: hosts.map((h) => (h.own ? t.own : (t.hosts[h.host] ?? 0))),
          gapVolume: t.gap,
        })
        const models = await analysis.citations(
          tx,
          s,
          q.period,
          hosts.map((h) => h.host),
        )
        return {
          workspaceId: s.site,
          period: q.period,
          day: data.day === null ? null : rankings.isoDay(data.day),
          sample: data.sample,
          compared: data.compared,
          hosts,
          topics: data.topics.map(standingOf),
          lists: data.lists.map(standingOf),
          terms: analysis.termGroups(data.words).map(standingOf),
          answers: {
            total: models.reduce((sum, m) => sum + m.answers, 0),
            models: models.map((m) => ({
              model: m.model.slice(0, 100),
              answers: m.answers,
              cited: m.cited,
            })),
          },
          eurPerUsd: displayRate(supplier, s) ?? null,
        }
      })
    },

    // Every keyword of a duel, for a file.
    duelPoints(actor: Principal, id: WorkspaceId, input: DuelQuery, most: number) {
      const q = DuelQuery.parse(input)
      return read(actor, id, z.custom<Pick<Compared, 'a' | 'b' | 'points'>>(), async (tx, s) => {
        await requireIntent(tx, s, actor, q.filter)
        return compared(tx, s, q, most)
      })
    },
    duel(actor: Principal, id: WorkspaceId, input: DuelQuery) {
      const q = DuelQuery.parse(input)
      return read(actor, id, CompetitorDuel, async (tx, s) => {
        await requireIntent(tx, s, actor, q.filter)
        const data = await compared(tx, s, q, duelPointLimit)
        const from = await volumesFrom(tx, s, data.points)
        return {
          workspaceId: s.site,
          period: q.period,
          a: data.a,
          b: data.b,
          day: data.day === null ? null : rankings.isoDay(data.day),
          total: data.total,
          winsA: data.winsA,
          winsB: data.winsB,
          shared: data.shared,
          points: data.points.map(({ id, ...point }) => ({
            ...point,
            ...from({ id, volume: point.volume }),
          })),
          changes: data.changes,
          pages: data.pages.filter((p) => PublicPage.safeParse(p.url).success),
          recent: data.recent.map(({ before, ...r }) => ({
            ...r,
            day: rankings.isoDay(r.day),
            before: { ...before, day: rankings.isoDay(before.day) },
          })),
        }
      })
    },

    prices(actor: Principal, id: WorkspaceId, input: PriceQuery, includePreview = false) {
      const q = PriceQuery.parse(input)
      return read(actor, id, AnalysisPrices, async (tx, s) => {
        const canBuy = (await settings.preferences(tx, s)).canBuy
        const selectionOf = (domain: string, report: MarketReport) => ({
          kind: reportKind(report.type),
          domain,
          market: q.market,
          from: q.from,
          to: q.to,
          page: 1,
        })
        // A monthly history only buys the months after the stored ones.
        const months = new Map<string, StoredMonths | undefined>()
        if (canBuy)
          for (const domain of q.domains)
            for (const type of ['history', 'linkHistory'] as const)
              months.set(
                type + ' ' + domain,
                await storedMonths(
                  tx,
                  s,
                  { selection: selectionOf(domain, { type }), report: { type } },
                  supplier,
                ),
              )
        const preview = (domain: string, report: MarketReport) => {
          const refresh =
            q.refresh?.some(
              (line) =>
                line.domain === domain && line.module === report.type && line.rival === report.rival,
            ) ?? false
          const price = previewMarket(
            s,
            { selection: selectionOf(domain, report), refresh, report },
            supplier,
            months.get(report.type + ' ' + domain),
          )
          return (
            price && {
              maximumCents: price.maximumCents,
              ...(refresh && { refresh: true as const }),
              ...(includePreview && { previewId: price.previewId }),
            }
          )
        }
        const gaps = !canBuy
          ? []
          : q.gaps.flatMap(({ domain, rival, module }) => {
              if (poolHost(domain) === poolHost(rival)) return []
              const price = preview(domain, { type: module, rival })
              return price ? [{ domain, rival, module, ...price }] : []
            })
        // Organic competitors are suggestions for the pool: only for the own website.
        const own = rankings.ownHost(s.domain)
        const items = !canBuy
          ? []
          : q.domains.flatMap((domain) =>
              AnalysisModule.options.flatMap((module) => {
                if (module === 'linkGap' || module === 'gap') return []
                if (module === 'rivals' && poolHost(domain) !== own) return []
                const price = preview(domain, { type: module })
                return price ? [{ domain, module, ...price }] : []
              }),
            )
        return {
          workspaceId: s.site,
          canBuy: canBuy && items.length + gaps.length > 0,
          canManage: canBuy,
          items: [...items, ...gaps],
        }
      })
    },
  }
}
