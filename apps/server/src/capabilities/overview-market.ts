import type { Figure } from '@crawlfoundry/contracts/agent/sites'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { addresses, agentContext, dataDays } from '@crawlfoundry/core'
import { competitorInsightService } from '@crawlfoundry/core/competitor-insights'
import { competitorPoolService } from '@crawlfoundry/core/competitors'
import { domainInsightService } from '@crawlfoundry/core/domain-insights'
import { linkInsightService } from '@crawlfoundry/core/link-insights'
import { withheldMarket } from '@crawlfoundry/core/market-access'
import { newest, short } from './market.ts'
import type { OverviewPart } from './overview.ts'
import { reach } from './paging.ts'
import type { Actor, Call } from './registry.ts'

// The domain, its competitors and its links in sites_overview. Nothing is fetched for it.
const figure = (
  name: string,
  value: number | null,
  previous: number | null = null,
  unit: Figure['unit'] = 'count',
): Figure => ({ name, value, previous, unit })
// Why there are no figures: bought for the app and not for this way, or never fetched.
async function absent({ db, site }: Call, actor: Actor, group: 'keywords' | 'backlinks') {
  const held = await withheldMarket(db, actor, site.id, group, [marketDomain(site.domain)])
  return held.length ? ('not_shared' as const) : ('not_measured' as const)
}

const domains: OverviewPart = {
  area: 'domains',
  source: 'purchased',
  link: addresses.sitePaths.domain,
  through: ({ db, site }, actor) => dataDays.lastSaved(db, actor, site.id, marketDomain(site.domain)),
  limit: reach.window,
  async read(call, actor, { period }) {
    const { db, site } = call
    const { figures, parts } = await domainInsightService(db).overview(actor, site.id, {
      ...{ domain: marketDomain(site.domain), period },
    })
    if (!parts.length) return { figures: [], asOf: null, missing: await absent(call, actor, 'keywords') }
    const of = (key: (typeof figures)[number]['key'], name: string) => {
      const { value = null, change = null } = figures.find((row) => row.key === key) ?? {}
      const before = value === null || change === null ? null : value - change
      return figure(name, short(value), short(before))
    }
    return {
      figures: [
        of('traffic', 'estimated_traffic'),
        of('keywords', 'ranking_keywords'),
        of('value', 'traffic_value_usd'),
      ],
      asOf: newest(parts.map(({ day }) => day)),
    }
  },
}
const competitors: OverviewPart = {
  area: 'competitors',
  source: 'mixed',
  link: addresses.sitePaths.competitors,
  async read({ db, site }, actor) {
    const { counts } = await competitorPoolService(db).list(actor, site.id, {})
    const closed = await agentContext.withheldKeywordData(db, actor, site.id)
    const gaps = counts.confirmed
      ? await competitorInsightService(db).keywordGaps(actor, site.id, { limit: 1 })
      : undefined
    return {
      figures: [
        figure('confirmed', counts.confirmed),
        // Suggestions come from bought result lists.
        figure('suggested', closed.includes('serp') ? null : counts.suggested),
        figure('keyword_gaps', gaps?.compared.length ? gaps.total : null),
      ],
      asOf: newest(gaps?.compared.map(({ day }) => day) ?? []),
    }
  },
}
const backlinks: OverviewPart = {
  area: 'backlinks',
  source: 'purchased',
  link: addresses.sitePaths.backlinks,
  async read(call, actor) {
    const { db, site } = call
    const { totals, before, modules } = await linkInsightService(db).overview(actor, site.id, {
      domain: marketDomain(site.domain),
    })
    if (!totals) return { figures: [], asOf: null, missing: await absent(call, actor, 'backlinks') }
    return {
      figures: [
        figure('linking_domains', totals.domains, before?.domains),
        figure('links', totals.links, before?.links),
        figure('authority', totals.authority, before?.authority, 'score'),
      ],
      asOf: newest(Object.values(modules)),
    }
  },
}
export const marketParts = [domains, competitors, backlinks]
