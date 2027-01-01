import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { instant } from '@crawlfoundry/contracts/agent/common'
import { partOf } from '@crawlfoundry/contracts/agent/market'
import { PurchasedData } from '@crawlfoundry/contracts/agent/sites'
import { poolHost } from '@crawlfoundry/contracts/competitors'
import { placeOf } from '@crawlfoundry/contracts/domain-checks'
import { isLinkModule, outdatedOn, ProfileModule } from '@crawlfoundry/contracts/domain-profile'
import { suppliedLasts } from '@crawlfoundry/contracts/data-suppliers'
import { localVolumeFresh } from '@crawlfoundry/contracts/local-volume'
import {
  agentContext,
  domainChecks,
  domainProfile,
  keywordDiscovery,
  serpLookups,
  visibilityQuestions,
  visibilityRuns,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { workspaceQuery } from './access.ts'
import { listingLasts } from './business-details.ts'
import { reuseAge } from './keyword-discovery-runs.ts'
import { readingLasts } from './keyword-quote.ts'
import { moduleQuery } from './modules.ts'
import { personOrGrant } from './person-or-grant.ts'
import { answersLast } from './purchases/questions.ts'
import { trendLasts } from './search-trends.ts'
import { lookupLasts } from './serp-lookup-orders.ts'
import { figureLasts } from './target-checks.ts'

// What a website has bought and until when nobody has to buy it again, derived from the
// stored values each time. The rules are those the previews reuse values by.
const Row = PurchasedData.omit({ area: true })
export type PurchasedRow = z.infer<typeof Row>
const empty = { domain: null, part: null, detail: null, market: null, language: null, device: null }

function valueRow(
  kind: PurchasedRow['kind'],
  { count, current, at, oldest, measured, ...place }: agentContext.Held,
  lasts: number,
): PurchasedRow {
  return {
    ...{ ...empty, ...place, kind, count, current },
    measuredAt: instant(measured ?? at),
    freshUntil: instant((oldest ?? at) + lasts),
    state: current === count ? 'current' : current ? 'partly' : 'outdated',
  }
}
export function purchasedKeywords(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('keywords', db, actor, id, z.array(Row), async (tx, s) => {
    const now = Date.now()
    const { metrics, serp } = readingLasts
    const figures = await agentContext.heldReadings(tx, s, 'metrics', now - metrics)
    // The area of rankings lists the watched ones.
    const positions = await agentContext.heldReadings(tx, s, 'serp', now - serp, false)
    const local = await agentContext.heldValues(tx, s, 'local_volume', now - localVolumeFresh)
    const secondLasts = suppliedLasts.known * 86400000
    const second = await agentContext.heldSecond(tx, s, now - secondLasts)
    return [
      ...figures.map((row) => valueRow('keyword_metrics', row, metrics)),
      ...second.map((row) => ({
        ...valueRow('keyword_metrics', row, secondLasts),
        origin: 'seranking' as const,
      })),
      ...positions.map((row) => valueRow('keyword_positions', row, serp)),
      ...local.map((row) => valueRow('local_volume', row, localVolumeFresh)),
    ]
  })
}
export function purchasedRankings(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('keywords', db, actor, id, z.array(Row), async (tx, s) => {
    const { serp } = readingLasts
    const rows = await agentContext.heldReadings(tx, s, 'serp', Date.now() - serp, true)
    return rows.map((row) => valueRow('keyword_positions', row, serp))
  })
}
export function purchasedGrids(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('keywords', db, actor, id, z.array(Row), async (tx, s) => {
    const { serp } = readingLasts
    const rows = await agentContext.heldGrids(tx, s, Date.now() - serp)
    return rows.map((row) => valueRow('local_grid', row, serp))
  })
}
// One row for each assistant and market, by the rule that keeps a question from being asked twice.
export function purchasedAnswers(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('visibility', db, actor, id, z.array(Row), async (tx, s) => {
    const since = Date.now() - answersLast
    const questions = new Map(
      (await agentContext.questionMarkets(tx, s)).map(({ id, ...market }) => [id, market]),
    )
    const rows = new Map<string, agentContext.Held & { detail: string }>()
    for (const { prompt, answers } of await visibilityRuns.asked(tx, s, [...questions.keys()], 0))
      for (const { provider, at } of answers) {
        const market = questions.get(prompt)
        if (!market) continue
        const key = [provider, market.market, market.language].join()
        const row = rows.get(key) ?? {
          ...{ ...market, device: null, detail: provider },
          ...{ count: 0, current: 0, at, oldest: null },
        }
        const current = at >= since
        rows.set(key, {
          ...{ ...row, count: row.count + 1, current: row.current + (current ? 1 : 0) },
          at: Math.max(row.at, at),
          oldest: current ? Math.min(row.oldest ?? at, at) : row.oldest,
        })
      }
    return [...rows.values()].map((row) => valueRow('ai_answers', row, answersLast))
  })
}
// The newest AI check of every question or topic for this website. A preview reuses a complete one by
// data.check_fresh and asks one with missing answers again in full.
export function purchasedChecks(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('visibility', db, actor, id, Known, async (tx, s) => {
    const rows = new Map<string, PurchasedRow>()
    const numbers: number[] = []
    for (let page = 1, more = true; more; page++) {
      const wanted = { site: s.site, size: 100 }
      const found = await domainChecks.list(tx, s.org, page, wanted)
      more = !!found && found.total > page * wanted.size
      for (const { number, domain, market, asked, state, modules } of found?.items ?? []) {
        const answers = modules?.storedAnswers ?? modules?.promptAnswers
        const checkLasts = (modules?.storedAnswers ? 30 : 7) * answersLast
        const key = JSON.stringify([domain, market, asked])
        if (!answers || state === 'running' || rows.has(key)) continue
        numbers.push(number)
        const at = Date.parse(answers.day)
        const current = at + checkLasts > Date.now() ? answers.rows : 0
        const subject = asked.question ?? asked.topic
        const detail = typeof subject === 'string' ? subject : null
        const place = { ...(placeOf(market) ?? { market: null, language: null }), device: null }
        const held = { ...place, count: answers.rows, current, at, oldest: null }
        rows.set(key, {
          ...{ ...valueRow('ai_check', held, checkLasts), domain, detail },
          ...(state !== 'complete' && {
            ...{ current: 0, freshUntil: null, state: 'measured_again' as const },
          }),
        })
      }
    }
    const withheld = await visibilityQuestions.checksWithheld(tx, s.org, numbers)
    return { rows: [...rows.values()], withheld }
  })
}
// The same times the previews and serp_benchmark reuse by.
const dataLasts = {
  result_pages: lookupLasts.page,
  result_history: lookupLasts.history,
  result_comparisons: lookupLasts.page,
  search_trends: trendLasts,
  bulk_figures: figureLasts,
  business_profiles: listingLasts,
  business_reviews: listingLasts,
} as const satisfies Record<agentContext.HeldData, number>
async function dataRows(tx: Tx, s: Scope, kinds: readonly agentContext.HeldData[], now: number) {
  const groups = await agentContext.heldGroups(
    tx,
    s,
    kinds.map((kind) => ({ kind, since: now - dataLasts[kind] })),
  )
  return groups.flatMap((rows, i) => {
    const kind = kinds[i]!
    return rows.map((row) => valueRow(kind, row, dataLasts[kind]))
  })
}
const Known = z.object({ rows: z.array(Row), withheld: z.boolean() })
const isWithheld = async (tx: Tx, parts: readonly string[]) =>
  (await keywordDiscovery.withheldParts(tx)).some((part) => parts.includes(part))
export function purchasedResearch(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('keywords', db, actor, id, Known, async (tx, s) => {
    const now = Date.now()
    const ideas = await agentContext.heldValues(tx, s, 'discovery_metric', now - reuseAge)
    const kinds = ['result_pages', 'result_history', 'result_comparisons', 'search_trends'] as const
    return {
      rows: [
        ...ideas.map((row) => valueRow('idea_metrics', row, reuseAge)),
        ...(await dataRows(tx, s, kinds, now)),
      ],
      withheld: (await serpLookups.withheld(tx)) || (await isWithheld(tx, ['keywordDiscovery'])),
    }
  })
}
export function purchasedFigures(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('keywords', db, actor, id, Known, async (tx, s) => ({
    rows: await dataRows(tx, s, ['bulk_figures'], Date.now()),
    withheld: await isWithheld(tx, ['domainSnapshot', 'marketLinks']),
  }))
}
export function purchasedBusinesses(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('keywords', db, actor, id, Known, async (tx, s) => ({
    rows: await dataRows(tx, s, ['business_profiles', 'business_reviews'], Date.now()),
    withheld: await isWithheld(tx, ['businessProfiles']),
  }))
}
const place = /^([a-z]{2})-([a-z]{2})(?:-(mobile))?/
// The newest saved list of every domain, part and market, the way a preview looks for it.
export function purchasedDomains(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  group: 'keywords' | 'backlinks',
) {
  return moduleQuery(group, db, actor, id, z.array(Row), async (tx, s) => {
    const today = new Date().toISOString().slice(0, 10)
    const rows = new Map<string, PurchasedRow>()
    for (const o of await domainProfile.observations(tx, s, null, 2000)) {
      const module = ProfileModule.safeParse(o.module).data
      if (!module || o.erased || isLinkModule(module) !== (group === 'backlinks')) continue
      const key = JSON.stringify([o.domain, module, o.market_key, o.rival, o.target_key])
      if (rows.has(key)) continue
      const until = outdatedOn(module, poolHost(o.domain) === poolHost(s.domain), o.observed_day)
      const [, market, language, device] = place.exec(o.market_key) ?? []
      const fresh = today < until
      rows.set(key, {
        ...{ kind: group === 'backlinks' ? 'link_data' : 'domain_data', domain: o.domain },
        ...{ part: partOf[module], detail: o.rival ?? o.target_key },
        ...{ market: market?.toUpperCase() ?? null, language: language ?? null },
        device: market ? (device ? ('mobile' as const) : ('desktop' as const)) : null,
        ...{ count: o.rows, current: fresh ? o.rows : 0, state: fresh ? 'current' : 'outdated' },
        ...{ measuredAt: o.observed_day + 'T00:00:00.000Z', freshUntil: until + 'T00:00:00.000Z' },
      })
    }
    return [...rows.values()]
  })
}
// Every crawl reads the pages as they are now, so an earlier one saves nothing.
export function purchasedCrawl(db: Database, actor: Principal, id: WorkspaceId) {
  personOrGrant(actor)
  return workspaceQuery(db, actor, id, z.array(Row), async (tx, s) => {
    const found = await agentContext.paidCrawl(tx, s)
    if (!found) return []
    return [
      {
        ...{ ...empty, kind: 'crawl' as const, domain: s.domain, count: found.pages, current: 0 },
        ...{ measuredAt: instant(found.at), freshUntil: null, state: 'measured_again' as const },
      },
    ]
  })
}
