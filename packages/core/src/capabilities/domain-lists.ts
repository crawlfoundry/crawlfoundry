import type { z } from 'zod'
import { instant, sorted } from '@crawlfoundry/contracts/agent/common'
import {
  Changes,
  ChangesInput,
  DomainKeywords,
  DomainKeywordsInput,
  DomainOnly,
  KeywordCourse,
  KeywordCourseInput,
  listSorts,
  PageKeywordsInput,
  Pages,
  PagesInput,
  Rivals,
  RivalsInput,
  sample,
  SnapshotInput,
  SnapshotRows,
  Snapshots,
  SnapshotsInput,
  Timeline,
  trendMetrics,
  Trends,
  TrendsInput,
  type keywordFields,
} from '@crawlfoundry/contracts/agent/domains'
import { partOf } from '@crawlfoundry/contracts/agent/market'
import {
  DomainChangeQuery,
  DomainKeywordQuery,
  type DomainKeywordFilter,
} from '@crawlfoundry/contracts/domain-insights'
import type { ProfileModule } from '@crawlfoundry/contracts/domain-profile'
import { sortBy, type SavedLists } from '@crawlfoundry/contracts/market-insights'
import { domainInsightService } from '../domain-insights.ts'
import { domainProfileService } from '../domain-profile.ts'
import { savedListService } from '../saved-lists.ts'
import { programInput } from './transport.ts'
import {
  domain,
  domainTab,
  home,
  linkTotals,
  missingPageMoves,
  movesOf,
  pageSum,
  read,
  scope,
  siteMarket,
  totals,
  words,
} from './domain-views.ts'
import { wrong } from './execute.ts'
import {
  comparedLists,
  daysOf,
  intervalFor,
  keptLists,
  lacking,
  listed,
  newest,
  own,
  paging,
  placeOf,
  portion,
  range,
  short,
  sortIn,
  thin,
  unlessClosed,
} from './market.ts'
import { periodOf, reach, slice } from './paging.ts'
import { capability, type Call } from './registry.ts'

// Lists and series of one domain, and the lists this website fetched itself.

// ---------------------------------------------------------------- keywords
type Filter = { [K in keyof typeof keywordFields]?: z.output<(typeof keywordFields)[K]> }
export function filterOf(asked: Filter): z.input<typeof DomainKeywordFilter> {
  const { kind = 'organic', state = 'current', rival, page, intents, serpTypes, withoutBrand } = asked
  if (kind !== 'organic' && state !== 'current') throw wrong('state', 'only_organic')
  if (rival !== undefined && kind !== 'gap') throw wrong('rival', 'only_gap')
  return {
    ...{ kind, state, rival, page, intents, serpTypes, withoutBrand },
    search: asked.search,
    position: range('position', asked.positionMin, asked.positionMax),
    volume: range('volume', asked.volumeMin, asked.volumeMax),
    traffic: range('traffic', asked.trafficMin, undefined),
    difficulty: range('difficulty', asked.difficultyMin, asked.difficultyMax),
  }
}
export const keywordQuery = (
  call: Call,
  { sort = '-traffic', ...asked }: z.output<typeof DomainKeywordsInput>,
) => {
  const { by, desc } = sorted(sort)
  return programInput(DomainKeywordQuery, {
    ...scope(call, asked),
    ...filterOf(asked),
    sort: by,
    direction: desc ? 'desc' : 'asc',
  })
}
const keywordModules = { organic: ['ranked'], paid: ['paid'], gap: ['gap'] } as const
async function keywordList(call: Call, query: z.output<typeof DomainKeywordQuery>) {
  const found = await domainInsightService(call.db).keywords(call.actor, call.site.id, {
    ...query,
    ...paging(call),
  })
  const stand = (list: typeof found.stand) =>
    list && { day: list.day, rows: list.rows, whole: list.whole }
  // Only new, lost and moved keywords need the list before.
  const proof = found.unknown ?? ('proven' as const)
  const missing = await lacking(
    call,
    words,
    [found.domain],
    { items: !found.day && keywordModules[query.kind] },
    !found.day,
  )
  return {
    data: {
      domain: found.domain,
      ...placeOf(found.market),
      list: stand(found.stand),
      earlier: stand(found.earlier),
      proof,
      note: listed,
      items: found.rows.map((row) => ({
        phrase: row.phrase,
        position: row.position,
        ...movesOf(row),
        url: row.url,
        volume: row.volume,
        traffic: short(row.traffic),
        difficulty: row.difficulty,
        intent: row.intent,
        cpc:
          row.cpcMinor === null || !row.currency
            ? null
            : { minor: row.cpcMinor, currency: row.currency },
        serpTypes: row.serpTypes,
        rival: row.rival ?? null,
      })),
    },
    total: found.total,
    next: found.nextCursor,
    asOf: newest([found.day]),
    source: read.source,
    missing,
    link: home,
  }
}
// Everything but the price of a click and the elements of the result page.
const wordColumns: [string, ...string[]] = [
  'phrase',
  ...['position', 'move', 'change', 'url', 'volume'],
  ...['traffic', 'difficulty', 'intent', 'rival'],
]
export const keywords = capability({
  id: 'domains.keywords',
  own: ['strategist'],
  right: read.right,
  paged: true,
  brief: wordColumns,
  title: { de: 'Keywords einer Domain', en: 'Keywords of a domain' },
  text: {
    de: 'Wofür eine Domain rankt, mit Position, Bewegung, Seite, Suchvolumen, Traffic und Schwierigkeit. Auch neue, verlorene und bezahlte Keywords sowie Lücken.',
    en: 'What a domain ranks for, with position, movement, page, search volume, traffic and difficulty. Also new, lost and paid keywords and gaps.',
  },
  input: DomainKeywordsInput,
  output: DomainKeywords,
  rest: { method: 'GET', path: '/domains/{domain}/keywords' },
  untrusted: ['items.phrase', 'items.url'],
  example: { domain, positionMin: 4, positionMax: 20, sort: '-volume' },
  run: (call, asked) => keywordList(call, keywordQuery(call, asked)),
})
export const pageKeywords = capability({
  id: 'domains.page_keywords',
  own: ['strategist'],
  right: read.right,
  paged: true,
  brief: wordColumns,
  title: { de: 'Keywords einer Seite', en: 'Keywords of a page' },
  text: {
    de: 'Wofür eine einzelne Seite der Domain rankt, das meiste Traffic zuerst.',
    en: 'What a single page of the domain ranks for, the most traffic first.',
  },
  input: PageKeywordsInput,
  output: DomainKeywords,
  rest: { method: 'GET', path: '/domains/{domain}/pages/keywords' },
  untrusted: ['items.phrase', 'items.url'],
  example: { domain, url: sample.page },
  run: (call, { url, ...asked }) => keywordList(call, keywordQuery(call, { ...asked, page: url })),
})
export const course = capability({
  id: 'domains.keyword_history',
  own: ['strategist'],
  right: read.right,
  title: { de: 'Verlauf eines Keywords', en: 'History of a keyword' },
  text: {
    de: 'Position, Seite und Traffic einer Domain zu einem Keyword in jeder gespeicherten Liste des Zeitraums.',
    en: 'Position, page and traffic of a domain for one keyword in every saved list of the period.',
  },
  input: KeywordCourseInput,
  output: KeywordCourse,
  rest: { method: 'GET', path: '/domains/{domain}/keywords/{phrase}' },
  untrusted: ['points.url'],
  example: { domain, phrase: sample.phrase, period: '12m' },
  async run(call, { phrase, ...asked }) {
    const span = periodOf(call, asked, '12m', reach.window)
    const found = await domainInsightService(call.db).keywordCourse(call.actor, call.site.id, {
      ...scope(call, asked),
      period: span.period,
      phrase,
    })
    return {
      data: {
        domain: found.domain,
        ...placeOf(found.market),
        phrase: found.phrase,
        points: found.points.map(({ day, position, whole, url, traffic }) => ({
          day,
          // An excerpt without the keyword proves nothing.
          state: position ? ('found' as const) : whole ? ('not_found' as const) : ('unknown' as const),
          position,
          url,
          traffic: short(traffic),
        })),
      },
      period: span,
      asOf: newest(found.points.map(({ day }) => day)),
      source: read.source,
      missing: await lacking(
        call,
        words,
        [found.domain],
        { points: !found.points.length && ['ranked'] },
        !found.points.length,
      ),
      link: home,
    }
  },
})

// ---------------------------------------------------------------- pages and rivals
export const pageQuery = (
  call: Call,
  { sort = '-traffic', search, path, moved, ...asked }: z.output<typeof PagesInput>,
) => {
  const { by, desc } = sorted(sort)
  const direction = desc ? ('desc' as const) : ('asc' as const)
  return { ...scope(call, asked), search, path, moved, sort: sortIn(listSorts.pages, by), direction }
}
export const pages = capability({
  id: 'domains.pages',
  own: ['strategist'],
  right: read.right,
  paged: true,
  title: { de: 'Seiten einer Domain', en: 'Pages of a domain' },
  text: {
    de: 'Die stärksten Seiten mit Traffic, Keywords, Top 10, Bewegungen und Links.',
    en: 'The strongest pages with traffic, keywords, top 10, movements and links.',
  },
  input: PagesInput,
  output: Pages,
  rest: { method: 'GET', path: '/domains/{domain}/pages' },
  untrusted: ['items.url'],
  example: { domain, sort: '-traffic' },
  async run(call, asked) {
    const found = await domainInsightService(call.db).pages(call.actor, call.site.id, {
      ...pageQuery(call, asked),
      ...paging(call),
    })
    const known = found.parts.some(({ part }) => part !== 'links')
    return {
      data: {
        domain: found.domain,
        ...placeOf(found.market),
        note: pageSum,
        items: found.rows.map((row) => ({
          url: row.url,
          keywords: row.keywords,
          top10: row.top10,
          traffic: short(row.traffic),
          valueUsd: short(row.valueUsd),
          up: row.up,
          down: row.down,
          links: row.links,
        })),
      },
      total: found.total,
      next: found.nextCursor,
      asOf: newest(found.parts.map(({ day }) => day)),
      source: read.source,
      missing: [
        ...missingPageMoves(found.rows, 'items'),
        ...(await lacking(
          call,
          words,
          [found.domain],
          {
            items: !known && ['pages', 'ranked'],
            'items.links': !found.parts.some(({ part }) => part === 'links') && ['linkPages'],
          },
          !known,
        )),
      ],
      link: home,
    }
  },
})
export const rivals = capability({
  id: 'domains.rivals',
  own: ['strategist'],
  right: read.right,
  paged: true,
  title: { de: 'Wettbewerber einer Domain', en: 'Competitors of a domain' },
  text: {
    de: 'Domains, die für dieselben Keywords ranken, mit gemeinsamen Keywords und Traffic.',
    en: 'Domains that rank for the same keywords, with shared keywords and traffic.',
  },
  input: RivalsInput,
  output: Rivals,
  rest: { method: 'GET', path: '/domains/{domain}/rivals' },
  example: { domain },
  async run(call, { sort = '-shared', ...asked }) {
    const { by, desc } = sorted(sort)
    const key = sortIn(listSorts.rivals, by)
    const found = await domainInsightService(call.db).market(
      call.actor,
      call.site.id,
      scope(call, asked),
    )
    const { items, total, next } = slice(
      call.page,
      sortBy(found.rivals, (row) => row[key], desc),
    )
    return {
      data: {
        domain: found.domain,
        ...placeOf(found.market),
        items: items.map((row) => ({
          ...row,
          averagePosition: short(row.averagePosition),
          traffic: short(row.traffic),
        })),
      },
      total,
      next,
      asOf: newest(found.parts.flatMap(({ part, day }) => (part === 'rivals' ? [day] : []))),
      source: read.source,
      missing: await lacking(call, words, [found.domain], { items: !total && ['rivals'] }, !total),
      link: domainTab('market'),
    }
  },
})

// ---------------------------------------------------------------- series, saved lists, changes
const flows = new Set(['newDomains', 'lostDomains', 'newLinks', 'lostLinks'])
export const trends = capability({
  id: 'domains.trends',
  own: ['strategist'],
  right: read.right,
  title: { de: 'Zeitreihen einer Domain', en: 'Series of a domain' },
  text: {
    de: 'Bis zu sechs Kennzahlen über die Zeit mit Anfang, Ende, Hoch, Tief und Veränderung.',
    en: 'Up to six figures over time with first, last, high, low and change.',
  },
  input: TrendsInput,
  output: Trends,
  rest: { method: 'GET', path: '/domains/{domain}/trends' },
  example: { domain, metrics: ['traffic', 'links'], period: '12m', interval: 'month' },
  async run(call, { metrics = ['traffic', 'keywords'] as const, interval: wanted, ...asked }) {
    const span = periodOf(call, asked, '12m', reach.open)
    const interval = intervalFor(span.period, wanted)
    const place = scope(call, asked)
    const market =
      place.market ??
      siteMarket((await domainInsightService(call.db).market(call.actor, call.site.id, place)).market)
    const names = [...new Set(metrics)]
    const found = await domainProfileService(call.db).trends(call.actor, call.site.id, {
      domain: place.domain,
      market,
      ...span.period,
      figures: names.map((name) => trendMetrics[name]),
    })
    const of = new Map(found.trends.map((trend) => [trend.figure, trend]))
    const lines = names.map((metric) => {
      const trend = of.get(trendMetrics[metric])
      const points = thin(trend?.points ?? [], interval, (sum, next) =>
        flows.has(metric) ? { ...next, value: sum.value + next.value } : next,
      ).map(({ day, value }) => ({ day, value: short(value) }))
      const values = points.map(({ value }) => value)
      const change = trend?.change
      return {
        metric,
        first: points[0] ?? null,
        last: points.at(-1) ?? null,
        high: values.length ? Math.max(...values) : null,
        low: values.length ? Math.min(...values) : null,
        change:
          change && !flows.has(metric)
            ? { by: short(change.delta), ratio: portion(change.ratio) }
            : null,
        points,
      }
    })
    const eurPerUsd = lines.some(({ metric, points }) => metric === 'valueUsd' && points.length)
      ? await call.purchases?.displayRate(call.actor, call.site.id)
      : null
    const bare = lines.filter(({ points }) => !points.length)
    return {
      data: {
        domain: found.domain,
        market: market.market,
        language: market.language,
        interval,
        ...(eurPerUsd && { eurPerUsd }),
        trends: lines,
      },
      period: { ...span, interval },
      asOf: newest(lines.map(({ last }) => last?.day)),
      source: read.source,
      missing: await lacking(
        call,
        words,
        [found.domain],
        Object.fromEntries(
          bare.map(({ metric }) => [
            'trends.' + metric,
            /domain|link|authority/i.test(metric)
              ? [...linkTotals, 'linkChanges' as const]
              : [...totals, 'ranked' as const],
          ]),
        ),
        bare.length === lines.length,
      ),
      link: domainTab('history'),
    }
  },
})
export const timeline = capability({
  id: 'domains.timeline',
  own: ['strategist'],
  right: read.right,
  paged: true,
  title: { de: 'Abrufe zu einer Domain', en: 'Fetches of a domain' },
  text: {
    de: 'Jeder Abruf mit Tag, Teil, Land und Umfang, der neueste zuerst.',
    en: 'Every fetch with day, part, country and size, the newest first.',
  },
  input: DomainOnly.pick({ domain: true }),
  output: Timeline,
  rest: { method: 'GET', path: '/domains/{domain}/timeline' },
  untrusted: ['items.target'],
  example: { domain },
  async run(call, asked) {
    const { db, actor, site } = call
    const wanted = asked.domain ?? own(call)
    const service = domainProfileService(db)
    const load = (group: 'keywords' | 'backlinks') =>
      service.observations(actor, site.id, { domain: wanted, group })
    const all = [
      ...(await load('keywords')).observations,
      ...((await unlessClosed(load('backlinks')))?.observations ?? []),
    ]
      .filter((row) => !row.erased)
      .sort((a, b) => b.fetchedAt - a.fetchedAt)
    const { items, total, next } = slice(call.page, all)
    return {
      data: {
        domain: wanted,
        items: items.map((row) => ({
          day: row.day,
          part: partOf[row.module],
          market: row.market,
          rival: row.rival,
          target: row.target?.path ?? null,
          rows: row.rows,
          total: row.total,
          partial: row.partial,
          own: row.own,
          compacted: row.compacted,
        })),
      },
      total,
      next,
      asOf: all[0]?.fetchedAt,
      source: read.source,
      missing: await lacking(
        call,
        words,
        [wanted],
        { items: !total && (Object.keys(partOf) as ProfileModule[]) },
        !total,
      ),
      link: domainTab('history'),
    }
  },
})
export const snapshotOf = (row: z.output<typeof SavedLists>['rows'][number]) => ({
  id: row.id,
  domain: row.domain,
  parts: row.parts.flatMap((name) => partOf[name as ProfileModule] ?? []),
  market: row.market,
  rival: row.rival,
  target: row.target,
  day: row.day,
  rows: row.rows,
  fetchedAt: instant(row.fetchedAt),
})
export const snapshots = capability({
  id: 'domains.snapshots',
  own: ['strategist'],
  right: read.right,
  paged: true,
  title: { de: 'Gespeicherte Listen', en: 'Saved lists' },
  text: {
    de: 'Die Listen, die diese Website selbst abgerufen hat, mit Kennung zum Lesen und Löschen.',
    en: 'The lists this website fetched itself, with the ID to read or delete them.',
  },
  input: SnapshotsInput,
  output: Snapshots,
  rest: { method: 'GET', path: '/domain-snapshots' },
  untrusted: ['items.target'],
  example: {},
  async run(call, asked) {
    const found = await savedListService(call.db).list(call.actor, call.site.id, words, {
      ...asked,
      ...paging(call),
    })
    return {
      data: { items: found.rows.map(snapshotOf) },
      total: found.total,
      next: found.nextCursor,
      asOf: newest(found.rows.map(({ day }) => day)),
      source: read.source,
      missing: await keptLists(call, words),
      link: domainTab('history'),
    }
  },
})
// Raw rows are long, so a tool gets fewer at once.
export async function snapshotRows(call: Call, group: 'keywords' | 'backlinks', id: string) {
  const page = paging(call, call.channel === 'mcp' ? 25 : 500)
  const service = savedListService(call.db)
  const { list, rows, total, nextCursor } = await service.rows(call.actor, call.site.id, group, {
    id,
    ...page,
  })
  return {
    data: {
      snapshot: snapshotOf(list),
      items: rows.map(({ n, part, values }) => ({ n, part: partOf[part as ProfileModule], values })),
    },
    total,
    next: nextCursor,
    asOf: list.fetchedAt,
    source: read.source,
  }
}
export const snapshot = capability({
  id: 'domains.snapshot',
  own: ['strategist'],
  right: read.right,
  paged: true,
  usual: 10,
  title: { de: 'Gespeicherte Liste lesen', en: 'Read a saved list' },
  text: {
    de: 'Die Zeilen einer gespeicherten Liste, wie sie geliefert wurden.',
    en: 'The rows of one saved list as they were delivered.',
  },
  input: SnapshotInput,
  output: SnapshotRows,
  rest: { method: 'GET', path: '/domain-snapshots/{id}' },
  untrusted: ['items.values', 'snapshot.target'],
  example: { id: sample.snapshot },
  run: async (call, { id }) => ({
    ...(await snapshotRows(call, words, id)),
    link: domainTab('history'),
  }),
})
export const changeQuery = (call: Call, { state, ...asked }: z.output<typeof ChangesInput>) =>
  programInput(DomainChangeQuery, { ...scope(call, asked), ...daysOf(call, asked), state })
export const changes = capability({
  id: 'domains.changes',
  own: ['strategist'],
  right: read.right,
  paged: true,
  title: { de: 'Was sich geändert hat', en: 'What changed' },
  text: {
    de: 'Neue, verlorene, gestiegene und gefallene Keywords zwischen den gespeicherten Listen zweier Tage, die größte Änderung zuerst. Ohne Zeitraum die letzten beiden vollständigen Listen.',
    en: 'New, lost, risen and fallen keywords between the saved lists of two days, the largest change first. Without a period the last two complete lists.',
  },
  input: ChangesInput,
  output: Changes,
  rest: { method: 'GET', path: '/domains/{domain}/changes' },
  untrusted: ['items.phrase', 'items.url'],
  example: { domain, period: '3m' },
  async run(call, asked) {
    const query = changeQuery(call, asked)
    const found = await domainInsightService(call.db).changes(call.actor, call.site.id, {
      ...query,
      ...paging(call),
    })
    const { period, gap } = comparedLists(found, ['counts.new', 'counts.lost'])
    const stand = (list: typeof found.later) =>
      list && { day: list.day, rows: list.rows, whole: list.whole }
    return {
      data: {
        domain: found.domain,
        ...placeOf(found.market),
        earlier: stand(found.earlier),
        later: stand(found.later),
        proof: found.unknown ?? ('proven' as const),
        counts: found.counts,
        items: found.rows.map((row) => ({ ...row, trafficChange: short(row.trafficChange) })),
      },
      ...(period && { period }),
      total: found.total,
      next: found.nextCursor,
      asOf: newest([found.later?.day]),
      source: read.source,
      missing: [
        ...gap,
        ...(await lacking(
          call,
          words,
          [found.domain],
          { items: !found.later && ['ranked'] },
          !found.later,
        )),
      ],
      link: domainTab('history'),
    }
  },
})
