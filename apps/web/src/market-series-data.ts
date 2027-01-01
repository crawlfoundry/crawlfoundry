import { Cents } from '@crawlfoundry/contracts/access'
import { sameMarket } from '@crawlfoundry/contracts/documents'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import type { MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { MarketSeries, QuoteMarketSeries } from '@crawlfoundry/contracts/market-series'
import { campaignBudget } from '@crawlfoundry/contracts/rank-campaigns'

export type Target = { domain: string; market: Market }

export function selection({ domain, market }: Target): MarketSelection {
  const today = new Date().toISOString().slice(0, 10)
  return {
    kind: 'domainSnapshot',
    domain: marketDomain(domain),
    market,
    from: today,
    to: today,
    page: 1,
  }
}

export function sameTarget(a: Target, b: Target) {
  return marketDomain(a.domain) === marketDomain(b.domain) && sameMarket(a.market, b.market)
}

export function validSeries(plan: MarketSeries, workspaceId: string) {
  const { pricing, maximumCents, maximumRuns, slots, runs } = plan
  const cap = campaignBudget(
    { maximumCents: Cents.parse(maximumCents), externalUsd: pricing?.externalUsd ?? null },
    maximumRuns,
  )
  return (
    plan.workspaceId === workspaceId &&
    plan.selection.kind === 'domainSnapshot' &&
    plan.totalCents === cap.totalCents &&
    plan.totalExternalUsd === cap.totalExternalUsd &&
    slots.length === maximumRuns &&
    slots[0] === plan.firstAt &&
    slots.every((at, i) => at < plan.validUntil && at > (slots[i - 1] ?? 0)) &&
    (plan.nextAt === null || slots.includes(plan.nextAt)) &&
    plan.admitted === runs.length &&
    new Set(runs.map((r) => r.scheduledAt)).size === runs.length &&
    new Set(runs.map((r) => r.order.id)).size === runs.length &&
    runs.every(
      ({ scheduledAt, order }) =>
        slots.includes(scheduledAt) &&
        order.kind === plan.selection.kind &&
        order.domain === plan.selection.domain &&
        order.simulated === plan.simulated &&
        (plan.payer === undefined || order.payer === plan.payer) &&
        order.maximumCents === maximumCents &&
        order.externalUsd === pricing?.externalUsd,
    )
  )
}

export function matchesPreview(plan: MarketSeries, input: QuoteMarketSeries) {
  return (
    plan.state === 'quoted' &&
    !plan.admitted &&
    sameTarget(plan.selection, input.selection) &&
    plan.selection.from === input.selection.from &&
    plan.selection.to === input.selection.to &&
    plan.cadence === input.cadence &&
    plan.maximumRuns === input.maximumRuns &&
    (input.firstAt === null || plan.firstAt === input.firstAt) &&
    (input.rows === undefined || plan.rows === input.rows) &&
    plan.replace?.id === input.replace?.id &&
    plan.replace?.version === input.replace?.version
  )
}
