import { instant, sorted, type Missing } from '@crawlfoundry/contracts/agent/common'
import {
  Cannibals,
  HeatmapInput,
  Movers,
  MoversInput,
  Overlap,
  OverlapInput,
  RankCourse,
  RankCourseInput,
  RankGroups,
  RankGroupsInput,
  RankHeatmap,
  RankHistory,
  RankHistoryInput,
  RankKeyword,
  RankKeywordInput,
  RankPeriod,
  RankRivals,
  RankRows,
  RankSelection,
  RankSummary,
  RankSuggestions,
  RankTableInput,
  ResultPage,
  ResultPageInput,
  ResultTypes,
  RivalCourse,
  RivalCourseInput,
  RivalMatrix,
  RivalMatrixInput,
  sample,
  Scatter,
  SuggestionsInput,
  TypedKeywords,
  TypedKeywordsInput,
  type RankFigures,
  type RankRow,
} from '@crawlfoundry/contracts/agent/rankings'
import {
  googleUpdateCoverage,
  lastOf,
  rankingPageLimit,
  weightedByVolume,
  type RankingRow,
  type RankingSummary,
  type RankState,
} from '@crawlfoundry/contracts/rankings'
import { addresses, agentContext, dataDays } from '../index.ts'
import { rankingService } from '../rankings.ts'
import { fitting, marketOf, omit, place, rankGaps, rankSpan } from './measuring.ts'
import { offset, pages, slice } from './paging.ts'
import { rankingPurchases } from './ranking-purchases.ts'
import {
  against,
  inPages,
  link,
  measuredBy,
  named,
  newest,
  query,
  tableQuery,
  time,
} from './ranking-query.ts'
import { rankingWork } from './ranking-work.ts'
import { area, capability, tool, type Call } from './registry.ts'

const nothing = {
  ...{ visibility: null, visibilityByVolume: null, averagePosition: null, averageOf: null },
  ...{ top3: null, top10: null, top20: null, top100: null, notFound: null, estimatedClicks: null },
}
function figures(state: RankState): RankFigures {
  const { measured, visibility, averagePosition, top3, top10, top20, top100, ranked } = state
  if (!measured) return { measured, ...nothing }
  return {
    ...{ measured, visibility, visibilityByVolume: state.visibilityVolume, averagePosition },
    ...{ averageOf: ranked, top3, top10, top20, top100, notFound: state.notFound + state.beyond },
    estimatedClicks: state.estimatedClicks,
  }
}
// The figures that stay in the app because they count with a volume of the second supplier.
async function heldVolumes({ db, actor, site }: Call, fields: string[]) {
  return (await rankingService(db).volumesHeld(actor, site.id)) ? { volume: fields } : {}
}
// One sentence with the direction and the numbers behind it.
function verdict({ current, previous, comparison, sinceStart, firstRanked, keywords }: RankingSummary) {
  if (!keywords) return 'No keyword is watched for this selection.'
  const gap = keywords - current.measured
  const missing = `${gap} keyword${gap === 1 ? ' was' : 's were'} not measured in this period.`
  if (!current.measured) return missing
  const { measured, ranked, visibility } = current
  const places = `${current.top10} of ${measured} measured keywords are in the top 10.${
    ranked && ranked < measured ? ` The average position is that of the ${ranked} found.` : ''
  }`
  const now = `Visibility is ${visibility} percent. ${places}${gap ? ` ${missing}` : ''}`
  if (!previous.measured || !comparison)
    return `${now} Nothing was measured before this period, timeline shows the course within it.`
  // A keyword measured for the first time neither improved nor moved the visibility.
  const joined = measured - comparison.keywords
  if (firstRanked === undefined) throw new Error('Missing first ranking count')
  const improved = sinceStart.up + sinceStart.new - firstRanked
  const moved = `${improved} keywords improved and ${sinceStart.down + sinceStart.lost} declined.`
  const then = comparison.now.visibility
  const change = Math.round((then - previous.visibility) * 100) / 100
  const same = Math.abs(change) < 0.5
  const course = `${change > 0 ? 'rose' : 'fell'} from ${previous.visibility} to ${then} percent`
  if (!joined)
    return same
      ? `${now} That is about the same as before. ${moved}`
      : `Visibility ${course}. ${places} ${moved}`
  const both = `for the ${comparison.keywords} keywords measured before and now`
  return `Visibility ${same ? 'is about the same as before' : course} ${both}. With ${joined} measured for the first time it is ${visibility} percent. ${places} ${moved}`
}
// A measurement knows the searches per month of its keyword only if they were bought.
function volumeGaps({ measured, volumeKnown }: RankState): Missing[] {
  if (!measured || weightedByVolume(measured, volumeKnown)) return []
  const more = volumeKnown ? [] : ['current.estimatedClicks', 'demand']
  return [
    {
      ...{ fields: ['current.visibilityByVolume', ...more], reason: 'not_measured' },
      next: `The search volume is known for ${volumeKnown} of ${measured} measured keywords, visibilityByVolume needs 80 percent. keyword_data_preview shows what buying it costs.`,
    },
  ]
}
function mover(row: RankingRow) {
  const { id, phrase, device, location, position, depth, baseline, change, url, volume } = row
  return {
    ...{ id, phrase, device, location, position: place(position, depth) },
    previousPosition: place(baseline?.position, baseline?.depth),
    ...{ change, url, volume },
    ...measuredBy('volume', row.volumeSource),
  }
}
const item = (row: RankingRow): RankRow => ({
  ...mover(row),
  ...{ absolute: row.absolute ?? null, above: row.above ?? null },
  ...{ market: row.market, language: row.language },
  ...{ status: row.status, flags: row.flags, state: row.measurement },
  measuredAt: time(row.measuredAt),
})

const summary = capability({
  id: 'rankings.summary',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Stand der Rankings', en: 'State of the rankings' },
  text: {
    de: 'Sichtbarkeit, mittlere Position, Top 3 bis Top 100 und Bewegungen am Ende des Zeitraums, verglichen mit dem Tag davor.',
    en: 'Visibility, average position, top 3 to top 100 and movements at the end of the period, compared with the day before it.',
  },
  input: RankPeriod,
  output: RankSummary,
  rest: { method: 'GET', path: '/rankings/summary' },
  example: { period: '3m' },
  async run(call, { filter, ...period }) {
    const span = rankSpan(call, period, '1m')
    const found = await rankingService(call.db).summary(
      call.actor,
      call.site.id,
      query(span.period, filter),
      true,
    )
    const { current, previous, previousPeriod, keywords, comparable } = found
    const demand = current.demand
    const missing = await rankGaps(call, {
      any: current.measured > 0 || !keywords,
      fields: ['current', 'nearTop10', 'demand'],
      volume: ['current.estimatedClicks', 'demand'],
      ...(await heldVolumes(call, ['current.estimatedClicks', 'current.visibilityByVolume', 'demand'])),
    })
    return {
      data: {
        verdict: verdict(found),
        ...{ keywords, comparable, sinceStart: omit(found.sinceStart, 'unknown') },
        sinceLast: { ...omit(found.sinceLast, 'unknown'), comparedWith: time(found.comparedAt) },
        ...{ current: figures(current), previous: figures(previous) },
        compared: found.comparison && previous.measured ? figures(found.comparison.now) : null,
        nearTop10: current.measured ? current.nearTop10 : null,
        demand: demand && {
          ...{ top3: demand.pos1_3, top10: demand.pos4_10, top20: demand.pos11_20 },
          ...{ below: demand.pos21_100, notFound: demand.notFound },
          unknownKeywords: demand.unknownVolume,
        },
      },
      period: { period: span.period, compare: previousPeriod },
      asOf: found.lastMeasuredAt,
      source: 'calculated',
      coverage: { known: current.measured, total: keywords, unmeasured: keywords - current.measured },
      missing: missing.length ? missing : volumeGaps(current),
      link,
    }
  },
})
const timeline = capability({
  id: 'rankings.timeline',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Verlauf der Rankings', en: 'Course of the rankings' },
  text: {
    de: 'Sichtbarkeit, mittlere Position und Verteilung je Tag, Woche oder Monat. Tage ohne Messung fehlen.',
    en: 'Visibility, average position and distribution per day, week or month. Days without a measurement are left out.',
  },
  input: RankCourseInput,
  output: RankCourse,
  rest: { method: 'GET', path: '/rankings/timeline' },
  example: { period: '3m', interval: 'week' },
  async run(call, { filter, ...period }) {
    const { interval, ...span } = rankSpan(call, period, '1m')
    const { points, googleUpdates } = await rankingService(call.db).timeline(call.actor, call.site.id, {
      ...query(span.period, filter),
      ...{ interval, measured: true },
    })
    const missing = await rankGaps(call, {
      ...{ any: points.length > 0, fields: ['points'] },
      ...(await heldVolumes(call, ['points.estimatedClicks'])),
    })
    return {
      data: {
        ...{ interval, googleUpdates: googleUpdates ?? [], googleUpdateCoverage },
        points: points.map(({ day, groups, ...point }) => {
          const top3 = groups.pos1 + groups.pos2_3
          const top10 = top3 + groups.pos4_10
          const top20 = top10 + groups.pos11_20
          const { measured, visibility, averagePosition, ranked, estimatedClicks } = point
          return {
            ...{ day, measured, visibility, averagePosition, averageOf: ranked },
            ...{ top3, top10, top20, top100: ranked, estimatedClicks },
            notFound: point.notFound + point.beyond,
          }
        }),
      },
      period: { ...span, interval },
      source: 'calculated',
      missing,
      link,
    }
  },
})
const movers = capability({
  id: 'rankings.movers',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Gewinner und Verlierer', en: 'Winners and losers' },
  text: {
    de: 'Die größten Verbesserungen und Verluste sowie neu gefundene und verlorene Keywords.',
    en: 'The largest gains and losses with newly found and lost keywords.',
  },
  input: MoversInput,
  output: Movers,
  rest: { method: 'GET', path: '/rankings/movers' },
  untrusted: ['up', 'down', 'new', 'lost'],
  example: { period: '3m', baseline: 'start', top: 5 },
  async run(call, { filter, baseline: asked, top = 5, ...period }) {
    const span = rankSpan(call, period, '1m')
    const found = await rankingService(call.db).movers(
      call.actor,
      call.site.id,
      query(span.period, filter),
      true,
    )
    // Measured for the first time within the period: everything would only be new.
    const { up: rose, down: fell, unchanged, lost: gone } = found.sinceStart
    const begun = rose + fell + unchanged + gone > 0
    const baseline = asked ?? (begun ? against(span.period, asked) : 'previous')
    const { unknown, ...counts } = baseline === 'start' ? found.sinceStart : found.sinceLast
    const rows = found.lists[baseline]
    const kinds = ['up', 'down', 'new', 'lost'] as const
    const [up = [], down = [], fresh = [], lost = []] = kinds.map((kind) =>
      (rows[kind] ?? []).slice(0, top).map(mover),
    )
    const any = unknown + Object.values(counts).reduce((sum, n) => sum + n, 0) > 0
    return {
      data: { baseline, counts, up, down, new: fresh, lost },
      period: { period: span.period },
      asOf: newest(kinds.flatMap((kind) => (rows[kind] ?? []).map((row) => row.measuredAt))),
      source: 'calculated',
      missing: await rankGaps(call, {
        ...{ any, fields: kinds.slice() },
        ...(await heldVolumes(
          call,
          kinds.map((kind) => kind + '.volume'),
        )),
      }),
      link,
    }
  },
})

const table = capability({
  id: 'rankings.table',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  brief: ['phrase', 'device', 'position', 'change', 'url', 'volume', 'state'],
  title: { de: 'Beobachtete Keywords', en: 'Watched keywords' },
  text: {
    de: 'Keywords mit Position, Veränderung, gefundener Seite und Auffälligkeiten, nach jedem Merkmal gefiltert.',
    en: 'Keywords with position, change, ranking page and what stands out, filtered by any of it.',
  },
  input: RankTableInput,
  output: RankRows,
  rest: { method: 'GET', path: '/rankings/keywords' },
  untrusted: ['items.phrase', 'items.url', 'items.location'],
  example: { measured: { positionMax: 100 }, sort: '-volume' },
  async run(call, { sort = 'position', filter, measured, baseline, ...period }) {
    const span = rankSpan(call, period, '1m')
    const { by, desc } = sorted(sort)
    const asked = {
      ...tableQuery(span.period, { filter, measured, baseline }),
      ...{ sort: by, desc },
    }
    let flagged = 0
    const found = await pages(call.page, rankingPageLimit, async (page, pageSize) => {
      const rows = await rankingService(call.db).table(call.actor, call.site.id, {
        ...asked,
        ...{ page, pageSize },
      })
      flagged = rows.flaggedCount
      return rows
    })
    const { items, total, next } = fitting(call, found, () => 6)
    const start = Date.parse(span.period.from)
    const stale = (row: RankingRow) => row.measuredAt !== null && row.measuredAt < start
    const known = items.filter((row) => row.measuredAt !== null && !stale(row)).length
    const missing = await tableGaps(call, items)
    if (items.some(stale))
      missing.push({ fields: ['items.status', 'items.change'], reason: 'not_measured' })
    return {
      data: {
        baseline: asked.baseline,
        flagged,
        items: items.map((row) => item(stale(row) ? { ...row, status: null, change: null } : row)),
      },
      ...{ total, next },
      period: { period: span.period },
      asOf: newest(items.map((row) => row.measuredAt)),
      source: 'mixed',
      coverage: { known, total: items.length },
      missing,
      link,
    }
  },
})
// A row stays even when its figures have to stay in the app.
async function tableGaps({ db, actor, site }: Call, rows: RankingRow[], prefix = 'items.') {
  const withheld = await agentContext.withheldKeywordData(db, actor, site.id)
  const fields = ['position', 'absolute', 'above', 'previousPosition', 'change', 'url', 'measuredAt']
  const ranks = fields.map((name) => prefix + name)
  const reason = (kind: 'serp' | 'metrics') =>
    withheld.includes(kind) ? ('not_shared' as const) : ('not_measured' as const)
  return [
    ...(rows.some((row) => row.measuredAt === null) ? [{ fields: ranks, reason: reason('serp') }] : []),
    ...(rows.some((row) => row.volume === null)
      ? [{ fields: [prefix + 'volume'], reason: reason('metrics') }]
      : []),
  ]
}
const keyword = capability({
  id: 'rankings.keyword',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Ein beobachtetes Keyword', en: 'One watched keyword' },
  text: {
    de: 'Aktueller Stand eines Keywords mit Zielseite, Elementen der Ergebnisseite und Werten der Search Console.',
    en: 'The current state of one keyword with target page, elements of the result page and Search Console figures.',
  },
  input: RankKeywordInput,
  output: RankKeyword,
  rest: { method: 'GET', path: '/rankings/keywords/{keywordId}' },
  untrusted: ['phrase', 'url', 'lists', 'location', 'targetPage', 'topic'],
  example: { keywordId: sample.keyword },
  async run(call, { keywordId, baseline, ...period }) {
    const span = rankSpan(call, period, '1m')
    const id = await named(call, keywordId)
    const row = await rankingService(call.db).keyword(call.actor, call.site.id, id, {
      period: span.period,
      baseline: against(span.period, baseline),
    })
    const { tracked, topic, lists, targetPage, traffic, cpc, features, serp, searchConsole } = row
    const cpcMeasured = measuredBy('cpc', row.cpcSource)
    const closed = !searchConsole && !call.as('search_console', 'read')
    return {
      data: {
        ...item(row),
        ...{ tracked, topic, lists, targetPage, traffic, cpc, features, searchConsole, ...cpcMeasured },
        previousAt: time(row.baseline?.measuredAt),
        resultTypes: serp,
        version: row.version,
      },
      period: { period: span.period },
      asOf: row.measuredAt,
      source: 'mixed',
      missing: [
        ...(await tableGaps(call, [row], '')),
        ...(closed ? [{ fields: ['searchConsole'], reason: 'no_right' as const }] : []),
      ],
      link: addresses.sitePaths.keyword(row.phrase),
    }
  },
})
const history = capability({
  id: 'rankings.history',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Verlauf eines Keywords', en: 'Course of one keyword' },
  text: {
    de: 'Positionen eines Keywords im Zeitraum mit Wettbewerbern und jedem Wechsel der gefundenen Seite.',
    en: 'Positions of one keyword in the period with competitors and every change of the ranking page.',
  },
  input: RankHistoryInput,
  output: RankHistory,
  rest: { method: 'GET', path: '/rankings/keywords/{keywordId}/history' },
  untrusted: ['points.url', 'competitors.host', 'urls.url', 'keyword', 'urlChanges'],
  example: { keywordId: sample.keyword, period: '3m' },
  async run(call, { keywordId, ...period }) {
    const { interval, ...span } = rankSpan(call, period, '3m')
    const id = await named(call, keywordId)
    const found = await rankingService(call.db).history(call.actor, call.site.id, id, {
      period: span.period,
    })
    const points = lastOf(found.points, interval)
    return {
      data: {
        ...{ interval, googleUpdates: found.googleUpdates ?? [], googleUpdateCoverage },
        keyword: omit(found.keyword, 'topic'),
        ...{ urlChanges: found.urlChanges, urls: found.urls },
        points: points.map(({ day, position, depth, url, readingId }) => ({
          ...{ day, position: place(position, depth), url },
          ...(readingId && { readingId }),
        })),
        competitors: found.competitors.map(({ host, fixed, points: course }) => {
          const known = new Map(course.map(({ day, position }) => [day, position]))
          return { host, chosen: fixed, positions: points.map(({ day }) => known.get(day) ?? null) }
        }),
      },
      period: { ...span, interval },
      asOf: points.at(-1)?.measuredAt,
      source: 'mixed',
      missing: await rankGaps(call, { any: found.points.length > 0, fields: ['points'] }),
      link: addresses.sitePaths.keyword(found.keyword.phrase),
    }
  },
})
// The tool serp_get of the research area reads the same stored pages.
const results = capability({
  id: 'rankings.results',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Ergebnisseite eines Tages', en: 'Result page of a day' },
  text: {
    de: 'Die gespeicherte Ergebnisseite eines Keywords, die neueste oder die eines früheren Tages.',
    en: 'The stored result page of a keyword, the newest or that of an earlier day.',
  },
  input: ResultPageInput,
  output: ResultPage,
  rest: { method: 'GET', path: '/rankings/keywords/{keywordId}/serp' },
  untrusted: ['items.title', 'items.url', 'items.text'],
  example: { keywordId: sample.keyword },
  async run(call, { keywordId, day }) {
    const id = await named(call, keywordId)
    const page = await rankingService(call.db).serpPage(call.actor, call.site.id, id, {
      ...(day && { day }),
    })
    const { measuredAt, position, depth, types, detail, items } = page
    const missing = await rankGaps(call, { any: measuredAt !== null, fields: ['items'] })
    return {
      data: {
        ...{ measuredAt: time(measuredAt), position: place(position, depth), detail },
        resultTypes: types,
        items: items.map(({ organic, ...entry }) => ({ ...entry, position: organic })),
      },
      asOf: measuredAt,
      source: page.source === 'provider' ? 'purchased' : 'entered',
      missing:
        measuredAt !== null && detail === 'none'
          ? [...missing, { fields: ['items'], reason: 'expired' }]
          : missing,
      link,
    }
  },
})
const suggestions = capability({
  id: 'rankings.suggestions',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  title: { de: 'Keywords, die sich zu beobachten lohnen', en: 'Keywords worth watching' },
  text: {
    de: 'Keywords, für die die Website laut ihrem gespeicherten Domainprofil schon rankt, noch nicht beobachtete zuerst. Fragt nichts ab.',
    en: 'Keywords the website already ranks for according to its saved domain profile, those not watched yet first. It fetches nothing.',
  },
  input: SuggestionsInput,
  output: RankSuggestions,
  rest: { method: 'GET', path: '/rankings/suggestions' },
  untrusted: ['items.phrase'],
  example: {},
  async run(call, { device = 'desktop', ...asked }) {
    const market = await marketOf(call, { ...asked, device })
    const { asOf, items: rows } = await rankingService(call.db).suggestions(call.actor, call.site.id, {
      markets: [market],
    })
    const { items, ...rest } = slice(call.page, rows)
    return {
      ...rest,
      data: { items: items.map((row) => omit(row, 'key')) },
      asOf: asOf ? Date.parse(asOf) : null,
      source: 'purchased',
      missing: rows.length ? [] : [{ fields: ['items'], reason: 'not_measured' }],
      link,
    }
  },
})

const heatmap = capability({
  id: 'rankings.heatmap',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  title: { de: 'Positionen nebeneinander', en: 'Positions side by side' },
  text: {
    de: 'Je Keyword die Positionen an mehreren Messtagen nebeneinander, dazu jeder Wechsel der Seite.',
    en: 'The positions of each keyword on several days side by side, with every change of the page.',
  },
  input: HeatmapInput,
  output: RankHeatmap,
  rest: { method: 'GET', path: '/rankings/heatmap' },
  untrusted: ['items.phrase', 'items.urlChanges.url', 'items.location'],
  example: { period: '3m', columns: 12 },
  async run(call, { columns = 12, filter, measured, baseline, ...period }) {
    const span = rankSpan(call, period, '3m')
    const asked = {
      ...tableQuery(span.period, { filter, measured, baseline }),
      columns,
    }
    let days: string[] = []
    const { items, ...rest } = await inPages(call.page, async (page, pageSize) => {
      const query = { ...asked, page, pageSize }
      const found = await rankingService(call.db).heatmap(call.actor, call.site.id, query)
      days = found.columns.map(({ to }) => to)
      return { items: found.rows, total: found.total }
    })
    return {
      ...rest,
      data: {
        days,
        items: items.map(({ id, phrase, device, location, cells, urls }) => ({
          ...{ id, phrase, device, location },
          positions: cells.map((cell) => place(cell?.position, cell?.depth)),
          urlChanges: urls.flatMap((entry, i) =>
            entry?.changed && days[i] ? [{ day: days[i], url: entry.url }] : [],
          ),
        })),
      },
      period: { period: span.period },
      source: 'mixed',
      missing: await rankGaps(call, { any: days.length > 0, fields: ['items.positions'] }),
      link,
    }
  },
})
const scatter = capability({
  id: 'rankings.scatter',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  title: { de: 'Position gegen Suchvolumen', en: 'Position against search volume' },
  text: {
    de: 'Stellt Position und Suchvolumen gegenüber. Viel Volumen auf Platz 11 bis 20 lohnt sich zuerst.',
    en: 'Puts position and search volume side by side. Much volume at 11 to 20 is worth working on first.',
  },
  input: RankSelection,
  output: Scatter,
  rest: { method: 'GET', path: '/rankings/scatter' },
  untrusted: ['items.phrases'],
  example: { period: '3m' },
  async run(call, { filter, measured, baseline, ...period }) {
    const span = rankSpan(call, period, '1m')
    const { plotted, withoutVolume, aggregated, points } = await rankingService(call.db).scatter(
      call.actor,
      call.site.id,
      tableQuery(span.period, { filter, measured, baseline }),
    )
    const { items, ...rest } = slice(call.page, points)
    return {
      ...rest,
      data: {
        ...{ plotted, withoutVolume, aggregated },
        items: items.map(({ position, volume, keywords, keyword, top }) => ({
          ...{ position, volume, keywords },
          phrases: keyword ? [keyword.phrase] : top.map(({ phrase }) => phrase),
        })),
      },
      period: { period: span.period },
      source: 'mixed',
      coverage: { known: plotted, total: plotted + withoutVolume },
      missing: await rankGaps(call, {
        any: plotted + withoutVolume > 0,
        ...{ fields: ['items'], volume: ['items.volume'] },
      }),
      link,
    }
  },
})
const groups = capability({
  id: 'rankings.groups',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  brief: ['name', 'keywords', 'averagePosition', 'change', 'traffic', 'top10', 'notFound', 'conflicts'],
  title: {
    de: 'Rankings nach Seite, Verzeichnis oder Thema',
    en: 'Rankings by page, directory or topic',
  },
  text: {
    de: 'Fasst Keywords je Seite, Verzeichnis, Thema, Liste oder Schlagwort zusammen: mittlere Position, Volumen, geschätzte Klicks, Konflikte.',
    en: 'Sums keywords up per page, directory, topic, list or tag: average position, volume, estimated clicks, conflicts.',
  },
  input: RankGroupsInput,
  output: RankGroups,
  rest: { method: 'GET', path: '/rankings/groups' },
  untrusted: ['items.name', 'items.otherPages.url', 'items.best.phrase'],
  example: { by: 'directory', sort: '-keywords' },
  async run(call, request) {
    const { by = 'page', level = 1, conflicted, sort = '-traffic', ...rest } = request
    const { filter, measured, baseline, ...period } = rest
    const span = rankSpan(call, period, '1m')
    const { by: order, desc } = sorted(sort)
    const asked = {
      ...tableQuery(span.period, { filter, measured, baseline }),
      ...{ by, level, sort: order, desc, ...(conflicted && { conflicted }) },
    }
    let withConflict = 0
    const { items, ...paged } = await inPages(call.page, async (page, pageSize) => {
      const query = { ...asked, page, pageSize }
      const found = await rankingService(call.db).groups(call.actor, call.site.id, query)
      withConflict = found.withConflict
      return found
    })
    return {
      ...paged,
      data: {
        ...{ by, withConflict },
        items: items.map(({ distribution, rivals, ...row }) => {
          // As in the summary, every count includes the better places.
          const { top3 } = distribution
          const top10 = top3 + distribution.top10
          const top20 = top10 + distribution.top20
          const top100 = top20 + distribution.top100
          const notFound = distribution.notFound + distribution.beyond
          const otherPages = (rivals?.items ?? []).map(({ url, keywords }) => ({ url, keywords }))
          return { ...row, top3, top10, top20, top100, notFound, otherPages }
        }),
      },
      period: { period: span.period },
      source: 'mixed',
      missing: await rankGaps(call, { any: items.length > 0, fields: ['items'] }),
      link,
    }
  },
})
const cannibalization = capability({
  id: 'rankings.cannibalization',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  title: { de: 'Eigene Seiten, die sich Konkurrenz machen', en: 'Own pages competing with each other' },
  text: {
    de: 'Keywords mit mehreren eigenen Seiten in einer Ergebnisliste oder wechselnder Seite im Zeitraum.',
    en: 'Keywords with several own pages in one result list or a changing page in the period.',
  },
  input: RankSelection,
  output: Cannibals,
  rest: { method: 'GET', path: '/rankings/cannibalization' },
  untrusted: ['items.phrase', 'items.urls.url', 'items.switches'],
  example: { period: '3m' },
  async run(call, { filter, measured, baseline, ...period }) {
    const span = rankSpan(call, period, '3m')
    const asked = tableQuery(span.period, { filter, measured, baseline })
    let sums = { measured: 0, keywords: 0, pages: 0, switches: 0 }
    const { items, ...rest } = await inPages(call.page, async (page, pageSize) => {
      const query = { ...asked, page, pageSize }
      const found = await rankingService(call.db).cannibalization(call.actor, call.site.id, query)
      const { measured, keywords, pages, switches } = found
      sums = { measured, keywords, pages, switches }
      return found
    })
    return {
      ...rest,
      data: {
        ...sums,
        items: items.map(({ id, phrase, position, depth, urls, switches }) => ({
          ...{ id, phrase, position: place(position, depth), urls, switches: switches.slice(0, 5) },
        })),
      },
      period: { period: span.period },
      source: 'mixed',
      missing: await rankGaps(call, { any: sums.measured > 0, fields: ['items'] }),
      link,
    }
  },
})

const competitors = capability({
  id: 'rankings.competitors',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  title: { de: 'Wettbewerber in den Rankings', en: 'Competitors in the rankings' },
  text: {
    de: 'Sichtbarkeit der eigenen Website neben festen Wettbewerbern und den stärksten anderen Websites, aus gespeicherten Ergebnislisten.',
    en: 'Visibility of the website next to chosen competitors and the strongest other websites, from stored result lists.',
  },
  input: RankPeriod,
  output: RankRivals,
  rest: { method: 'GET', path: '/rankings/competitors' },
  untrusted: ['items.host', 'items.label'],
  example: { period: '3m' },
  async run(call, { filter, ...period }) {
    const span = rankSpan(call, period, '1m')
    const most = Math.min(100, Math.max(25, offset(call.page) + call.page.limit))
    const found = await rankingService(call.db).competitors(call.actor, call.site.id, {
      ...query(span.period, filter),
      limit: most,
    })
    const { sample, weighted, own } = found
    // Without a stored result list a chosen competitor would show 0.
    const { items, ...rest } = slice(call.page, sample ? found.items : [])
    return {
      ...rest,
      // The service answers the strongest ones and does not count the others.
      total: found.items.length < most ? found.items.length : null,
      data: {
        ...{ sample, weightedByVolume: weighted, own: sample ? own : null },
        items: items.map(({ fixed, ...row }) => ({ ...row, chosen: fixed })),
      },
      period: { period: span.period },
      source: 'calculated',
      missing: await rankGaps(call, { any: sample > 0, fields: ['own', 'items'] }),
      link,
    }
  },
})
const rivalCourse = capability({
  id: 'rankings.competitor_timeline',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Wettbewerber im Zeitverlauf', en: 'Competitors over time' },
  text: {
    de: 'Sichtbarkeit, Top 10 und mittlere Position der eigenen und der anderen Websites je Tag, Woche oder Monat.',
    en: 'Visibility, top 10 and average position of the own and the other websites per day, week or month.',
  },
  input: RivalCourseInput,
  output: RivalCourse,
  rest: { method: 'GET', path: '/rankings/competitors/timeline' },
  untrusted: ['websites.host'],
  example: { period: '3m', others: 3 },
  async run(call, { filter, others = 3, ...period }) {
    const { interval, ...span } = rankSpan(call, period, '1m')
    const found = await rankingService(call.db).competitorTimeline(call.actor, call.site.id, {
      ...query(span.period, filter),
      ...{ interval, limit: others },
    })
    const rows = [
      { ...found.own, fixed: false, own: true },
      ...found.items.map((row) => ({ ...row, own: false })),
    ]
    const days = [...new Set(rows.flatMap(({ points }) => points.map(({ day }) => day)))].sort()
    return {
      data: {
        ...{ interval, days, googleUpdates: found.googleUpdates ?? [], googleUpdateCoverage },
        websites: rows.map(({ host, fixed, own, points }) => {
          const known = new Map(points.map((point) => [point.day, point]))
          const values = (name: 'visibility' | 'top10' | 'averagePosition') =>
            days.map((day) => known.get(day)?.[name] ?? null)
          return {
            ...{ host, chosen: fixed, own, visibility: values('visibility') },
            ...{ top10: values('top10'), averagePosition: values('averagePosition') },
          }
        }),
      },
      period: { ...span, interval },
      source: 'calculated',
      missing: await rankGaps(call, { any: days.length > 0, fields: ['websites'] }),
      link,
    }
  },
})
const overlap = capability({
  id: 'rankings.overlap',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  title: { de: 'Gemeinsame Keywords mit jeder Website', en: 'Shared keywords with every website' },
  text: {
    de: 'Wie oft andere Websites bei denselben Keywords stehen und wer davon vorn liegt.',
    en: 'How often other websites rank for the same keywords and which of the two is ahead.',
  },
  input: OverlapInput,
  output: Overlap,
  rest: { method: 'GET', path: '/rankings/competitors/overlap' },
  untrusted: ['items.host'],
  example: { period: '3m', orderBy: 'ahead' },
  async run(call, { filter, measured, baseline, orderBy: sort = 'shared', ...period }) {
    const span = rankSpan(call, period, '1m')
    const asked = {
      ...tableQuery(span.period, { filter, measured, baseline }),
      ...{ sort, desc: sort !== 'host' },
    }
    let sample = 0
    const { items, ...rest } = await inPages(call.page, async (page, pageSize) => {
      const query = { ...asked, page, pageSize }
      const found = await rankingService(call.db).overlap(call.actor, call.site.id, query)
      sample = found.sample
      return found
    })
    return {
      ...rest,
      data: { sample, items: items.map(({ fixed, ...row }) => ({ ...row, chosen: fixed })) },
      period: { period: span.period },
      source: 'calculated',
      missing: await rankGaps(call, { any: sample > 0, fields: ['items'] }),
      link,
    }
  },
})
const matrix = capability({
  id: 'rankings.matrix',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  title: { de: 'Keywords gegen feste Wettbewerber', en: 'Keywords against chosen competitors' },
  text: {
    de: 'Je Keyword die eigene Position neben den festen Wettbewerbern, mit Abstand zum besten. relation onlyThem zeigt Lücken.',
    en: 'The own position of each keyword next to the chosen competitors with the gap to the best one. relation onlyThem shows gaps.',
  },
  input: RivalMatrixInput,
  output: RivalMatrix,
  rest: { method: 'GET', path: '/rankings/competitors/matrix' },
  untrusted: ['items.phrase', 'hosts'],
  example: { period: '3m', gap: 'behind' },
  async run(call, { filter, measured, baseline, relation, gap, ...period }) {
    const span = rankSpan(call, period, '1m')
    const asked = {
      ...tableQuery(span.period, { filter, measured, baseline }),
      ...(relation && { relation }),
      ...(gap && { gap }),
    }
    let hosts: string[] = []
    let relations = { ahead: 0, behind: 0, onlyThem: 0, onlyUs: 0 }
    const { items, ...rest } = await inPages(call.page, async (page, pageSize) => {
      const query = { ...asked, page, pageSize }
      const found = await rankingService(call.db).competitorHeatmap(call.actor, call.site.id, query)
      ;({ hosts, relations } = found)
      return { items: found.rows, total: found.total }
    })
    const any = items.some(({ own, cells }) => own !== null || cells.some((cell) => cell !== null))
    return {
      ...rest,
      data: {
        ...{ hosts, relations },
        items: items.map(({ own, cells, volumeSource, ...row }) => ({
          ...row,
          ...measuredBy('volume', volumeSource),
          own: place(own?.position, own?.depth),
          positions: cells.map((cell) => place(cell?.position, cell?.depth)),
        })),
      },
      period: { period: span.period },
      source: 'mixed',
      missing: await rankGaps(call, {
        any: any || !items.length,
        fields: ['items.own', 'items.positions'],
      }),
      link,
    }
  },
})

const resultTypes = capability({
  id: 'rankings.serp_features',
  own: ['strategist', 'watcher'],
  right: 'read',
  title: { de: 'Elemente der Ergebnisseiten', en: 'Elements of the result pages' },
  text: {
    de: 'Welche Elemente wie KI-Übersicht oder lokale Ergebnisse erscheinen und wem sie gehören.',
    en: 'Which elements such as AI overviews or local results appear and who is named in them.',
  },
  input: RankSelection,
  output: ResultTypes,
  rest: { method: 'GET', path: '/rankings/serp-features' },
  untrusted: ['types.hosts.host'],
  example: { period: '3m' },
  async run(call, { filter, measured, baseline, ...period }) {
    const span = rankSpan(call, period, '1m')
    const found = await rankingService(call.db).serp(
      call.actor,
      call.site.id,
      tableQuery(span.period, { filter, measured, baseline }),
    )
    const { analyzed, unknown, ownAiCitations, ownSnippets, changes, features } = found
    return {
      data: {
        ...{ analyzed, unknown, ownAiCitations, ownSnippets, changes },
        types: features.map(({ hosts, ...row }) => ({
          ...row,
          hosts: (hosts ?? []).slice(0, 5).map(({ host, keywords }) => ({ host, keywords })),
        })),
      },
      period: { period: span.period },
      source: 'mixed',
      coverage: { known: analyzed, total: analyzed + unknown },
      missing: await rankGaps(call, { any: analyzed + unknown > 0, fields: ['types'] }),
      link,
    }
  },
})
const typedKeywords = capability({
  id: 'rankings.serp_keywords',
  own: ['strategist', 'watcher'],
  right: 'read',
  paged: true,
  title: { de: 'Keywords je Element der Ergebnisseite', en: 'Keywords per element of the result page' },
  text: {
    de: 'Keywords mit einem bestimmten Element, auf Wunsch nur solche, bei denen sich im Zeitraum etwas geändert hat.',
    en: 'Keywords with a certain element, if wanted only those where something changed in the period.',
  },
  input: TypedKeywordsInput,
  output: TypedKeywords,
  rest: { method: 'GET', path: '/rankings/serp-features/keywords' },
  untrusted: ['items.phrase', 'items.owners.hosts'],
  example: { period: '3m', type: 'featured_snippet' },
  async run(call, { filter, measured, baseline, type, changed, ...period }) {
    const span = rankSpan(call, period, '1m')
    const asked = {
      ...tableQuery(span.period, { filter, measured, baseline }),
      ...(type && { type }),
      ...(changed && { changed }),
    }
    const { items, ...rest } = await inPages(call.page, (page, pageSize) =>
      rankingService(call.db).serpKeywords(call.actor, call.site.id, { ...asked, page, pageSize }),
    )
    return {
      ...rest,
      data: {
        items: items.map(({ position, depth, measuredAt, owners, volumeSource, ...row }) => ({
          ...omit(row, 'changes'),
          ...measuredBy('volume', volumeSource),
          ...{ position: place(position, depth), measuredAt: instant(measuredAt) },
          owners: owners.map(({ hosts, ...entry }) => ({ ...entry, hosts: hosts.slice(0, 5) })),
        })),
      },
      period: { period: span.period },
      asOf: newest(items.map((row) => row.measuredAt)),
      source: 'mixed',
      // Nothing found is an answer here as long as something was measured.
      missing: await rankGaps(call, { any: true, fields: ['items'] }),
      link,
    }
  },
})

const { views, diagnosis, tools, rest } = rankingWork
export const rankings = area(
  'rankings',
  { de: 'Rankings', en: 'Rankings' },
  {
    tools: [
      tool(
        {
          name: 'rankings_get',
          title: {
            de: 'Stand und Entwicklung der Rankings',
            en: 'State and development of the rankings',
          },
          text: {
            de: 'Liest gespeicherte Google-Rankings der Website, kostet nichts. summary Stand mit Vergleich, timeline Verlauf, movers Gewinner und Verlierer, groups je Seite, Verzeichnis oder Thema, cannibalization konkurrierende eigene Seiten, competitors, competitor_timeline, overlap und matrix andere Websites, heatmap Keyword gegen Tag, scatter Position gegen Volumen, serp_features und serp_keywords Elemente der Ergebnisseite. Einzelne Keywords liefert rankings_keywords, die Ursache eines Verlusts rankings_keywords mit view diagnosis, eine neue Messung rankings_preview.',
            en: 'Reads the stored Google rankings of the website, free of charge. Start with summary. timeline: the course. movers: winners and losers. groups: per page, directory, topic, list or tag. cannibalization: own pages competing. competitors, competitor_timeline, overlap, matrix: other websites. heatmap: keyword by day. scatter: position by volume. serp_features, serp_keywords: elements of the result pages. Use rankings_keywords for single keywords and its view diagnosis for the reason of a loss, rankings_preview to measure now.',
          },
        },
        {
          view: {
            ...{ summary, timeline, movers, groups, cannibalization, competitors },
            ...{ competitor_timeline: rivalCourse, overlap, matrix, heatmap, scatter },
            ...{ serp_features: resultTypes, serp_keywords: typedKeywords },
          },
        },
      ),
      tool(
        {
          name: 'rankings_keywords',
          title: table.title,
          text: {
            de: 'Findet beobachtete Keywords mit Position, Veränderung und Seite oder öffnet eines davon. table filtert und sortiert, keyword zeigt eines ganz, history seinen Verlauf mit Wettbewerbern, diagnosis sucht die Ursache, wenn Keyword oder Seite verloren hat, suggestions schlägt weitere vor, saved_views nennt gespeicherte Ansichten. Kostet nichts. In fields gilt tracked nur für suggestions.',
            en: 'Finds watched keywords with position, change and page, or opens one of them. table filters and sorts, keyword shows one in full, history its course with competitors, diagnosis the reason when a keyword or a page lost, suggestions names more worth watching, saved_views lists saved filters. Free of charge. In fields, tracked is only available for suggestions.',
          },
        },
        { view: { table, keyword, history, diagnosis, suggestions, saved_views: views } },
      ),
      ...rankingPurchases,
      ...tools,
    ],
    rest: [results, ...rest],
    through: ({ db, actor, site }) => dataDays.lastMeasured(db, actor, site.id, 'positions'),
  },
)
