import { StudyId } from '@crawlfoundry/contracts/competitor-study'
import { studyDetailOf, studyViews, studyActions, studyTools } from './competitor-study.ts'
import type { z } from 'zod'
import { instant, type Missing, sorted } from '@crawlfoundry/contracts/agent/common'
import {
  AddCompetitor,
  ChangeCompetitor,
  Comparison,
  CompareInput,
  type Competitor,
  CompetitorExportInput,
  CompetitorOnly,
  Duel,
  DuelInput,
  FlaggedLinks,
  gapSorts,
  History,
  HistoryInput,
  type keywordGapFields,
  KeywordGaps,
  KeywordGapsInput,
  LinkGaps,
  LinkGapsInput,
  ManyCompetitors,
  OneCompetitor,
  Pool,
  PoolInput,
  RankedKeywords,
  RankedKeywordsInput,
  RemoveCompetitor,
  RemovedCompetitor,
  sample,
  SavedCompetitors,
  SavedGaps,
  SaveKeywordGaps,
  SaveLinkGaps,
  Topics,
  TopicsInput,
  trackedFiles,
} from '@crawlfoundry/contracts/agent/competitors'
import { FileReady } from '@crawlfoundry/contracts/agent/items'
import {
  CompetitorHistoryQuery,
  CompetitorMarketQuery,
  KeywordGapQuery,
  LinkGapQuery,
  type KeywordGapFilter,
} from '@crawlfoundry/contracts/competitor-insights'
import {
  BrandQuery,
  KnownBrand,
  poolHost,
  poolLimit,
  poolPageSize,
  type PoolEntry,
} from '@crawlfoundry/contracts/competitors'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { rankingPageLimit, type RankingFilter } from '@crawlfoundry/contracts/rankings'
import { addresses, agentContext, dataDays, Fault } from '../index.ts'
import { competitorInsightService } from '../competitor-insights.ts'
import { competitorAnalysisService, competitorPoolService } from '../competitors.ts'
import { linkInsightService } from '../link-insights.ts'
import { rankingService } from '../rankings.ts'
import { programInput } from './transport.ts'
import { wrong } from './execute.ts'
import {
  exported,
  fileOf,
  lacking,
  listed,
  marketOf,
  newest,
  nothing,
  own,
  paging,
  placeOf,
  portion,
  range,
  short,
  sortIn,
  written,
  type FileWay,
} from './market.ts'
import { gapTasks, taskHands } from './link-tasks.ts'
import { competitorPreview } from './market-purchases.ts'
import { pages, periodOf, reach, slice } from './paging.ts'
import { measuredBy } from './ranking-query.ts'
import { area, capability, tool, type Call } from './registry.ts'

const link = addresses.sitePaths.competitors
const words = 'keywords' as const

// ---------------------------------------------------------------- the pool
// Result lists that were bought and may not leave on this way. What they prove stays in the app.
async function withheld({ db, actor, site }: Call) {
  const kinds = await agentContext.withheldKeywordData(db, actor, site.id)
  return { serp: kinds.includes('serp'), metrics: kinds.includes('metrics') }
}
const hidden = (fields: string[]) => ({ fields, reason: 'not_shared' as const })
const entry = (row: PoolEntry, closed: boolean): z.output<typeof Competitor> => ({
  domain: row.host,
  label: row.label,
  state: row.state,
  sources: row.sources,
  evidence:
    row.evidence && !closed
      ? {
          ...row.evidence,
          overlap: portion(row.evidence.overlap / 10_000),
          visibility: portion(row.evidence.visibility / 10_000),
        }
      : null,
  confirmedAt: row.confirmedAt ? instant(row.confirmedAt) : null,
  updatedAt: instant(row.updatedAt),
})
const knownBrand = capability({
  id: 'competitors.brand',
  right: 'read',
  title: { de: 'Bekannter Markenname', en: 'Known brand name' },
  text: {
    de: 'Finde den bekannten Namen zu einer Domain, ohne sie hinzuzufügen.',
    en: 'Look up the brand name of a domain without adding it.',
  },
  input: BrandQuery,
  output: KnownBrand.omit({ workspaceId: true }),
  rest: { method: 'GET', path: '/competitors/brand/lookup' },
  untrusted: ['name'],
  example: { domain: sample.rival },
  async run({ db, actor, site }, input) {
    const { domain, name } = await competitorPoolService(db).brand(actor, site.id, input)
    return { data: { domain, name } }
  },
})
const list = capability({
  id: 'competitors.list',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  title: { de: 'Wettbewerber auflisten', en: 'List competitors' },
  text: {
    de: 'Bestätigte, vorgeschlagene oder ausgeblendete Wettbewerber mit gemeinsamen Keywords und Sichtbarkeit.',
    en: 'Confirmed, suggested or hidden competitors with shared keywords and visibility.',
  },
  input: PoolInput,
  output: Pool,
  rest: { method: 'GET', path: '/competitors' },
  untrusted: ['items.label'],
  example: {},
  async run(call, { state = 'confirmed' }) {
    const { serp } = await withheld(call)
    const service = competitorPoolService(call.db)
    let found!: Awaited<ReturnType<typeof service.list>>
    const load = async (page: number) => {
      found = await service.list(call.actor, call.site.id, { state, page })
      return found
    }
    const read = (page: Call['page']) => pages(page, poolPageSize, load, poolPageSize)
    // Suggestions known only from such lists would tell what the lists say.
    const { items, total, next } =
      serp && state === 'suggested'
        ? slice(
            call.page,
            (await read({ limit: 500, after: null, fields: null })).items.filter(({ sources }) =>
              sources.some((source) => source !== 'tracking'),
            ),
          )
        : await read(call.page)
    const { counts, limit } = found
    const rows = items.map((row) => entry(row, serp))
    return {
      data: {
        ...{ state, counts: { ...counts, suggested: serp ? null : counts.suggested } },
        ...{ limit, items: rows },
      },
      total,
      next,
      asOf: newest(rows.map(({ evidence }) => evidence?.day)),
      source: 'mixed',
      missing: serp ? [hidden(['items.evidence', 'counts.suggested'])] : [],
      link,
    }
  },
})
async function saved(call: Call, row: PoolEntry | null) {
  if (!row) throw new Fault('not_found')
  const { serp } = await withheld(call)
  const competitor = entry(row, serp)
  return {
    data: { competitor },
    missing: row.evidence && serp ? [hidden(['competitor.evidence'])] : [],
    link,
  }
}
const find = async (call: Call, domain: string) => {
  const { entries } = await competitorInsightService(call.db).entries(call.actor, call.site.id, [domain])
  return entries[0] ?? null
}
const one = capability({
  id: 'competitors.get',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Wettbewerber ansehen', en: 'Look at a competitor' },
  text: {
    de: 'Ein Wettbewerber mit Status, Herkunft und Belegen.',
    en: 'One competitor with state, origin and evidence.',
  },
  input: CompetitorOnly,
  output: OneCompetitor,
  rest: { method: 'GET', path: '/competitors/{domain}' },
  untrusted: ['competitor.label'],
  example: { domain: sample.rival },
  run: async (call, { domain }) => saved(call, await find(call, domain)),
})
const add = capability({
  id: 'competitors.create',
  right: 'write',
  idempotent: true,
  title: { de: 'Wettbewerber hinzufügen', en: 'Add a competitor' },
  text: {
    de: 'Nimmt eine Domain als Wettbewerber auf. Ist sie bekannt, ändert sich ihr Status.',
    en: 'Adds a domain as a competitor. A known one changes its state.',
  },
  input: AddCompetitor,
  output: OneCompetitor,
  rest: { method: 'POST', path: '/competitors' },
  untrusted: ['competitor.label'],
  example: { domain: 'neuer-laden.example', label: 'Neuer Laden' },
  async run(call, { domain, label, state = 'confirmed', expectedUpdatedAt }) {
    const { entry } = await competitorPoolService(call.db).change(call.actor, call.site.id, {
      ...{ domain, state },
      expectedUpdatedAt:
        typeof expectedUpdatedAt === 'string' ? Date.parse(expectedUpdatedAt) : expectedUpdatedAt,
      ...(label !== undefined && { label }),
    })
    return saved(call, entry)
  },
})
const change = capability({
  id: 'competitors.update',
  right: 'write',
  idempotent: true,
  title: { de: 'Wettbewerber ändern', en: 'Change a competitor' },
  text: {
    de: 'Bestätigt, blendet aus oder benennt einen bekannten Wettbewerber.',
    en: 'Confirms, hides or names a known competitor.',
  },
  input: ChangeCompetitor,
  output: OneCompetitor,
  rest: { method: 'PATCH', path: '/competitors/{domain}' },
  untrusted: ['competitor.label'],
  example: { domain: sample.suggested, state: 'confirmed' },
  async run(call, { domain, label, state, expectedUpdatedAt }) {
    if (label === undefined && !state) throw wrong('state', 'required')
    const known = await find(call, domain)
    if (!known && expectedUpdatedAt) throw new Fault('conflict', { reason: 'changed_since' })
    if (!known) throw new Fault('not_found')
    const { entry } = await competitorPoolService(call.db).change(call.actor, call.site.id, {
      ...{ domain, state: state ?? known.state },
      expectedUpdatedAt: expectedUpdatedAt ? Date.parse(expectedUpdatedAt) : known.updatedAt,
      ...(label !== undefined && { label }),
    })
    return saved(call, entry)
  },
})
const many = capability({
  id: 'competitors.bulk',
  right: 'write',
  idempotent: true,
  title: { de: 'Mehrere Wettbewerber setzen', en: 'Set several competitors' },
  text: {
    de: 'Bestätigt, schlägt vor oder blendet bis zu zehn Domains aus. Alle oder keine.',
    en: 'Confirms, suggests or hides up to ten domains. All of them or none.',
  },
  input: ManyCompetitors,
  output: SavedCompetitors,
  rest: { method: 'POST', path: '/competitors/bulk' },
  untrusted: ['competitors.label'],
  example: { domains: [sample.suggested], state: 'hidden' },
  async run(call, { domains, state = 'confirmed' }) {
    const names = [...new Set(domains.map(poolHost))]
    const { serp } = await withheld(call)
    const { entries } = await competitorInsightService(call.db).change(call.actor, call.site.id, {
      ...{ domains: names, state },
    })
    return {
      data: { competitors: entries.map((row) => entry(row, serp)) },
      missing: serp ? [hidden(['competitors.evidence'])] : [],
      link,
    }
  },
})
const remove = capability({
  id: 'competitors.remove',
  right: 'write',
  title: { de: 'Wettbewerber entfernen', en: 'Remove a competitor' },
  text: {
    de: 'Nimmt eine Domain aus den Wettbewerbern. Rankt sie noch für beobachtete Keywords, bleibt sie ein Vorschlag.',
    en: 'Takes a domain out of the competitors. While it ranks for watched keywords it stays as a suggestion.',
  },
  input: RemoveCompetitor,
  output: RemovedCompetitor,
  rest: { method: 'DELETE', path: '/competitors/{domain}' },
  example: { domain: sample.removable },
  async run(call, { domain, expectedUpdatedAt }) {
    const { entry } = await competitorPoolService(call.db).remove(call.actor, call.site.id, {
      domain,
      expectedUpdatedAt: expectedUpdatedAt ? Date.parse(expectedUpdatedAt) : undefined,
    })
    return {
      data: {
        domain: poolHost(domain),
        state: entry?.state ?? null,
        updatedAt: entry ? instant(entry.updatedAt) : null,
      },
      link,
    }
  },
})

// ---------------------------------------------------------------- comparison
type Chosen = z.output<typeof CompareInput>
function comparisonMarket({ device, location, market, language }: Chosen) {
  const place = marketOf({ market, language })
  if (!place && (device || location)) throw wrong('market', 'required')
  return place && { ...place, device: device ?? place.device, location: location ?? null }
}
function filterOf(asked: Chosen): RankingFilter {
  const { search, list, topic, intent, market, language, device, location } = asked
  return { tracked: true, search, list, topic, intent, market, language, device, location }
}
const spanOf = (call: Call, asked: Parameters<typeof periodOf>[1]) =>
  periodOf(call, asked, '3m', reach.ranks)
const tracked = (call: Call, asked: Chosen) => ({
  period: spanOf(call, asked).period,
  filter: filterOf(asked),
})
// The own rank tracking of the website and its competitors.
async function standing(call: Call, asked: Chosen) {
  const span = spanOf(call, asked)
  const closed = await withheld(call)
  const data = await competitorAnalysisService(call.db).analysis(call.actor, call.site.id, {
    period: span.period,
    filter: filterOf(asked),
  })
  return { span, closed, data }
}
function unmeasured(closed: { serp: boolean }, fields: string[], nothing: boolean) {
  if (closed.serp && nothing) throw new Fault('not_shared')
  return [{ fields, reason: closed.serp ? ('not_shared' as const) : ('not_measured' as const) }]
}
const overview = capability({
  id: 'competitors.overview',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Wettbewerber vergleichen', en: 'Compare competitors' },
  text: {
    de: 'Website und bestätigte Wettbewerber nebeneinander: gemessene Plätze der beobachteten Keywords und geschätzter Traffic, Keywords, Autorität und Links.',
    en: 'The website and its confirmed competitors side by side: measured places of the watched keywords and estimated traffic, keywords, authority and links.',
  },
  input: CompareInput,
  output: Comparison,
  rest: { method: 'GET', path: '/competitors/overview' },
  untrusted: ['domains.label'],
  example: { period: '3m' },
  async run(call, asked) {
    const market = comparisonMarket(asked)
    const { span, closed, data } = await standing(call, asked)
    const found = await competitorInsightService(call.db).market(call.actor, call.site.id, {
      market,
      period: span.period,
    })
    const measured = new Map(data.hosts.map((host) => [marketDomain(host.host), host]))
    const known = found.rows.filter((row) => row.day || row.linkDay)
    const bare = found.rows.filter((row) => !known.includes(row)).map((row) => row.domain)
    const estimates = await lacking(
      call,
      words,
      bare,
      { 'domains.estimated': bare.length > 0 && ['totals', 'rivals', 'history', 'linkTotals'] },
      !known.length && !data.sample,
    )
    return {
      data: {
        ...placeOf(found.market),
        sample: data.sample,
        compared: data.compared,
        measuredDay: data.day,
        domains: found.rows.map((row) => {
          const host = data.sample ? measured.get(row.domain) : undefined
          return {
            domain: row.domain,
            label: row.label,
            own: row.own,
            measured: host
              ? {
                  keywords: host.keywords,
                  top3: host.top3,
                  top10: host.top10,
                  entered: host.entered,
                  left: host.left,
                }
              : null,
            estimated: known.includes(row)
              ? {
                  day: row.day ?? row.linkDay,
                  traffic: short(row.traffic),
                  change: portion(row.change?.traffic ?? null),
                  keywords: row.keywords,
                  paidTraffic: short(row.paidTraffic),
                  valueUsd: short(row.valueUsd),
                  authority: row.authority,
                  linkingDomains: row.domains,
                  links: row.links,
                }
              : null,
          }
        }),
      },
      period: span,
      asOf: newest([data.day, ...known.map(({ day }) => day)]),
      source: 'mixed',
      coverage: { known: known.length, total: found.rows.length },
      missing: [
        ...(data.sample ? [] : unmeasured(closed, ['domains.measured'], !known.length)),
        ...estimates,
      ],
      link,
    }
  },
})
const groups = { topic: 'topics', list: 'lists', term: 'terms' } as const
const topics = capability({
  id: 'competitors.topics',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Wettbewerb nach Themen', en: 'Competition by topic' },
  text: {
    de: 'Wer bei welchem Thema unter den ersten zehn steht und wie viel Nachfrage der Website entgeht.',
    en: 'Who is among the first ten for which topic, and how much demand the website misses.',
  },
  input: TopicsInput,
  output: Topics,
  rest: { method: 'GET', path: '/competitors/topics' },
  untrusted: ['items.name'],
  example: { groupBy: 'topic', period: '3m' },
  async run(call, { groupBy, ...asked }) {
    const { span, closed, data } = await standing(call, asked)
    const names = Object.keys(groups) as (keyof typeof groups)[]
    const chosen =
      groupBy ?? names.find((name) => data[groups[name]].some(({ topic }) => topic)) ?? 'topic'
    return {
      data: {
        groupBy: chosen,
        items: data[groups[chosen]].map((row) => ({
          name: row.topic,
          keywords: row.keywords,
          top10: Object.fromEntries(data.hosts.map(({ host }, i) => [host, row.top10[i] ?? 0])),
          gapVolume: closed.metrics ? null : row.gapVolume,
        })),
      },
      period: span,
      asOf: newest([data.day]),
      source: 'calculated',
      missing: [
        ...(data.sample ? [] : unmeasured(closed, ['items'], true)),
        ...(closed.metrics && data.sample ? [hidden(['items.gapVolume'])] : []),
      ],
      link: link + '/topics',
    }
  },
})
const ranked = capability({
  id: 'competitors.keywords',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  title: { de: 'Plätze je Keyword', en: 'Places per keyword' },
  text: {
    de: 'Beobachtete Keywords mit dem eigenen Platz und dem jedes Wettbewerbers.',
    en: 'Watched keywords with the own place and that of every competitor.',
  },
  input: RankedKeywordsInput,
  output: RankedKeywords,
  rest: { method: 'GET', path: '/competitors/keywords' },
  untrusted: ['items.phrase'],
  example: { relation: 'behind', gap: 'behind' },
  async run(call, { relation, gap, ...asked }) {
    const span = spanOf(call, asked)
    const closed = await withheld(call)
    const service = rankingService(call.db)
    let found!: Awaited<ReturnType<typeof service.competitorHeatmap>>
    const {
      items: rows,
      total,
      next,
    } = await pages(
      call.page,
      rankingPageLimit,
      async (page) => {
        found = await service.competitorHeatmap(call.actor, call.site.id, {
          period: span.period,
          filter: filterOf(asked),
          ...{ relation, gap, page },
          ...{ sort: 'volume', desc: true, pageSize: rankingPageLimit },
        })
        return { items: found.rows, total: found.total }
      },
      rankingPageLimit,
    )
    const known = Object.values(found.relations).some((count) => count > 0)
    return {
      data: {
        relations: found.relations,
        items: rows.map((row) => ({
          id: row.id,
          phrase: row.phrase,
          volume: closed.metrics ? null : row.volume,
          ...(!closed.metrics && measuredBy('volume', row.volumeSource)),
          relation: row.relation,
          gap: row.gap,
          position: row.own?.position ?? null,
          rivals: Object.fromEntries(
            found.hosts.map((host, i) => [host, row.cells[i]?.position ?? null]),
          ),
        })),
      },
      period: span,
      total,
      next,
      source: 'mixed',
      missing: [
        ...(known || !total
          ? closed.serp && !known
            ? unmeasured(closed, ['items'], true)
            : []
          : unmeasured(closed, ['items.position', 'items.rivals'], true)),
        ...(closed.metrics && total ? [hidden(['items.volume'])] : []),
      ],
      link: link + '/keywords',
    }
  },
})
const historyQuery = (call: Call, asked: z.output<typeof HistoryInput>) =>
  programInput(CompetitorHistoryQuery, {
    market: comparisonMarket(asked),
    period: periodOf(call, asked, '12m', reach.window).period,
    metric: asked.metric,
  })
const history = capability({
  id: 'competitors.history',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Verlauf der Wettbewerber', en: 'History of the competitors' },
  text: {
    de: 'Traffic, Keywords, bezahlter Traffic oder verlinkende Domains je Monat für die Website und ihre Wettbewerber.',
    en: 'Traffic, keywords, paid traffic or linking domains per month for the website and its competitors.',
  },
  input: HistoryInput,
  output: History,
  rest: { method: 'GET', path: '/competitors/history' },
  example: { metric: 'traffic', period: '12m' },
  through: ({ db, actor, site }) => dataDays.lastSaved(db, actor, site.id, null),
  async run(call, asked) {
    const query = historyQuery(call, asked)
    const found = await competitorInsightService(call.db).history(call.actor, call.site.id, query)
    const bare = found.lines.filter(({ values }) => values.every((value) => value === null))
    return {
      data: {
        ...placeOf(found.market),
        metric: found.metric,
        months: found.months,
        lines: found.lines.map((line) => ({ ...line, values: line.values.map(short) })),
      },
      period: { period: found.period, interval: 'month' },
      asOf: newest(found.months),
      source: 'purchased',
      coverage: { known: found.lines.length - bare.length, total: found.lines.length },
      missing: await lacking(
        call,
        words,
        bare.map(({ domain }) => domain),
        { 'lines.values': bare.length > 0 && [found.metric === 'domains' ? 'linkHistory' : 'history'] },
        bare.length === found.lines.length,
      ),
      link,
    }
  },
})
function sidesOf(call: Call, domain: string, against: string | undefined) {
  const other = against ?? call.site.domain
  if (poolHost(domain) === poolHost(other)) throw wrong(against ? 'against' : 'domain', 'invalid_value')
  return { a: other, b: domain }
}
const duel = capability({
  id: 'competitors.duel',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  title: { de: 'Direkter Vergleich', en: 'Head to head' },
  text: {
    de: 'Zwei Domains Keyword für Keyword, mit Führungswechseln und den stärksten Seiten des Wettbewerbers.',
    en: 'Two domains keyword by keyword, with changes of the lead and the strongest pages of the competitor.',
  },
  input: DuelInput,
  output: Duel,
  rest: { method: 'GET', path: '/competitors/{domain}/duel' },
  untrusted: ['items.phrase', 'recent.phrase', 'pages.url'],
  example: { domain: sample.rival, period: '3m' },
  async run(call, { domain, against, ...asked }) {
    const span = spanOf(call, asked)
    const closed = await withheld(call)
    const found = await competitorAnalysisService(call.db).duel(call.actor, call.site.id, {
      ...sidesOf(call, domain, against),
      period: span.period,
      filter: filterOf(asked),
    })
    const { items, next } = slice(call.page, found.points)
    const volume = <T>(value: T) => (closed.metrics ? null : value)
    return {
      data: {
        a: found.a,
        b: found.b,
        changes: found.changes,
        recent: found.recent,
        pages: found.pages.slice(0, 5).map(({ url, keywords, top10, best, ...page }) => ({
          ...{ url, keywords, top10, best },
          volume: volume(page.volume),
        })),
        items: items.map(({ volumeSource, ...point }) => ({
          ...{ ...point, volume: volume(point.volume) },
          ...(!closed.metrics && measuredBy('volume', volumeSource)),
        })),
      },
      period: span,
      total: found.points.length,
      next,
      asOf: newest([found.day]),
      source: 'mixed',
      missing: [
        ...(found.total ? [] : unmeasured(closed, ['items'], true)),
        ...(closed.metrics && found.total ? [hidden(['items.volume', 'pages.volume'])] : []),
      ],
      link: addresses.sitePaths.duel(found.a, found.b),
    }
  },
})

// ---------------------------------------------------------------- gaps
type GapFilter = { [K in keyof typeof keywordGapFields]?: z.output<(typeof keywordGapFields)[K]> }
const gapFilter = (asked: GapFilter): z.input<typeof KeywordGapFilter> => ({
  kind: asked.kind,
  rivals: asked.rivals,
  search: asked.search,
  volume: range('volume', asked.volumeMin, asked.volumeMax),
  difficulty: range('difficulty', asked.difficultyMin, asked.difficultyMax),
  intents: asked.intents,
  minRivals: asked.minRivals,
  hidden: asked.hidden,
})
const ordered = <T extends string>(names: readonly T[], sort: string | undefined) => {
  if (!sort) return {}
  const { by, desc } = sorted(sort)
  return { sort: sortIn(names, by), direction: desc ? ('desc' as const) : ('asc' as const) }
}
const keywordGapQuery = (_: Call, asked: z.output<typeof KeywordGapsInput>) =>
  programInput(KeywordGapQuery, {
    market: comparisonMarket(asked),
    ...gapFilter(asked),
    ...ordered(gapSorts.keywords, asked.sort),
  })
const noCompetitors: Missing[] = [
  { fields: ['items'], reason: 'not_measured', next: 'Add a competitor first with competitors_save.' },
]
const keywordGaps = capability({
  id: 'competitors.keyword_gaps',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  usual: 10,
  title: { de: 'Keyword-Lücken', en: 'Keyword gaps' },
  text: {
    de: 'Vergleiche Keywords aus gespeicherten Listen. Mit exclusive siehst du, wo nur deine Website erscheint.',
    en: 'Compare keywords from saved lists. Use exclusive to see where only your website ranks.',
  },
  input: KeywordGapsInput,
  output: KeywordGaps,
  rest: { method: 'GET', path: '/keyword-gaps' },
  untrusted: ['items.phrase', 'items.rivals.url'],
  example: { kind: 'missing', volumeMin: 50 },
  async run(call, asked) {
    const query = keywordGapQuery(call, asked)
    const found = await competitorInsightService(call.db).keywordGaps(call.actor, call.site.id, {
      ...query,
      ...paging(call),
    })
    return {
      data: {
        domain: found.domain,
        ...placeOf(found.market),
        compared: found.compared,
        unknown: found.missing,
        unavailable: found.unavailable,
        intentCounts: found.intentCounts,
        note: listed,
        // Only the first supplier sells these lists.
        items: found.rows.map(({ volumeDay, ...row }) => ({
          ...{ ...row, traffic: short(row.traffic) },
          ...(volumeDay &&
            measuredBy('volume', { source: 'provider', observedAt: Date.parse(volumeDay) })),
        })),
      },
      total: found.total,
      next: found.nextCursor,
      asOf: newest(found.compared.map(({ day }) => day)),
      source: 'purchased',
      coverage: {
        known: found.compared.length,
        total: found.compared.length + found.missing.length,
      },
      missing:
        !found.compared.length && !found.missing.length
          ? noCompetitors
          : await lacking(
              call,
              words,
              [found.domain, ...found.missing],
              {
                [found.compared.length ? 'compared' : 'items']:
                  found.missing.length > 0 && (query.kind === 'missing' ? ['gap'] : ['ranked']),
              },
              !found.compared.length,
            ),
      link,
    }
  },
})
const linkGapQuery = (_: Call, asked: z.output<typeof LinkGapsInput>) =>
  programInput(LinkGapQuery, {
    ...{ rivals: asked.rivals, search: asked.search, minRivals: asked.minRivals, flag: asked.flag },
    authority: range('authority', asked.authorityMin, undefined),
    spam: range('spam', undefined, asked.spamMax),
    ...ordered(gapSorts.links, asked.sort),
  })
const gapList = (backlinks: boolean) =>
  capability({
    id: backlinks ? 'backlinks.link_gaps' : 'competitors.link_gaps',
    right: 'read',
    paged: true,
    title: { de: 'Link-Lücken', en: 'Link gaps' },
    text: {
      de: 'Domains, die auf Wettbewerber verlinken und nicht auf die Website.',
      en: 'Domains that link to competitors and not to the website.',
    },
    input: LinkGapsInput,
    output: LinkGaps,
    rest: { method: 'GET', path: backlinks ? '/backlinks/gaps' : '/link-gaps' },
    untrusted: ['items.note'],
    example: { authorityMin: 10, flag: 'open' },
    async run(call, asked) {
      const found = await competitorInsightService(call.db).linkGaps(call.actor, call.site.id, {
        ...linkGapQuery(call, asked),
        ...paging(call),
      })
      return {
        data: {
          domain: found.domain,
          compared: found.compared,
          unknown: found.missing,
          items: found.rows,
        },
        total: found.total,
        next: found.nextCursor,
        asOf: newest(found.compared.map(({ day }) => day)),
        source: 'purchased',
        coverage: {
          known: found.compared.length,
          total: found.compared.length + found.missing.length,
        },
        missing:
          !found.compared.length && !found.missing.length
            ? noCompetitors
            : await lacking(
                call,
                'backlinks',
                [found.domain, ...found.missing],
                {
                  [found.compared.length ? 'compared' : 'items']: found.missing.length > 0 && [
                    'linkGap',
                  ],
                },
                !found.compared.length,
              ),
        link: backlinks ? addresses.sitePaths.backlinks : link,
      }
    },
  })
const linkGaps = gapList(false)
export const backlinkGaps = gapList(true)
const saveKeywords = capability({
  id: 'competitors.save_keyword_gaps',
  right: 'write',
  idempotent: true,
  title: { de: 'Keyword-Lücken verwenden', en: 'Use keyword gaps' },
  text: {
    de: 'Übernimmt Lücken als Keywords, macht Aufgaben daraus, blendet sie aus oder wieder ein. Rankings danach mit rankings_track beobachten. Kostenlos.',
    en: 'Takes gaps over as keywords, makes tasks of them, hides them or shows them again. To watch rankings use rankings_track afterwards. Free.',
  },
  input: SaveKeywordGaps,
  output: SavedGaps,
  rest: { method: 'POST', path: '/keyword-gaps/bulk' },
  example: { change: 'save', phrases: [sample.gap] },
  async run(call, { change, phrases, filter, except, list, tags, rivals, ...place }) {
    if (!phrases === !filter)
      throw wrong(phrases ? 'filter' : 'phrases', phrases ? 'one_of' : 'required')
    if (except && !filter) throw wrong('except', 'only_filter')
    if (change !== 'save')
      for (const [name, value] of Object.entries({ list, tags }))
        if (value !== undefined) throw wrong(name, 'only_save')
    if (change !== 'task' && rivals) throw wrong('rivals', 'only_task')
    if (change === 'task') taskHands(call)
    const { matched, changed, known } = await competitorInsightService(call.db).changeKeywordGaps(
      call.actor,
      call.site.id,
      {
        market: comparisonMarket(place),
        selection: phrases
          ? { kind: 'phrases', phrases }
          : { kind: 'filter', filter: gapFilter(filter ?? {}), except },
        action:
          change === 'save'
            ? { do: change, list, tags }
            : change === 'task'
              ? { do: change, rivals }
              : { do: change },
      },
    )
    // A task needs the gap itself. A phrase that is none makes nothing.
    if (!matched || (change === 'task' && !changed && !known)) {
      if (change !== 'task' && filter?.kind && filter.kind !== 'missing')
        return nothing(call, words, [own(call), ...(filter.rivals ?? [])], ['ranked'])
      return nothing(call, words, [own(call)], ['gap'])
    }
    return { data: { matched, changed, known }, link }
  },
})
// The link gaps share their marks with the backlinks. A task made of them joins here.
const saveLinks = capability({
  id: 'competitors.save_link_gaps',
  right: 'write',
  idempotent: true,
  title: { de: 'Link-Lücken bewerten', en: 'Judge link gaps' },
  text: {
    de: 'Merkt verlinkende Domains als wichtig vor oder blendet sie aus, mit Notiz.',
    en: 'Marks linking domains as important or ignored, with a note.',
  },
  input: SaveLinkGaps,
  output: FlaggedLinks,
  rest: { method: 'POST', path: '/link-gaps/bulk' },
  example: { domains: [sample.linkGap], flag: 'important', note: 'Redaktion anschreiben' },
  async run(call, { domains, flag, note }) {
    if (flag === undefined && note === undefined) throw wrong('flag', 'required')
    const { changed } = await linkInsightService(call.db).mark(call.actor, call.site.id, {
      domains,
      ...(flag && { flag: flag === 'none' ? null : flag }),
      ...(note !== undefined && { note }),
    })
    return { data: { changed }, link }
  },
})
const tracks = (type: string) => trackedFiles.some((name) => name === type)
const files = {
  study: fileOf(StudyId, (_, asked) => asked),
  market: fileOf(
    CompareInput.omit({ intent: true, search: true, list: true, topic: true }),
    (call, asked) =>
      programInput(CompetitorMarketQuery, {
        market: comparisonMarket(asked),
        period: spanOf(call, asked).period,
      }),
  ),
  history: fileOf(HistoryInput, historyQuery),
  keyword_gaps: fileOf(KeywordGapsInput, keywordGapQuery),
  link_gaps: fileOf(LinkGapsInput, linkGapQuery),
  topics: fileOf(TopicsInput, (call, { groupBy = 'topic', ...asked }) => ({
    ...tracked(call, asked),
    groupBy: groups[groupBy],
  })),
  keywords: fileOf(RankedKeywordsInput, (call, { relation, gap, ...asked }) => ({
    ...tracked(call, asked),
    ...{ relation, gap, sort: 'volume', desc: true },
  })),
  duel: fileOf(DuelInput, (call, { domain, against, ...asked }) => ({
    ...tracked(call, asked),
    ...sidesOf(call, domain, against),
  })),
} satisfies Record<z.output<typeof CompetitorExportInput>['type'], FileWay>
const file = capability({
  id: 'competitors.export',
  right: 'read',
  title: { de: 'Wettbewerb als Datei', en: 'Competition as a file' },
  text: {
    de: 'Marktzahlen, Verlauf, Lücken, Themen, Tiefenanalysen, Plätze je Keyword oder ein direkter Vergleich als CSV, Excel oder JSON mit denselben Filtern wie die Liste.',
    en: 'Market figures, history, gaps, topics, deep analyses, places per keyword or a duel as CSV, Excel or JSON with the filters of the list.',
  },
  input: CompetitorExportInput,
  output: FileReady,
  rest: { method: 'GET', path: '/competitors/export' },
  example: { type: 'keyword_gaps', format: 'csv', kind: 'missing' },
  async run(call, { type, ...given }) {
    if (type === 'study') {
      await studyDetailOf(call, programInput(StudyId, { id: given.id }))
      return { data: await written(call, 'competitors.study', files.study, given) }
    }
    if (tracks(type)) {
      const closed = await withheld(call)
      const data = await written(call, 'competitors.' + type, files[type], given)
      return {
        data,
        missing: [
          ...(closed.serp ? unmeasured(closed, ['rows'], !data.rows) : []),
          ...(closed.metrics ? [hidden(['volume'])] : []),
        ],
      }
    }
    return exported(
      call,
      'competitors.' + type,
      files[type],
      given,
      type === 'link_gaps' ? 'backlinks' : words,
      null,
    )
  },
})

export const competitors = area(
  'competitors',
  { de: 'Wettbewerb', en: 'Competitors' },
  {
    tools: [
      tool(
        {
          name: 'competitors_get',
          title: { de: 'Wettbewerber ansehen und vergleichen', en: 'Look at and compare competitors' },
          text: {
            de: `Alles Gespeicherte zu den Wettbewerbern der Website. list: bis zu ${poolLimit} bestätigte, mit state suggested die Vorschläge aus den Suchergebnissen, one: einer davon. overlap und visibility sind Anteile von 0 bis 1: gemeinsame Keywords, und Klicks gemessen an Platz 1 für jedes beobachtete Keyword. overview, topics, keywords, history: die Website gegen ihre bestätigten Wettbewerber. duel: zwei Domains direkt. gaps vergleicht gespeicherte Keywords. Mit exclusive siehst du, wo nur du erscheinst. link_gaps: Domains, die nur auf Wettbewerber verlinken. Kostenlos.`,
            en: `What is saved about the competitors of the website. list: up to ${poolLimit} confirmed ones, with state suggested those found in search results, one: a single one. overlap and visibility are shares from 0 to 1: keywords in common, and clicks measured against place 1 for every watched keyword. overview, topics, keywords, history: the website against its confirmed competitors, start with overview for "who is ahead of us". duel: two domains side by side. gaps compares saved keywords. Use exclusive for keywords only the website ranks for. link_gaps: domains that link to competitors only. unknown names competitors without saved data for the comparison. Free. competitors_save confirms or hides competitors and takes gaps over, competitors_preview prices missing data. For any other domains use domains_compare.`,
          },
        },
        {
          view: {
            ...{ list, ...studyViews, one, overview, topics, keywords: ranked, history, duel },
            ...{ gaps: keywordGaps, link_gaps: linkGaps, brand: knownBrand },
          },
        },
      ),
      tool(
        {
          name: 'competitors_save',
          title: { de: 'Wettbewerber und Lücken speichern', en: 'Manage competitors and use gaps' },
          text: {
            de: 'Fügt Wettbewerber hinzu, bestätigt, benennt, blendet aus oder entfernt sie (add, change, set, remove). gap_keywords übernimmt Keyword-Lücken, macht Aufgaben daraus oder blendet sie aus. Rankings danach mit rankings_track beobachten. gap_links bewertet Link-Lücken, gap_link_tasks macht je Domain eine Aufgabe daraus. Kostenlos.',
            en: 'Adds competitors, confirms, names, hides or removes them (add, change, set, remove). hidden keeps a domain from being suggested again. Confirmed ones appear in every comparison. gap_keywords takes keyword gaps over as keywords, makes tasks of them or hides them. To watch rankings use rankings_track afterwards. gap_links marks link gaps as important or ignored, gap_link_tasks opens a task per domain. Tasks need the right to write in the Action Center. Free. Read the gaps first with competitors_get, views gaps and link_gaps.',
          },
        },
        {
          action: {
            ...studyActions,
            ...{ add, change, set: many, remove },
            ...{ gap_keywords: saveKeywords, gap_links: saveLinks, gap_link_tasks: gapTasks },
          },
        },
      ),
      ...studyTools,
      competitorPreview,
    ],
    rest: [file],
    through: ({ db, actor, site }) => dataDays.lastMeasured(db, actor, site.id, 'positions'),
  },
)
