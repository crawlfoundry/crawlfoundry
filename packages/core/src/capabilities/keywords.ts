import { sample as ai } from '@crawlfoundry/contracts/agent/ai-visibility'
import { instant, sorted, type DataSource, type Missing } from '@crawlfoundry/contracts/agent/common'
import {
  AddKeywords,
  AddMeasurement,
  ChangeKeyword,
  ChangeKeywords,
  Compared,
  CompareInput,
  FilterOnly,
  KeywordDetails,
  KeywordDetailsInput,
  KeywordItems,
  KeywordListInput,
  KeywordNamed,
  KeywordResultsInput,
  KeywordSummary,
  Lookup,
  LookupInput,
  Matrix,
  MatrixInput,
  Opportunities,
  ResultMoves,
  sample,
  SavedKeywords,
  SearchResults,
  Spread,
  SpreadInput,
  type KeywordItem,
  ownFigures,
  type OwnMetrics,
} from '@crawlfoundry/contracts/agent/keywords'
import type { DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import {
  KeywordScatter,
  ScatterColor,
  FromQuestions,
  QuestionsSaved,
  comparisonLimit,
  importLimit,
  largestPage,
  normalize,
  rangeSteps,
  type Detail,
  type KeywordChange,
  type KeywordId,
  type KeywordRow,
  metricDetails,
  type Reading,
} from '@crawlfoundry/contracts/keywords'
import {
  addReading,
  addresses,
  agentContext,
  comparison,
  dataDays,
  Fault,
  findKeyword,
  addKeywords,
  keyword,
  keywordOverview,
  keywordResults,
  keywordScatter,
  keywordSerpMoves,
  keywordSpread,
  library,
  lookupKeywords,
  modifyKeywords,
  saveQuestions,
} from '../index.ts'
import { wrong } from './execute.ts'
import { asked, askedBy, chosen } from './keyword-filter.ts'
import { secondHeld } from './second-source.ts'
import { groupTools } from './keyword-groups.ts'
import { chances, groups, history, overlaps, targetPages } from './keyword-insights.ts'
import { purchaseTools } from './keyword-purchases.ts'
import { trashAndFiles } from './keyword-trash.ts'
import { slice, pages, periodOf, reach } from './paging.ts'
import { area, capability, connecting, tool, type Call } from './registry.ts'

export { chosen } from './keyword-filter.ts'

const link = addresses.sitePaths.keywords
const metricFields = ['volume', 'difficulty', 'competition', 'cpc', 'intent']
const rankFields = ['position', 'previousPosition', 'url']
const fieldsOf = { metrics: metricFields, serp: rankFields, local: ['localVolume'] }

const time = (at: number | null | undefined) => (at ? instant(at) : null)
const newest = (values: (string | null)[]) =>
  Math.max(0, ...values.map((value) => (value ? Date.parse(value) : 0))) || null
// Who measured the figures of one reading, as far as the frame does not say it. leading: undefined
// while only one supplier is connected.
function measuredBy(
  reading: Reading | null | undefined,
  leading: DataSupplier | undefined,
): Pick<KeywordItem, 'metricsOrigin' | 'scale'> {
  if (!leading || reading?.kind !== 'metrics') return {}
  const by = reading.source === 'provider' ? (reading.supplier ?? 'dataforseo') : ('entered' as const)
  return {
    ...(by !== leading && { metricsOrigin: by }),
    ...(by !== 'entered' && reading.value.difficulty !== null && { scale: by }),
  }
}
function item(
  { metrics, position, previous, local, ...row }: KeywordRow,
  leading: DataSupplier | undefined,
): KeywordItem {
  const value = metrics?.value
  return {
    id: row.id,
    phrase: row.phrase,
    market: row.market,
    language: row.language,
    device: row.device,
    location: row.location,
    topic: row.topic,
    targetPage: row.targetPage ?? null,
    priority: row.priority ?? null,
    status: row.status ?? 'backlog',
    tags: row.tags ?? [],
    lists: row.lists,
    tracked: row.tracked,
    origin: row.source,
    volume: value?.volume ?? row.volume ?? null,
    aiRequests: row.aiRequests ?? null,
    aiRequestsReason: row.aiRequestsReason ?? (row.aiRequests ? null : 'unknown'),
    citations: row.citations ?? [],
    difficulty: value?.difficulty ?? null,
    competition: value?.competition ?? null,
    cpc: value?.cpc ?? null,
    intent: value?.intent ?? null,
    ...metricDetails(value),
    measuredAt: time(metrics?.observedAt),
    ...measuredBy(metrics, leading),
    position: position?.organic ?? null,
    previousPosition: previous?.organic ?? null,
    previousAt: time(previous?.observedAt),
    url: position?.url ?? null,
    depth: position?.depth ?? null,
    positionAt: time(position?.observedAt),
    doubt: row.doubt?.state ?? null,
    localVolume: local?.volume ?? null,
    createdAt: instant(row.createdAt),
    updatedAt: instant(row.updatedAt),
    version: row.version,
  }
}
function sourceOf(readings: (Pick<Reading, 'source'> | null)[]): DataSource | undefined {
  const bought = new Set(readings.flatMap((entry) => (entry ? [entry.source === 'provider'] : [])))
  if (!bought.size) return undefined
  return bought.size > 1 ? 'mixed' : bought.has(true) ? 'purchased' : 'entered'
}
// Why figures are null: they exist but stay in the app, or nobody measured them yet.
async function gaps(
  { db, actor, site, leading }: Call,
  prefix: string,
  known: { metrics: boolean; serp: boolean },
  // The keywords in question, all of the website if left out.
  rows?: readonly { id: string; volume: number | null }[],
): Promise<Missing[]> {
  const second = await secondHeld({ db, actor, site, leading }, !known.metrics, rows)
  const withheld = await agentContext.withheldKeywordData(db, actor, site.id, false)
  const fields = (kind: keyof typeof fieldsOf) => fieldsOf[kind].map((name) => prefix + name)
  const missing = withheld.map((kind): Missing => ({ fields: fields(kind), reason: 'not_shared' }))
  if (second) missing.push({ fields: fields('metrics'), reason: 'not_shared', next: connecting.second })
  for (const kind of ['metrics', 'serp'] as const)
    if (!known[kind] && !withheld.includes(kind) && !(second && kind === 'metrics'))
      missing.push({ fields: fields(kind), reason: 'not_measured' })
  return missing
}

const list = capability({
  id: 'keywords.list',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  brief: ['phrase', 'topic', 'status', 'volume', 'aiRequests', 'difficulty', 'position', 'url'],
  title: { de: 'Keywords auflisten', en: 'List keywords' },
  text: {
    de: 'Keywords der Website mit Suchvolumen, Schwierigkeit, Position, Status und Listen.',
    en: 'Keywords of the website with search volume, difficulty, position, status and lists.',
  },
  input: KeywordListInput,
  output: KeywordItems,
  supplied: 'keywordMetrics',
  rest: { method: 'GET', path: '/keywords' },
  untrusted: [
    'items.phrase',
    'items.url',
    'items.topic',
    'items.targetPage',
    'items.location',
    'items.tags',
    'items.lists',
  ],
  example: { filter: { volumeMin: 100 }, sort: '-volume' },
  async run(call, { sort = '-volume', ...input }) {
    const { by, desc } = sorted(sort)
    const query = { ...askedBy(by, input), order: by, desc }
    let withMetrics = 0
    let withSerp = 0
    const {
      items: rows,
      total,
      next,
    } = await pages(
      call.page,
      largestPage,
      async (page, size) => {
        const found = await library(call.db, call.actor, call.site.id, { ...query, page, size })
        ;({ withMetrics, withSerp } = found)
        return found
      },
      5,
      10_000,
    )
    const leading = await call.leading('keywordMetrics')
    const items = rows.map((row) => item(row, leading))
    return {
      data: { items },
      total,
      next,
      asOf: newest(items.flatMap((row) => [row.measuredAt, row.positionAt])),
      source: sourceOf(rows.flatMap((row) => [row.metrics, row.position])),
      coverage: { known: withMetrics, total },
      missing: await gaps(
        call,
        'items.',
        { metrics: withMetrics === total, serp: withSerp === total },
        items,
      ),
      link,
    }
  },
})
const summary = capability({
  id: 'keywords.summary',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Keywords zusammenfassen', en: 'Summarize keywords' },
  text: {
    de: 'Summen einer Auswahl, ihre Bewegungen, die Nachfrage je Monat und was noch offen ist.',
    en: 'Totals of a selection, its movements, the demand per month and what is still to do.',
  },
  input: FilterOnly,
  output: KeywordSummary,
  supplied: 'keywordMetrics',
  rest: { method: 'GET', path: '/keywords/insights/summary' },
  example: { filter: { language: 'de' } },
  async run(call, input) {
    const found = await keywordOverview(call.db, call.actor, call.site.id, { filter: asked(input) })
    const { total, tracked, figures, movement } = found
    const { withFigures: withMetrics, withPosition, volume, difficulty } = figures
    // Without a single measured position nothing is known about places.
    const ranked = (value: number) => (withPosition ? value : null)
    return {
      data: {
        total,
        tracked,
        withMetrics,
        withPosition,
        volume,
        difficulty,
        top3: ranked(figures.topThree),
        top10: ranked(figures.topTen),
        up: ranked(movement.up),
        down: ranked(movement.down),
        new: ranked(movement.new),
        statuses: found.stages,
        intents: found.intents,
        demand: found.demand,
        demandChange: found.demandChange,
        positions: found.positions,
        open: found.open,
      },
      asOf: found.asOf,
      coverage: { known: withMetrics, total },
      missing: await gaps(call, '', { metrics: withMetrics > 0, serp: withPosition > 0 }),
      source: 'mixed',
      link,
    }
  },
})
const spread = capability({
  id: 'keywords.spread',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Verteilung einer Kennzahl', en: 'Distribution of a figure' },
  text: {
    de: 'Anzahl der Keywords je Stufe einer Kennzahl.',
    en: 'Keywords per step of one figure.',
  },
  input: SpreadInput,
  output: Spread,
  supplied: 'keywordMetrics',
  rest: { method: 'GET', path: '/keywords/insights/spread' },
  example: { field: 'difficulty' },
  async run({ db, actor, site }, { field, ...input }) {
    const { counts, missing } = await keywordSpread(db, actor, site.id, {
      filter: askedBy(field, input),
      field,
    })
    const known = counts.reduce((sum, n) => sum + n, 0)
    return {
      data: {
        field,
        steps: counts.map((count, i) => ({ from: rangeSteps[field][i] ?? 0, count })),
        unknown: missing,
      },
      coverage: { known, total: known + missing },
      source: 'mixed',
      link,
    }
  },
})
const scatter = capability({
  id: 'keywords.scatter',
  right: 'read',
  title: { de: 'Suchvolumen und Schwierigkeit', en: 'Volume against difficulty' },
  text: {
    de: 'Vergleiche Nachfrage und Schwierigkeit nach Suchabsicht oder Status.',
    en: 'Plot volume against difficulty by intent or status. Pending cells have no difficulty yet.',
  },
  input: FilterOnly.extend({ color: ScatterColor }),
  output: KeywordScatter.omit({ workspaceId: true, cells: true, pending: true }).extend({
    items: KeywordScatter.shape.cells.element.partial({ x: true, lead: true }).array(),
  }),
  paged: true,
  usual: 10,
  supplied: 'keywordMetrics',
  rest: { method: 'GET', path: '/keywords/insights/scatter' },
  untrusted: ['items.samples', 'items.lead'],
  example: { color: 'intent' },
  async run({ db, actor, site, page }, { color, ...input }) {
    const result = await keywordScatter(db, actor, site.id, { filter: asked(input), color })
    const { total, plotted, median, volume, difficulty, unmeasured, quadrants, cells, pending } = result
    const { items, ...rest } = slice(page, [...cells, ...pending])
    return {
      data: { color, total, plotted, median, volume, difficulty, unmeasured, quadrants, items },
      ...rest,
      source: 'mixed',
      link,
    }
  },
})
const matrix = capability({
  id: 'keywords.matrix',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Themen im Vergleich', en: 'Topics compared' },
  text: {
    de: 'Keywords und Suchvolumen je Thema und Suchabsicht, Position oder Status.',
    en: 'Keywords and search volume per topic and search intent, position or status.',
  },
  input: MatrixInput,
  output: Matrix,
  supplied: 'keywordMetrics',
  rest: { method: 'GET', path: '/keywords/insights/matrix' },
  untrusted: ['topics.topic'],
  example: { axis: 'intent' },
  async run({ db, actor, site }, { axis, ...input }) {
    const { total, volume, rows } = await library(db, actor, site.id, {
      kind: 'matrix',
      input: { filter: asked(input), axis },
    })
    return {
      data: { axis, total, volume, topics: rows },
      source: 'mixed',
      link,
    }
  },
})
const opportunities = capability({
  id: 'keywords.opportunities',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Chancen nach Volumen und Schwierigkeit', en: 'Opportunities by volume and difficulty' },
  text: {
    de: 'Vier Gruppen nach Volumen und Schwierigkeit, geteilt am Median. volumeMin und difficultyMax aus median listen eine Gruppe auf.',
    en: 'Four groups by volume and difficulty, split at the median. volumeMin and difficultyMax from median list one of them.',
  },
  input: FilterOnly,
  output: Opportunities,
  supplied: 'keywordMetrics',
  rest: { method: 'GET', path: '/keywords/insights/opportunities' },
  example: {},
  async run({ db, actor, site }, input) {
    const { total, plotted, unmeasured, pending, median, quadrants } = await keywordScatter(
      db,
      actor,
      site.id,
      { filter: asked(input), color: 'intent' },
    )
    return {
      data: {
        total,
        placed: plotted,
        withoutDifficulty: pending.reduce((sum, { count }) => sum + count, 0),
        withoutVolume: unmeasured,
        median,
        ...quadrants,
      },
      coverage: { known: plotted, total },
      source: 'mixed',
      link,
    }
  },
})
const compare = capability({
  id: 'keywords.compare',
  own: ['strategist', 'content_maker'],
  right: 'read',
  paged: true,
  title: { de: 'Mit anderen Domains vergleichen', en: 'Compare with other domains' },
  text: {
    de: 'Die eigenen Plätze neben denen anderer Domains, nur aus gespeicherten Suchergebnissen.',
    en: 'The own positions next to those of other domains, only from stored search results.',
  },
  input: CompareInput,
  output: Compared,
  rest: { method: 'GET', path: '/keywords/insights/compare' },
  untrusted: ['items.phrase', 'items.ranks.url'],
  example: { market: 'DE', language: 'de', domains: ['rival.example'] },
  async run({ db, actor, site, page: wanted }, { device = 'desktop', location = null, ...query }) {
    const { items, ...rest } = await pages(
      wanted,
      comparisonLimit,
      async (page) => {
        const found = await comparison(db, actor, site.id, { ...query, device, location, page })
        return {
          items: found.rows.map((row) => ({ ...row, domains: found.domains })),
          total: found.total,
        }
      },
      comparisonLimit,
      5000,
    )
    return {
      ...rest,
      data: {
        items: items.map(({ id, phrase, volume, stats, latest, domains }) => ({
          id,
          phrase,
          volume,
          difficulty: stats?.difficulty ?? null,
          measuredAt: instant(latest.observedAt),
          depth: latest.depth,
          ranks: domains.map((domain, i) => ({
            domain,
            position: latest.ranks[i] ?? null,
            ...(latest.observed && { observed: latest.observed[i] }),
            url: latest.urls?.[i] ?? null,
          })),
        })),
      },
      asOf: Math.max(0, ...items.map(({ latest }) => latest.observedAt)) || null,
      source: sourceOf(items.map(({ latest }) => latest)),
      link,
    }
  },
})

// The latest entries. view: history carries the whole course.
const newestFirst = <T extends { observedAt: number }>(rows: readonly T[], most: number) =>
  [...rows].sort((a, b) => b.observedAt - a.observedAt).slice(0, most)
const get = capability({
  id: 'keywords.get',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Keyword ansehen', en: 'Read a keyword' },
  text: {
    de: 'Ein Keyword mit allen Kennzahlen, Notiz, Suchvolumen je Monat und den letzten 30 Positionen.',
    en: 'One keyword with all figures, note, monthly search volume and the last 30 positions.',
  },
  input: KeywordDetailsInput,
  output: KeywordDetails,
  supplied: 'keywordMetrics',
  rest: { method: 'GET', path: '/keywords/{keywordId}' },
  untrusted: [
    'keyword.phrase',
    'keyword.url',
    'keyword.topic',
    'keyword.targetPage',
    'keyword.location',
    'keyword.tags',
    'keyword.lists',
    'question.lists',
    'note',
    'positions.url',
  ],
  example: { keywordId: sample.measured, period: '3m' },
  async run(call, { keywordId, ...period }) {
    const span = periodOf(call, period, '3m', reach.open)
    const { db, actor, site } = call
    const id = await findKeyword(db, actor, site.id, keywordId)
    const { entry, history, metricsHistory, question } = await keyword(db, actor, site.id, id)
    const inside = (at: number) => {
      const day = instant(at).slice(0, 10)
      return day >= span.period.from && day <= span.period.to
    }
    const leading = await call.leading('keywordMetrics')
    const row = item(entry, leading)
    const known = { metrics: !!entry.metrics, serp: !!entry.position }
    const missing = await gaps(call, 'keyword.', known, [row])
    // The older figures of the other supplier would look like the course of what is not shown.
    const closed = !entry.metrics && missing.some(({ next }) => next === connecting.second)
    return {
      data: {
        keyword: row,
        ...(question && { question }),
        note: entry.note ?? null,
        trend: entry.metrics?.value.trend ?? [],
        metrics: newestFirst(closed ? [] : metricsHistory, 12).map((reading) => ({
          measuredAt: instant(reading.observedAt),
          ...measuredBy(reading, leading),
          volume: reading.value.volume,
          difficulty: reading.value.difficulty,
          competition: reading.value.competition,
          cpc: reading.value.cpc,
        })),
        positions: newestFirst(
          history.filter(({ observedAt }) => inside(observedAt)),
          30,
        ).map(({ observedAt, organic, depth, url }) => ({
          measuredAt: instant(observedAt),
          position: organic,
          depth,
          url,
        })),
      },
      period: span,
      asOf: newest([row.measuredAt, row.positionAt]),
      source: sourceOf([entry.metrics, entry.position]),
      missing,
      link: addresses.sitePaths.keyword(entry.phrase),
    }
  },
})
async function resultsAt(
  { db, actor, site }: Call,
  detail: Detail,
  at: number | undefined,
): Promise<Detail['results']> {
  const { entry, results, history } = detail
  if (at === undefined || results?.observedAt === at) return results
  const point = history.find(({ observedAt }) => observedAt === at)
  if (!point || point.compact) throw new Fault(point ? 'detail_expired' : 'not_found')
  const { id, version } = entry
  const { source, depth: minimumDepth } = point
  const stored = await keywordResults(db, actor, site.id, {
    id,
    version,
    observedAt: at,
    source,
    minimumDepth,
  })
  return stored.results
}
const results = capability({
  id: 'keywords.results',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Suchergebnisse eines Keywords', en: 'Search results of a keyword' },
  text: {
    de: 'Die gespeicherte Ergebnisliste einer Messung mit häufigen Fragen und verwandten Suchen.',
    en: 'The stored result list of one measurement with common questions and related searches.',
  },
  input: KeywordResultsInput,
  output: SearchResults,
  rest: { method: 'GET', path: '/keywords/{keywordId}/results' },
  untrusted: ['results.url', 'results.title', 'questions', 'related'],
  example: { keywordId: sample.measured },
  async run(call, { keywordId, measuredAt }) {
    const { db, actor, site } = call
    const id = await findKeyword(db, actor, site.id, keywordId)
    const detail = await keyword(db, actor, site.id, id)
    const link = addresses.sitePaths.keyword(detail.entry.phrase)
    const stored = await resultsAt(call, detail, measuredAt ? Date.parse(measuredAt) : undefined)
    if (!stored) {
      const withheld = await agentContext.withheldKeywordData(db, actor, site.id)
      if (withheld.includes('serp')) throw new Fault('not_shared')
      return {
        data: { measuredAt: null, depth: null, results: [], questions: [], related: [] },
        missing: [{ fields: ['results'], reason: 'not_measured' }],
        link,
      }
    }
    const { value, observedAt } = stored
    return {
      data: {
        measuredAt: instant(observedAt),
        depth: value.depth,
        results: value.results.map(({ organic, absolute, url, title }) => ({
          position: organic,
          absolute,
          url,
          title,
        })),
        questions: value.questions ?? [],
        related: value.related ?? [],
      },
      asOf: observedAt,
      source: sourceOf([stored]),
      link,
    }
  },
})
const moves = capability({
  id: 'keywords.moves',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Bewegungen in den Suchergebnissen', en: 'Movements in the search results' },
  text: {
    de: 'Welche Seiten seit der Messung davor gestiegen, gefallen oder neu sind und wie oft ihre Domains bei anderen Keywords vorkommen.',
    en: 'Which pages rose, fell or are new since the measurement before and how often their domains appear for other keywords.',
  },
  input: KeywordNamed,
  output: ResultMoves,
  rest: { method: 'GET', path: '/keywords/{keywordId}/moves' },
  untrusted: ['urls.url', 'hosts.host'],
  example: { keywordId: sample.measured },
  async run({ db, actor, site }, { keywordId }) {
    const id = await findKeyword(db, actor, site.id, keywordId)
    const { measuredAt, previousAt, urls, hosts } = await keywordSerpMoves(db, actor, site.id, { id })
    const withheld = measuredAt ? [] : await agentContext.withheldKeywordData(db, actor, site.id)
    if (withheld.includes('serp')) throw new Fault('not_shared')
    return {
      data: {
        measuredAt: time(measuredAt),
        previousAt: time(previousAt),
        urls,
        hosts: hosts.map(({ host, keywords, topTen, average }) => ({
          host,
          keywords,
          top10: topTen,
          average,
        })),
      },
      asOf: measuredAt,
      ...(!measuredAt && { missing: [{ fields: ['urls', 'hosts'], reason: 'not_measured' as const }] }),
      link,
    }
  },
})
const lookup = capability({
  id: 'keywords.lookup',
  own: ['strategist', 'content_maker'],
  right: 'read',
  title: { de: 'Keywords nachschlagen', en: 'Look keywords up' },
  text: {
    de: 'Welche Begriffe schon gespeichert sind, mit Kennung.',
    en: 'Which phrases are already stored, with their ID.',
  },
  input: LookupInput,
  output: Lookup,
  rest: { method: 'POST', path: '/keywords/lookup' },
  example: { market: 'DE', language: 'de', phrases: ['laufschuhe damen', 'unbekannt'] },
  async run({ db, actor, site }, { phrases, device = 'desktop', location = null, market, language }) {
    const { ids, tracked } = await lookupKeywords(db, actor, site.id, {
      market,
      language,
      device,
      location,
      engine: 'google',
      phrases,
    })
    return {
      data: {
        matches: phrases.map((phrase, i) => ({
          phrase,
          id: ids[i] ?? null,
          tracked: tracked?.[i] ?? false,
        })),
      },
      link,
    }
  },
})

function ownMetrics({ measuredAt, ...figures }: OwnMetrics) {
  return {
    kind: 'metrics' as const,
    observedAt: Date.parse(measuredAt),
    source: 'manual' as const,
    costCents: 0 as const,
    value: ownFigures(figures),
  }
}
// list: where the keywords went, if the call named one.
const saved = (ids: KeywordId[], changed: number, list?: string | null) => ({
  data: { ids, changed, refused: [] },
  asOf: Date.now(),
  source: 'entered' as const,
  link: list ? addresses.sitePaths.keywordList(list) : link,
})
const listIn = (change: KeywordChange) => (change.type === 'add' ? change.list : null)
const fromQuestions = capability({
  id: 'keywords.from_questions',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Fragen speichern', en: 'Save questions' },
  text: {
    de: 'Speichert bis zu 200 beobachtete Fragen kostenlos als Keywords. Du kannst eine Liste wählen.',
    en: 'Save up to 200 watched questions as keywords in an optional list. Free.',
  },
  input: FromQuestions,
  output: QuestionsSaved,
  rest: { method: 'POST', path: '/keywords/from-questions' },
  example: { promptIds: [ai.prompt], list: 'Gartenfragen' },
  async run({ db, actor, site }, input) {
    const data = await saveQuestions(db, actor, site.id, input)
    return { data, link: input.list && data.saved ? addresses.sitePaths.keywordList(input.list) : link }
  },
})
const add = capability({
  id: 'keywords.add',
  right: 'write',
  // A known keyword only gains lists, tags or figures.
  additive: true,
  idempotent: true,
  title: { de: 'Keywords anlegen', en: 'Add keywords' },
  text: {
    de: 'Legt bis zu 200 Keywords an, auf Wunsch gleich mit Liste, Tags, Status und eigenen Kennzahlen. Vorhandene werden ergänzt und nie doppelt gespeichert.',
    en: 'Adds up to 200 keywords, if wanted with a list, tags, a status and own figures. Known ones are completed and never stored twice.',
  },
  input: AddKeywords,
  output: SavedKeywords,
  rest: { method: 'POST', path: '/keywords' },
  example: {
    market: 'DE',
    language: 'de',
    keywords: [{ phrase: 'trailrunning schuhe', topic: 'Laufschuhe' }],
    list: 'Frühjahr',
    tags: ['shop'],
  },
  async run({ db, actor, site }, request) {
    const { keywords, list = null, tags, status, skipRefused } = request
    const { market, language, device, location } = request
    const unique = new Map<string, (typeof keywords)[number]>()
    for (const entry of keywords) {
      const key = normalize(entry.phrase)
      if (!unique.has(key)) unique.set(key, entry)
    }
    const { result, added } = await addKeywords(db, actor, site.id, {
      market,
      language,
      device,
      location,
      engine: 'google',
      source: 'manual',
      list,
      // Watching is paid by schedules. Only rankings_track changes it.
      tracked: false,
      maximumCents: 0,
      ...(tags && { tags: [...new Set(tags)] }),
      ...(status && { status }),
      ...(skipRefused && { skipRefused }),
      entries: [...unique.values()].map(({ phrase, topic = null, metrics }) => ({
        phrase,
        topic,
        ...(metrics && { metrics: ownMetrics(metrics) }),
      })),
    })
    const { ids, changed, refused = [] } = result
    const done = saved(ids, changed, list)
    return { ...done, data: { ...done.data, refused, added, known: ids.length - added } }
  },
})
const change = capability({
  id: 'keywords.change',
  right: 'write',
  title: { de: 'Keyword ändern', en: 'Change a keyword' },
  text: {
    de: 'Ändert ein Keyword. version schützt vor dem Überschreiben fremder Änderungen.',
    en: 'Changes one keyword. version keeps the changes of others safe.',
  },
  input: ChangeKeyword,
  output: SavedKeywords,
  rest: { method: 'PATCH', path: '/keywords/{keywordId}' },
  example: {
    keywordId: sample.planned,
    version: 0,
    change: { type: 'priority', priority: 'high' },
  },
  async run({ db, actor, site }, { keywordId, version, change }) {
    const id = await findKeyword(db, actor, site.id, keywordId)
    const { ids, changed } = await modifyKeywords(db, actor, site.id, {
      targets: [{ id, version }],
      change,
    })
    return saved(ids, changed, listIn(change))
  },
})
const bulk = capability({
  id: 'keywords.bulk',
  right: 'write',
  idempotent: true,
  title: { de: 'Viele Keywords ändern', en: 'Change many keywords' },
  text: {
    de: 'Wendet eine Änderung auf bis zu 10.000 Keywords an, ausgewählt über Kennungen oder Filter.',
    en: 'Applies one change to up to 10,000 keywords, chosen by ID or filter.',
  },
  input: ChangeKeywords,
  output: SavedKeywords,
  rest: { method: 'POST', path: '/keywords/bulk' },
  example: { keywordIds: [sample.keyword], change: { type: 'status', status: 'researched' } },
  async run({ db, actor, site }, { keywordIds, filter, except, change }) {
    if (!keywordIds === !filter) throw wrong(filter ? 'filter' : 'keywordIds', 'custom')
    // An empty filter would mean every keyword of the website.
    if (filter && !Object.keys(filter).length) throw wrong('filter', 'too_small')
    if (except && !filter) throw wrong('except', 'custom')
    const { ids, changed } = await modifyKeywords(db, actor, site.id, {
      kind: 'bulk',
      input: {
        change,
        selection: keywordIds
          ? { kind: 'ids', ids: [...new Set(keywordIds)] }
          : { kind: 'filter', filter: chosen(filter), ...(except && { except: [...new Set(except)] }) },
      },
    })
    return saved(ids, changed, listIn(change))
  },
})
const measure = capability({
  id: 'keywords.measure',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Eigene Messung eintragen', en: 'Add an own measurement' },
  text: {
    de: 'Speichert eigene Kennzahlen oder eine eigene Ergebnisliste zu einem Keyword. Fragt nichts ab und kostet nichts.',
    en: 'Stores own figures or an own result list for a keyword. It fetches nothing and costs nothing.',
  },
  input: AddMeasurement,
  output: SavedKeywords,
  rest: { method: 'POST', path: '/keywords/{keywordId}/readings' },
  example: {
    keywordId: sample.keyword,
    metrics: { measuredAt: '2026-11-02T08:00:00.000Z', volume: 880, difficulty: 34 },
  },
  async run({ db, actor, site }, { keywordId, metrics, results }) {
    if (!metrics === !results) throw wrong(results ? 'results' : 'metrics', 'custom')
    const { ids, changed } = await addReading(db, actor, site.id, {
      id: await findKeyword(db, actor, site.id, keywordId),
      reading: results
        ? {
            kind: 'serp',
            observedAt: Date.parse(results.measuredAt),
            source: 'manual',
            costCents: 0,
            value: { depth: results.depth, results: results.entries },
          }
        : ownMetrics(metrics ?? { measuredAt: '' }),
    })
    return saved(ids, changed)
  },
})

export const keywords = area(
  'keywords',
  { de: 'Keywords', en: 'Keywords' },
  {
    tools: [
      tool(
        {
          name: 'keywords_list',
          title: list.title,
          text: {
            de: 'Liest die gespeicherten Keywords der Website. Beginne mit chances für die nächsten Schritte, rows listet nach Filter, details und history nehmen ein Keyword mit Kennung oder Begriff. Die übrigen Ansichten vergleichen und zählen. Kostenlos. Die Ergebnisseite zeigt serp_get, neue Ideen findet research_ideas, Preise fehlender Kennzahlen nennt keyword_data_preview. listId ist die Listen-ID aus keyword_groups_list, list der Listenname.',
            en: 'Reads the saved keywords of the website. Start with chances for next steps, rows lists by filter, details and history take one keyword by ID or phrase. The other views compare and count. Free. For a result page use serp_get, for new ideas research_ideas, to buy missing figures keyword_data_preview. listId is the list ID from keyword_groups_list, list is the list name.',
          },
        },
        {
          view: {
            rows: list,
            chances,
            summary,
            overlaps,
            groups,
            spread,
            scatter,
            matrix,
            opportunities,
            compare,
            ...{ details: get, history, lookup },
          },
        },
      ),
      tool(
        {
          name: 'keywords_save',
          title: { de: 'Keywords anlegen und ändern', en: 'Add and change keywords' },
          text: {
            de: `Legt bis zu ${importLimit} Keywords an (add), ändert eines (change) oder viele (bulk): Status, Priorität, Thema, Zielseite, Notiz, Listen und Tags. from_questions speichert beobachtete Fragen aus der KI-Sichtbarkeit in einer Liste. Kostet nichts. Rankings danach mit rankings_track beobachten, löschen mit items_delete.`,
            en: `Adds up to ${importLimit} keywords (add), changes one (change) or many (bulk): status, priority, topic, target page, note, lists and tags. Use from_questions to save watched AI questions to a list. Free. To watch rankings use rankings_track afterwards, to delete items_delete.`,
          },
        },
        { action: { add, from_questions: fromQuestions, change, bulk, measure } },
      ),
      ...groupTools,
      ...purchaseTools,
    ],
    // Result pages are read with serp_get. Deleting and files have tools for every area.
    rest: [results, moves, targetPages, ...trashAndFiles],
    through: ({ db, actor, site }) => dataDays.lastMeasured(db, actor, site.id, 'keywords'),
  },
)
