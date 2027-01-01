import {
  recordedSections,
  type PageRecordSections,
  type RecordedSection,
} from '@crawlfoundry/contracts/agent/audit'
import {
  measuredSections,
  PageDetails,
  PageDetailsQuery,
  PageRankings,
  type PageKeywords,
  type PageSection,
} from '@crawlfoundry/contracts/agent/page'
import {
  discovery,
  indexability,
  pageChanges,
  ruleText,
  type RuleLocale,
} from '@crawlfoundry/contracts/audit-export'
import { levelCounts } from '@crawlfoundry/contracts/audit-stats'
import type { z } from 'zod'
import type { UrlId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { Period } from '@crawlfoundry/contracts/agent/common'
import { Unmeasured } from '@crawlfoundry/contracts/agent/measurement'
import { pageAddress, ruleLevel, type Finding, type Rule } from '@crawlfoundry/contracts/evidence'
import type { Feature } from '@crawlfoundry/contracts/modules'
import { rankingPageLimit, type RankingRow } from '@crawlfoundry/contracts/rankings'
import {
  agentContext,
  auditPerformance,
  auditQueries,
  evidence,
  keywordInsights,
  keywords,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { readPage } from './audit-insights.ts'
import { chromeOfPage } from './chrome-speed.ts'
import { rankedMonth } from './data-days.ts'
import { performanceRows } from './audit-performance.ts'
import { exceptionsFor, linkWindow, pageFor, readRun, sized, type RunContext } from './audit-reader.ts'
import { listed } from './listing.ts'
import { moduleQuery } from './modules.ts'
import { partOf } from './person-or-grant.ts'
import { rankingService } from './rankings.ts'
import { indexOf, pathKey, searchOfPage } from './search-reader.ts'
import { behaviorOfPage, visitorsOfPage } from './visitor-reader.ts'

type Reading = NonNullable<Awaited<ReturnType<typeof readPage>>>
type Page = Reading['page']
type Sections = Required<PageRecordSections>
const unmeasured = { missing: 'not_measured' } as const

// Sections that come from the stored observation of the page alone.
const stored = {
  summary: (page: Page) => ({
    status: page.status,
    title: page.facts?.title ?? null,
    indexability: indexability(page),
    findings: levelCounts(Object.fromEntries(page.issues.map((rule) => [rule, 1]))),
    incoming: page.incoming,
    outgoing: page.outgoing,
    depth: page.graph?.depth ?? null,
    authority: page.graph?.authority ?? null,
    discovery: discovery(page),
  }),
  indexing(page: Page) {
    const { facts } = page
    if (!facts) return unmeasured
    const { technical, relations } = facts
    return {
      indexability: indexability(page),
      noindex: facts.noindex,
      nofollow: technical?.nofollow ?? null,
      canonicals: facts.canonicals,
      canonical: technical?.canonical ?? null,
      canonicalPath: technical?.canonicalPath ?? null,
      canonicalState: relations?.canonical,
      language: technical?.lang ?? null,
      alternates: technical?.alternates ?? null,
      invalidAlternates: technical?.invalidAlternates ?? null,
      defaultAlternate: technical?.defaultAlternate ?? null,
      hreflang: relations?.hreflang,
      alternateTargets: relations?.alternates,
      sitemap: facts.inSitemap ? ('listed' as const) : facts.unlisted ? ('unlisted' as const) : null,
      http: facts.http ?? null,
    }
  },
  meta({ facts }: Page) {
    if (!facts) return unmeasured
    return {
      title: facts.title,
      titles: facts.titles,
      titleChars: facts.technical?.titleChars ?? null,
      description: facts.description,
      descriptions: facts.descriptions,
      descriptionChars: facts.technical?.descriptionChars ?? null,
      h1: facts.headings,
      viewport: facts.technical?.viewport ?? null,
      refresh: !!facts.technical?.refresh,
      encoding: !!facts.technical?.encoding,
    }
  },
  content({ facts }: Page) {
    if (!facts) return unmeasured
    const { title, description, h1, content } = facts.relations ?? {}
    return {
      text: facts.content ?? null,
      sameTitle: title,
      sameDescription: description,
      sameH1: h1,
      sameContent: content,
    }
  },
  link_checks: ({ facts }: Page) =>
    facts?.links ? { ...facts.links, body: facts.links.body ?? null } : unmeasured,
  external_links: ({ facts }: Page) => facts?.external ?? unmeasured,
  redirects: ({ facts }: Page) =>
    facts?.relations ? { chains: facts.relations.redirects } : unmeasured,
  structured_data: ({ facts }: Page) => facts?.structured ?? unmeasured,
  technical: ({ facts }: Page) => facts?.technical ?? unmeasured,
  render: ({ facts }: Page) => facts?.render ?? unmeasured,
  devices: ({ facts }: Page) => facts?.device ?? unmeasured,
} satisfies { [K in RecordedSection]?: (page: Page) => Sections[K] }

// The first of the comparable runs without a gap that already reported the rule.
function since(run: RunContext['run'], prior: Reading['prior'], recent: string[], rule: Rule) {
  let first = run.summary
  for (const [index, id] of recent.entries()) {
    const earlier = prior[index]
    if (earlier?.run.auditId !== id) return null
    if (!earlier.page?.issues.includes(rule)) break
    first = earlier.run
  }
  return { auditId: first.auditId, checkedAt: first.checkedAt }
}

async function pageRecord(
  context: RunContext,
  urlId: UrlId,
  include: readonly RecordedSection[],
  locale: RuleLocale,
) {
  const { tx, s, run } = context
  const { auditId } = run.summary
  const reading = await readPage(tx, s, run, urlId)
  if (!reading) return undefined
  const { page, route, prior } = reading
  const links = async (side: 'in' | 'out') => {
    if (run.retention === 'reduced') return { missing: 'expired' as const }
    const window = await sized(context, {})
    const found = await linkWindow(context, window, { focus: urlId, side })
    return found ? listed(window, found.total, found.rows) : unmeasured
  }
  const recent = include.includes('findings')
    ? (await auditQueries.runIndex(tx, s))
        .filter((r) => r.summary.checkedAt < run.summary.checkedAt)
        .slice(0, 3)
        .map((r) => r.summary.auditId)
    : []
  const finding = async ({ rule, count, from, fromUrlId, requested, placement, excerpt }: Finding) => {
    const { title, fix } = ruleText(rule, locale)
    return {
      rule,
      title,
      severity: ruleLevel(rule),
      count,
      from,
      fromUrlId,
      requested,
      placement,
      excerpt,
      fix,
      excepted: (await covered)(rule, page.path),
      since: since(run, prior, recent, rule),
    }
  }
  const covered = exceptionsFor(tx, s)
  const measured = async () => {
    const loaded = await auditPerformance.rows(tx, s, auditId)
    return loaded && performanceRows(loaded, false).find((row) => row.urlId === urlId)
  }
  const read = {
    ...stored,
    async findings() {
      const detail = await evidence.detail(tx, s, auditId, { urlId })
      return Promise.all((detail?.pages[0]?.findings ?? []).map(finding))
    },
    links_in: () => links('in'),
    links_out: () => links('out'),
    async resources({ facts }: Page) {
      const { technical, relations } = facts ?? {}
      if (!technical) return unmeasured
      const { images, emptyAlt, unsizedImages, lazyImages, scripts, stylesheets, mixed, forms } =
        technical
      return {
        counts: {
          images,
          emptyAlt,
          unsizedImages,
          lazyImages,
          scripts,
          stylesheets,
          mixed,
          forms,
          ...(technical.clipped && { clipped: technical.clipped }),
        },
        html: (await measured())?.resources ?? null,
        assets: relations?.assets,
      }
    },
    async performance() {
      const mobile = await auditPerformance.lab(tx, s, auditId, urlId)
      const desktop = await auditPerformance.labDesktop(tx, s, auditId, urlId)
      return mobile || desktop ? { mobile, desktop } : unmeasured
    },
    route: () => route ?? unmeasured,
    history: () =>
      prior.map((earlier) => ({
        run: { auditId: earlier.run.auditId, checkedAt: earlier.run.checkedAt },
        differs: earlier.page && pageChanges(earlier.page, page),
        status: earlier.page?.status ?? null,
        findings: earlier.page?.issues.length ?? null,
      })),
  }
  const sections: Record<string, unknown> = {}
  for (const section of include) sections[section] = await read[section](page)
  const address = { urlId, path: page.path, ...(page.host && { host: page.host }) }
  return { page: address, sections: sections as PageRecordSections }
}

const isRecorded = (section: PageSection): section is RecordedSection =>
  recordedSections.some((name) => name === section)

// Measurements belong to other areas. `readers` names who reads each of them.
export type MeasuredArea = 'search_console' | 'visitors' | 'keywords' | 'rankings'
type Readers = (area: MeasuredArea) => Principal | undefined
const listLimit = 50

async function keywordsOf(tx: Tx, s: Scope, path: string): Promise<z.input<typeof PageKeywords>> {
  const { origin } = await evidence.origin(tx, s)
  const { href } = new URL(path, origin ?? 'https://' + s.domain)
  const { total, items } = await keywords.rankingsForPage(tx, s, href)
  const period = await rankedMonth(tx, s)
  const listed = items.slice(0, listLimit)
  const began = await keywordInsights.pageBegan(tx, s, {
    from: period.from,
    addresses: keywords.spellings(href),
    rows: listed.flatMap(({ id, position }) => (position ? [{ id, at: position.observedAt }] : [])),
  })
  return {
    total,
    withheld: await withheldOf(tx, s),
    period,
    items: listed.map(({ id, phrase, metrics, position, tracked }) => ({
      keywordId: id,
      phrase,
      position: position?.organic ?? null,
      previous: began.get(id)?.position ?? null,
      previousDay: began.get(id)?.day ?? null,
      volume: metrics?.value.volume ?? null,
      tracked,
      measuredAt: position?.observedAt ?? null,
    })),
  }
}
const withheldOf = async (tx: Tx, s: Scope) => {
  const kinds = await agentContext.withheldKeywordData(tx, s)
  return [
    ...(kinds.includes('metrics') ? (['volume'] as const) : []),
    ...(kinds.includes('serp') ? (['position'] as const) : []),
  ]
}
async function rankingsOf(
  db: Database,
  reader: Principal,
  site: WorkspaceId,
  path: string,
): Promise<z.input<typeof PageRankings>> {
  const service = rankingService(db)
  const period = await moduleQuery('keywords', db, reader, site, Period, rankedMonth)
  const items: RankingRow[] = []
  const key = pathKey(path)
  let page = 0
  let total: number
  do {
    // The table matches a part of the address, so other pages below this one come along.
    const found = await service.table(reader, site, {
      period,
      baseline: 'start',
      ...(key && { url: key.slice(0, 200) }),
      page: ++page,
      pageSize: rankingPageLimit,
    })
    ;({ total } = found)
    items.push(...found.items.filter(({ url }) => url && pathKey(pathIn(url)) === key))
  } while (page * rankingPageLimit < total && items.length <= listLimit)
  const withheld = await moduleQuery('keywords', db, reader, site, Withheld, withheldOf)
  return {
    period,
    more: items.length > listLimit,
    withheld,
    items: items
      .slice(0, listLimit)
      .map(({ id, phrase, position, change, flags, volume, measuredAt }) => ({
        ...{ keywordId: id, phrase, position, change, flags, volume, measuredAt },
      })),
  }
}
const Withheld = PageRankings.shape.withheld
function pathIn(address: string) {
  const { pathname, search } = new URL(address)
  return pathname + search
}

// The record of one page by its ID or address. Without the right to a measurement only its
// section is missing, with the reason.
export async function pageDetails(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  input: PageDetailsQuery,
  readers: Readers = () => actor,
) {
  const query = PageDetailsQuery.parse(input)
  const { audit = 'latest', include = ['summary', 'findings'], locale = 'en' } = query
  const recorded = include.filter(isRecorded)
  const details = await readRun(db, actor, site, audit, 'pages', PageDetails, async (context) => {
    const page = await pageFor(context, query)
    const found = page && (await pageRecord(context, page.urlId, recorded, locale))
    return found ? { ...context.about, ...found } : undefined
  })
  const { host, path } = details.page
  const missing = () => Promise.resolve({ ...unmeasured, source: null })
  const module =
    <K extends keyof typeof measuredSections>(
      area: MeasuredArea,
      feature: Feature,
      section: K,
      read: (tx: Tx, s: Scope) => Promise<z.input<(typeof measuredSections)[K]>>,
    ) =>
    () =>
      partOf(readers(area), async (reader) => {
        // Keep the module checks even when the source only knows main-site paths.
        if (host && section !== 'keywords')
          return moduleQuery(feature, db, reader, site, Unmeasured, missing)
        return moduleQuery(feature, db, reader, site, measuredSections[section], read)
      })
  const measured = {
    search: module('search_console', 'googleSearch', 'search', (tx, s) => searchOfPage(tx, s, path)),
    index: module('search_console', 'googleSearch', 'index', (tx, s) => indexOf(tx, s, path)),
    visitors: module('visitors', 'monitoring', 'visitors', (tx, s) => visitorsOfPage(tx, s, path)),
    behavior: module('visitors', 'monitoring', 'behavior', (tx, s) =>
      behaviorOfPage(tx, s, path, locale),
    ),
    keywords: module('keywords', 'keywords', 'keywords', (tx, s) =>
      keywordsOf(tx, s, pageAddress(details.page)),
    ),
    rankings: () =>
      partOf(readers('rankings'), async (reader) => {
        if (host) return moduleQuery('keywords', db, reader, site, Unmeasured, missing)
        return rankingsOf(db, reader, site, path)
      }),
    chrome_speed: () => (host ? missing() : chromeOfPage(db, actor, site, path)),
  }
  const sections: Record<string, unknown> = { ...details.sections }
  for (const section of include) if (!isRecorded(section)) sections[section] = await measured[section]()
  return PageDetails.parse({ ...details, sections })
}
