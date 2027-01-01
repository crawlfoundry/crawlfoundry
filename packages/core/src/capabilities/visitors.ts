import type { z } from 'zod'
import { instant, sorted } from '@crawlfoundry/contracts/agent/common'
import { FileReady } from '@crawlfoundry/contracts/agent/items'
import {
  ConnectInput,
  ConnectLink,
  Disconnected,
  NoInput,
  Properties,
  Synced,
} from '@crawlfoundry/contracts/agent/search-api'
import {
  AiInput,
  AiVisitsAnswer,
  Behavior,
  BehaviorInput,
  BehaviorPage,
  BehaviorPageInput,
  Conversions,
  EventsInput,
  GoalsInput,
  Live,
  PageInput,
  PageVisits,
  Parts,
  PartsInput,
  PropertiesInput,
  sample,
  Shop,
  SiteSearches,
  SourceInput,
  Sources,
  Verified,
  VisitorExportInput,
  VisitorSeriesInput,
  VisitorSourceChange,
  VisitorSummary,
  VisitorSummaryInput,
  VisitorSync,
  VitalPages,
  VitalPagesInput,
  VitalsRead,
  VitalsRun,
  WebVitals,
} from '@crawlfoundry/contracts/agent/visitors-api'
import { VitalPageQuery } from '@crawlfoundry/contracts/sources'
import { AnalyticsProvider, VitalMetric } from '@crawlfoundry/contracts/monitoring'
import { rateVital } from '@crawlfoundry/contracts/vitals'
import {
  aiVisitReport,
  behaviorPage,
  behaviorPages,
  connectedSource,
  dropSource,
  editSource,
  Fault,
  measurementOf,
  placeOf,
  syncSource,
  visitorBreakdown,
  visitorGoals,
  visitorLive,
  visitorPage,
  visitorPerformance,
  visitorVitalPages,
  visitorVitals,
} from '../index.ts'
import { paths, windowed, without } from './audit-parts.ts'
import { wrong } from './execute.ts'
import { measurementFile } from './items.ts'
import {
  accepted,
  because,
  choiceOf,
  connectionOf,
  connectLink,
  course,
  gone,
  lastOf,
  propertiesOf,
  removingLast,
  reported,
  round,
  sourceEdit,
  synced,
} from './measured-parts.ts'
import { slice } from './paging.ts'
import { area, capability, tool, type Call } from './registry.ts'
import { goalActions, goalViews } from './visitor-goals.ts'

// Visitors, web vitals and behavior for programs (docs/adr/0020-agent-access.md). Only sums
// leave the app, never a single visit, a city or the path of a person.
const feature = 'monitoring' as const
const read = { right: 'read' } as const
const base = '/visitors'
const about = (found: Parameters<typeof reported>[0], ...fields: string[]) =>
  reported(found, 'analytics', paths.visitors, fields)
// Not every source counts everything.
const only = {
  goals: 'Only Google Analytics delivers this, and it is not the connected source.',
  counter:
    'Only the own counter of Crawl Foundry measures this. The website does not use it or it has no data yet.',
  ai: 'The stored period holds no visits from AI services. visitors_sync with period reads it again.',
  vitals:
    'The connected source has no web vitals of visitors. chrome_speed knows those of Chrome users.',
}

type Values = {
  visitors: number | null
  visits: number | null
  views: number | null
  bounce: number | null
  duration: number | null
}
const figures = (value: Values | null) => ({
  ...{ visitors: value?.visitors ?? null, visits: value?.visits ?? null, views: value?.views ?? null },
  ...{ bounceRate: round(value?.bounce), seconds: round(value?.duration) },
})
const changes = ({ visitors, visits, views, bounce, duration }: Values) => ({
  ...{ visitors: round(visitors), visits: round(visits), views: round(views) },
  ...{ bounceRate: round(bounce), seconds: round(duration) },
})
async function performance(call: Call, input: z.infer<typeof VisitorSummaryInput>) {
  const { db, actor, site } = call
  // Without a word about it the period before stands beside the figures, not its whole course.
  const { compare = 'previous' } = input
  const choice = choiceOf(call, { ...input, compare })
  const found = await visitorPerformance(db, actor, site.id, choice)
  if (gone(found))
    return {
      data: {
        ...{ figures: null, before: null, change: null, days: 0, known: 0 },
        ...{ series: null, seriesBefore: null },
      },
      ...about(found, 'figures'),
    }
  const { current, compare: earlier, change, source } = found
  const values = current.values && figures(current.values)
  const fields = Object.entries(values ?? {}).flatMap(([key, value]) =>
    value === null ? ['figures.' + key] : [],
  )
  const missing = [
    ...(current.missing ? [{ fields: ['figures'], reason: current.missing }] : []),
    ...(compare !== 'none' && !change
      ? [
          {
            fields: earlier?.values ? ['change'] : ['before', 'change'],
            reason: 'no_comparison' as const,
            availableFrom: found.availableFrom ?? null,
          },
        ]
      : []),
  ]
  if (compare === 'year' && earlier?.values && earlier.values.visitors === null)
    missing.push({
      fields: ['before.visitors', 'change.visitors'],
      reason: 'no_comparison',
      availableFrom: found.availableFrom ?? null,
    })
  if (fields.length)
    missing.push({
      fields,
      reason: 'not_delivered' as const,
      ...(fields.length === 1 &&
        fields[0] === 'figures.visitors' && {
          next: 'People who came on several days would count twice, so days cannot be added up. period 1m, 3m, 6m or 12m names them, visitors_sync reads a missing one.',
        }),
    })
  return {
    data: {
      figures: values,
      ...(found.subjectToThresholding != null && { subjectToThresholding: found.subjectToThresholding }),
      before: earlier?.values ? figures(earlier.values) : null,
      change: change && changes(change),
      ...{ days: current.days, known: current.known },
      series: course(found.series, figures),
      seriesBefore: input.compare && earlier?.values ? course(found.compareSeries, figures) : null,
    },
    ...about({ source }, 'figures'),
    period: {
      period: { from: current.from, to: current.to },
      compare: earlier && { from: earlier.from, to: earlier.to },
      ...(input.interval && { interval: input.interval }),
    },
    coverage: { known: current.known, total: current.days },
    missing,
  }
}
const summary = capability({
  id: 'visitors.summary',
  own: ['watcher'],
  ...read,
  title: { de: 'Besucher im Überblick', en: 'Visitors at a glance' },
  text: {
    de: 'Besucher, Besuche, Aufrufe und Verweildauer im Vergleich zum Zeitraum davor oder zum Vorjahr. Mit interval siehst du den Verlauf.',
    en: 'Visitors, visits, views and length against the previous period or the previous year. Add interval for the course.',
  },
  input: VisitorSummaryInput,
  output: VisitorSummary,
  rest: { method: 'GET', path: base + '/summary' },
  example: { period: '1m', compare: 'previous' },
  run: performance,
})
const series = capability({
  id: 'visitors.series',
  own: ['watcher'],
  ...read,
  title: { de: 'Verlauf der Besucher', en: 'Course of visitors' },
  text: { de: 'Besuche je Tag, Woche oder Monat.', en: 'Visits per day, week or month.' },
  input: VisitorSeriesInput,
  output: VisitorSummary,
  rest: { method: 'GET', path: base + '/series' },
  example: { period: '1m', interval: 'week' },
  run: performance,
})

const part = <T extends { share: number | null; change: number | null }>(row: T) => ({
  ...row,
  share: round(row.share),
  change: round(row.change),
})
type Group = z.infer<typeof PartsInput>['by']
async function parts(
  call: Call,
  { period, ...filter }: z.infer<typeof EventsInput> & { by: Group | 'event' },
) {
  const { db, actor, site } = call
  const { first, ...found } = await windowed(call, (range) =>
    visitorBreakdown(db, actor, site.id, {
      ...{ ...filter, ...range, last: lastOf(period) },
    }),
  )
  const known = 'delivered' in first ? (first.delivered ?? []) : []
  const why = known.length
    ? `The connected source does not deliver ${filter.by}. It splits by ${known.join(', ')}.`
    : `The connected source delivered no ${filter.by} for this period. visitors_sync with period reads it again.`
  return {
    data: {
      items: found.items.map(part),
      unit: gone(first) ? null : first.unit,
      ...(!gone(first) &&
        first.subjectToThresholding != null && {
          subjectToThresholding: first.subjectToThresholding,
        }),
    },
    ...about(because(first, why), 'items'),
    total: gone(first) ? null : found.total,
    next: found.next,
  }
}
const breakdown = capability({
  id: 'visitors.breakdown',
  own: ['watcher'],
  ...read,
  paged: true,
  title: { de: 'Besucher aufgeteilt', en: 'Visitors by part' },
  text: {
    de: 'Woher Besucher kommen und welche Seiten, Geräte oder Länder sie nutzen.',
    en: 'Where visitors come from and which pages, devices or countries they use.',
  },
  input: PartsInput,
  output: Parts,
  rest: { method: 'GET', path: base + '/breakdowns' },
  untrusted: ['items.name'],
  example: { by: 'channel' },
  run: (call, input) => parts(call, input),
})
const events = capability({
  id: 'visitors.events',
  own: ['watcher'],
  ...read,
  paged: true,
  title: { de: 'Ereignisse', en: 'Events' },
  text: { de: 'Gezählte Ereignisse der Website.', en: 'Counted events of the website.' },
  input: EventsInput,
  output: Parts,
  rest: { method: 'GET', path: base + '/events' },
  untrusted: ['items.name'],
  example: {},
  run: (call, input) => parts(call, { ...input, by: 'event' }),
})
const onePage = capability({
  id: 'visitors.page',
  own: ['watcher'],
  ...read,
  title: { de: 'Besuche einer Seite', en: 'Visits of one page' },
  text: {
    de: 'Aufrufe, Einstiege, Ausstiege, Kanäle und Abschlüsse einer Seite.',
    en: 'Views, entries, exits, channels and conversions of one page.',
  },
  input: PageInput,
  output: PageVisits,
  rest: { method: 'GET', path: base + '/pages/by-url' },
  untrusted: ['path', 'channels'],
  example: { url: '/rosen' },
  async run({ db, actor, site }, { period, url }) {
    const found = await visitorPage(db, actor, site.id, { url, last: lastOf(period) })
    const known = gone(found) ? null : found
    const small = (row: { value: number; before: number | null } | null | undefined) =>
      row ? part(row as typeof row & { share: number | null; change: number | null }) : null
    return {
      data: {
        path: known?.path ?? placeOf(url, site.domain)?.paths[0] ?? url,
        unit: known?.unit ?? null,
        ...{ page: small(known?.page), entry: small(known?.entry), exit: small(known?.exit) },
        figures: known?.values ? figures(known.values) : null,
        channels: known?.channels ?? [],
        conversions: known?.goals?.events ?? null,
        fromAi: known?.ai?.value ?? null,
      },
      ...about(found, 'page'),
    }
  },
})
const ai = capability({
  id: 'visitors.ai',
  own: ['watcher'],
  ...read,
  paged: true,
  title: { de: 'Besuche aus KI-Diensten', en: 'Visits from AI services' },
  text: {
    de: 'Besuche aus ChatGPT, Perplexity und anderen, je Dienst und Seite. Eine Untergrenze. withoutPage zählt die Besuche, deren Seite fehlt.',
    en: 'Visits from ChatGPT, Perplexity and others, per service and page. A lower bound. withoutPage counts the visits whose page is not listed.',
  },
  input: AiInput,
  output: AiVisitsAnswer,
  rest: { method: 'GET', path: base + '/ai-visits' },
  untrusted: ['items'],
  example: {},
  async run({ db, actor, site, page }, { period, service }) {
    const found = await aiVisitReport(db, actor, site.id, {
      ...{ last: lastOf(period), ...(service && { service }) },
    })
    const none = { value: null, before: null, unit: null, services: [], items: [], days: [] }
    if (gone(found))
      return {
        data: { ...none, withoutPage: null },
        ...about(because(found, only.ai), 'value', 'before', 'services', 'items', 'withoutPage', 'days'),
      }
    const { value, before, unit, services, pages, days } = found
    const withoutPage = service
      ? null
      : Math.max(0, value - pages.reduce((sum, row) => sum + row.value, 0))
    const { items, ...rest } = slice(page, pages)
    return {
      data: { value, before, unit, services, items, withoutPage, days },
      ...about(found),
      ...(service && {
        missing: [{ fields: ['items', 'withoutPage', 'days'], reason: 'not_delivered' as const }],
      }),
      ...rest,
    }
  },
})

const goals = async ({ db, actor, site }: Call, { period }: z.infer<typeof GoalsInput>) =>
  because(await visitorGoals(db, actor, site.id, { last: lastOf(period) }), only.goals)
const conversions = capability({
  id: 'visitors.conversions',
  own: ['watcher'],
  ...read,
  paged: true,
  title: { de: 'Abschlüsse', en: 'Conversions' },
  text: {
    de: 'Schlüsselereignisse nach Name, Kanal und Einstiegsseite. Nur mit Google Analytics.',
    en: 'Key events by name, channel and first page. Only with Google Analytics.',
  },
  input: GoalsInput,
  output: Conversions,
  rest: { method: 'GET', path: base + '/conversions' },
  untrusted: ['byEvent', 'channels', 'items'],
  example: {},
  async run(call, input) {
    const found = await goals(call, input)
    const none = { events: null, byEvent: [], channels: [], items: [] }
    if (gone(found)) return { data: none, ...about(found, 'events', 'byEvent', 'channels', 'items') }
    const { events, byEvent, channels } = found
    const { items, ...rest } = slice(call.page, found.entries)
    return { data: { events, byEvent, channels, items }, ...about(found), ...rest }
  },
})
const shop = capability({
  id: 'visitors.ecommerce',
  own: ['watcher'],
  ...read,
  title: { de: 'Käufe und Umsatz', en: 'Purchases and revenue' },
  text: {
    de: 'Käufe und Umsatz aus Google Analytics in der Währung der Property.',
    en: 'Purchases and revenue from Google Analytics in the currency of the property.',
  },
  input: GoalsInput,
  output: Shop,
  rest: { method: 'GET', path: base + '/ecommerce' },
  example: {},
  async run(call, input) {
    const found = await goals(call, input)
    if (gone(found))
      return { data: { purchases: null, revenue: null }, ...about(found, 'purchases', 'revenue') }
    return { data: { purchases: found.purchases, revenue: found.revenue }, ...about(found) }
  },
})
const siteSearch = capability({
  id: 'visitors.site_search',
  own: ['watcher'],
  ...read,
  paged: true,
  title: { de: 'Suche auf der Website', en: 'Search on the website' },
  text: {
    de: 'Wonach Besucher auf der Website gesucht haben.',
    en: 'What visitors searched for on the website.',
  },
  input: GoalsInput,
  output: SiteSearches,
  rest: { method: 'GET', path: base + '/site-searches' },
  untrusted: ['items.term'],
  example: {},
  async run(call, input) {
    const found = await goals(call, input)
    const { items, ...rest } = slice(call.page, gone(found) ? [] : found.searches)
    return { data: { items }, ...rest, ...about(found, 'items') }
  },
})

// Web vitals
const vitals = capability({
  id: 'visitors.web_vitals',
  own: ['watcher'],
  ...read,
  title: { de: 'Web Vitals echter Besucher', en: 'Web vitals of real visitors' },
  text: {
    de: 'Ladezeit, Reaktion und Stabilität, wie Besucher sie erlebt haben, mit Grenzwerten.',
    en: 'Loading, response and stability as visitors experienced them, with the limits.',
  },
  input: NoInput,
  output: WebVitals,
  rest: { method: 'GET', path: '/web-vitals' },
  example: {},
  async run({ db, actor, site }) {
    const found = because(await visitorVitals(db, actor, site.id), only.vitals)
    if (gone(found)) return { data: { metrics: [] }, ...about(found, 'metrics') }
    const metrics = found.metrics.map(({ devices, ...row }) => ({
      ...without(row, 'days'),
      devices: devices ?? [],
    }))
    return { data: { metrics }, ...about(found) }
  },
})
type VitalRow = z.infer<typeof VitalPages>['items'][number]
const vitalPages = capability({
  id: 'visitors.web_vital_pages',
  own: ['watcher'],
  ...read,
  paged: true,
  title: { de: 'Web Vitals je Seite', en: 'Web vitals per page' },
  text: {
    de: 'Die langsamsten Seiten einer Kennzahl. Nur mit dem eigenen Zähler.',
    en: 'The slowest pages of a metric. Only with the own counter.',
  },
  input: VitalPagesInput,
  output: VitalPages,
  rest: { method: 'GET', path: '/web-vitals/pages' },
  untrusted: ['items.path'],
  example: { metric: 'lcp' },
  async run(call, { metric }) {
    const { db, actor, site } = call
    const { first, ...found } = await windowed(call, (range) =>
      visitorVitalPages(db, actor, site.id, { ...range, ...(metric && { metric }) }),
    )
    const known = because(first, only.counter)
    const items = found.items.map(({ path, metrics }) => ({
      path,
      ...(Object.fromEntries(metrics.map(({ metric, ...value }) => [metric, value])) as Omit<
        VitalRow,
        'path'
      >),
    }))
    return {
      data: { items },
      ...about(known, 'items'),
      total: gone(first) ? null : found.total,
      next: found.next,
    }
  },
})

// Connection
const connected = ({ db, actor, site }: Call) => connectedSource(db, actor, site.id, feature)
async function state(call: Call) {
  const { source, providers } = await connected(call)
  const available = AnalyticsProvider.options.filter((name) => providers.includes(name))
  return {
    data: {
      items: source
        ? [{ ...connectionOf(source), provider: AnalyticsProvider.parse(source.provider) }]
        : [],
      available,
    },
    source: 'analytics' as const,
    asOf: source?.fetchedAt ?? null,
    link: paths.visitors,
    ...(!source && { missing: [{ fields: ['items'], reason: 'not_connected' as const }] }),
  }
}
const sources = capability({
  id: 'visitors.sources',
  ...read,
  paged: true,
  title: { de: 'Verbundene Quelle', en: 'Connected source' },
  text: {
    de: 'Woher die Besucherzahlen kommen, letzter Abruf und mögliche Anbieter. Eine Website hat höchstens eine Quelle.',
    en: 'Where the visitor numbers come from, the last read and possible providers. A website has one source at most.',
  },
  input: NoInput,
  output: Sources,
  rest: { method: 'GET', path: '/visitor-sources' },
  untrusted: ['items.name', 'items.target'],
  example: {},
  async run(call) {
    const found = await state(call)
    const { items, ...rest } = slice(call.page, found.data.items)
    return { ...found, data: { ...found.data, items }, ...rest }
  },
})
const properties = capability({
  id: 'visitors.properties',
  ...read,
  paged: true,
  outward: true,
  title: { de: 'Mögliche Properties', en: 'Available properties' },
  text: {
    de: 'Google-Analytics-Properties der angemeldeten Konten für diese Website. Fragt Google.',
    en: 'Google Analytics properties of the signed-in accounts for this website. Asks Google.',
  },
  input: PropertiesInput,
  output: Properties,
  rest: { method: 'GET', path: '/visitor-sources/properties' },
  untrusted: ['items.name', 'items.target'],
  example: {},
  async run(call) {
    const { db, actor, site, page } = call
    const { finder } = measurementOf(db)
    const found = await finder.find(actor, site.id, { provider: 'ga4', fresh: false })
    const all = propertiesOf(found, (await connected(call)).source?.target)
    const { items, ...rest } = slice(page, all.items)
    return { data: { items, failures: all.failures }, ...rest, link: paths.visitors }
  },
})
const live = capability({
  id: 'visitors.live',
  ...read,
  outward: true,
  title: { de: 'Besucher jetzt', en: 'Visitors right now' },
  text: {
    de: 'Wer gerade auf der Website ist, der heutige Tag und die letzten 30 Minuten. Fragt die Quelle.',
    en: 'Who is on the website now, the day so far and the last 30 minutes. Asks the source.',
  },
  input: NoInput,
  output: Live,
  rest: { method: 'GET', path: base + '/live' },
  untrusted: ['pages'],
  example: {},
  async run({ db, actor, site }) {
    const found = await visitorLive(db, measurementOf(db).sources, actor, site.id)
    const none = { at: null, active: null, today: null, views30: null, visitors30: null, pages: [] }
    if (gone(found)) return { data: none, ...about(found, 'active', 'today', 'views30', 'pages') }
    return {
      data: {
        ...{ at: instant(found.checkedAt), active: found.active, today: figures(found.today) },
        ...{ views30: found.last30, visitors30: found.visitors30 ?? null, pages: found.pages ?? [] },
      },
      ...about({ source: found.source, readAt: found.checkedAt }),
    }
  },
})
const activityOf = <T extends { reach: number | null; scroll75: number | null }>(row: T) => ({
  ...without(row, 'scroll75'),
  reach: round(row.reach),
})
const behavior = capability({
  id: 'visitors.behavior',
  own: ['watcher'],
  ...read,
  paged: true,
  title: { de: 'Verhalten je Seite', en: 'Behavior per page' },
  text: {
    de: 'Wie weit Besucher lesen und wo Klicks ins Leere gehen, die dringendsten Seiten zuerst.',
    en: 'How far visitors read and where clicks have no effect, the most urgent pages first.',
  },
  input: BehaviorInput,
  output: Behavior,
  rest: { method: 'GET', path: '/behavior' },
  untrusted: ['items.path'],
  example: { sort: '-views' },
  async run(call, { language, hint, sort = '-hint' }) {
    const { db, actor, site } = call
    const order = sorted(sort)
    const { first, ...found } = await windowed(call, (range) =>
      behaviorPages(db, actor, site.id, {
        ...{ ...range, locale: language, hint, sort: order.by, descending: order.desc },
      }),
    )
    return {
      data: {
        items: found.items.map(activityOf),
        hints: gone(first) ? null : first.hints,
        limited: !gone(first) && first.limited,
      },
      ...about(because(first, only.counter), 'items'),
      total: gone(first) ? null : found.total,
      next: found.next,
    }
  },
})
const pageBehavior = capability({
  id: 'visitors.behavior_page',
  own: ['watcher'],
  ...read,
  title: { de: 'Verhalten auf einer Seite', en: 'Behavior on one page' },
  text: {
    de: 'Erreichte Tiefe, angeklickte Stellen und Klicks ohne Wirkung einer Seite.',
    en: 'Depth reached, places clicked and clicks without effect of one page.',
  },
  input: BehaviorPageInput,
  output: BehaviorPage,
  rest: { method: 'GET', path: '/behavior/pages/by-url' },
  untrusted: ['activity.path', 'links', 'dead', 'rage', 'cells'],
  example: { url: '/rosen' },
  async run({ db, actor, site }, { language, url }) {
    const read = await behaviorPage(db, actor, site.id, { url, locale: language })
    const found = because(read, only.counter)
    const none = { activity: null, depth: null, links: [], cells: [], dead: [], rage: [] }
    if (gone(found)) return { data: none, ...about(found, 'activity', 'depth', 'links') }
    const { source, activity, depth, links, cells, dead, rage } = found
    return {
      data: {
        ...{ activity: activityOf(activity), depth },
        ...{ links, cells, dead, rage },
      },
      ...about({ source }),
    }
  },
})
const visitorTool = tool(
  {
    name: 'visitors',
    title: { de: 'Besucher', en: 'Visitors' },
    text: {
      de: 'Besucher und Besuche der Website aus der verbundenen Quelle. summary für Summen, Vergleich und Verlauf, breakdown mit by für Kanäle, verweisende Websites, Seiten, Länder oder Geräte, dazu Ereignisse, Besuche aus KI-Diensten, Abschlüsse, Umsatz, Suche auf der Website, Web Vitals und die Quelle. goals zeigt, wie Kanäle zu Zielen führen, goal_pages die Einstiegsseiten, goal_events, was als Ziel zählt. live: wie viele Menschen gerade da sind und was sie sehen. behavior: wie weit Besucher in den letzten 30 Tagen lesen und wo sie vergeblich klicken, die dringendsten Seiten mit Rat, behavior_page eine Seite genau. Das misst nur der eigene Zähler. Nur Summen, keine einzelnen Personen. Kostet nichts. Fehlt ein Zeitraum (not_measured), holt ihn visitors_sync.',
      en: 'Visitors and visits of the website from the connected source. summary for totals, comparison and course, breakdown with by for channels, referring websites, pages, countries or devices, also events, visits from AI services, conversions, revenue, search on the website, web vitals and the source. goals shows how channels lead to goals, goal_pages the first pages, goal_events what counts as a goal. live: how many people are there right now and what they see. behavior: how far visitors read in the last 30 days and where they click in vain, the most urgent pages with advice, behavior_page one page in detail. Only the own counter measures that. Only sums, no single persons. Costs nothing. If a period is missing (not_measured), visitors_sync reads it.',
    },
  },
  {
    view: {
      ...{ summary, breakdown, page: onePage, events, ai, conversions, ecommerce: shop },
      ...{ site_search: siteSearch, web_vitals: vitals, web_vital_pages: vitalPages },
      ...{ live, behavior, behavior_page: pageBehavior, sources, properties },
      ...goalViews,
    },
  },
)

// Reading, connecting and disconnecting
const run = { right: 'run', additive: true } as const
const refresh = capability({
  id: 'visitors.sync',
  ...run,
  title: { de: 'Besucherzahlen abrufen', en: 'Read visitor numbers' },
  text: {
    de: 'Holt die neuesten Tage und auf Wunsch einen ganzen Zeitraum.',
    en: 'Reads the newest days and, if asked, a whole period.',
  },
  input: VisitorSync,
  output: Synced,
  rest: { method: 'POST', path: '/visitor-sources/{sourceId}/runs' },
  example: { sourceId: sample.source },
  async run({ db, actor, site }, { sourceId, period }) {
    const choice = { feature, id: sourceId, ...(period && { span: lastOf(period) }) }
    const found = await syncSource(db, actor, site.id, choice)
    return { data: synced(found), asOf: found.fetchedAt, link: paths.visitors }
  },
})
async function sourceOf(call: Call, id?: string) {
  const { source } = await connected(call)
  if (!source || (id && source.id !== id)) throw new Fault('not_found')
  return source
}
const verify = capability({
  id: 'visitors.verify',
  ...run,
  title: { de: 'Zählcode prüfen', en: 'Check the counting code' },
  text: {
    de: 'Ruft die Startseite auf und prüft, ob der Zählcode genau einmal eingebaut ist.',
    en: 'Opens the homepage and checks whether the counting code stands there exactly once.',
  },
  input: SourceInput,
  output: Verified,
  rest: { method: 'POST', path: '/visitor-sources/{sourceId}/verify' },
  example: { sourceId: sample.source },
  async run(call, { sourceId }) {
    const { db, actor, site } = call
    const { id } = await sourceOf(call, sourceId)
    const { checkedAt, status } = await measurementOf(db).sources.verify(actor, site.id, { feature, id })
    return { data: { at: instant(checkedAt), status }, asOf: checkedAt, link: paths.visitors }
  },
})
const readVitals = capability({
  id: 'visitors.vitals_sync',
  ...run,
  title: { de: 'Web Vitals einer Seite abrufen', en: 'Read web vitals of one page' },
  text: {
    de: 'Fragt die Quelle nach den Web Vitals einer einzelnen Seite.',
    en: 'Asks the source for the web vitals of a single page.',
  },
  input: VitalsRun,
  output: VitalsRead,
  rest: { method: 'POST', path: '/web-vitals/runs' },
  example: { url: '/rosen' },
  async run(call, { url }) {
    const { db, actor, site } = call
    const place = placeOf(url, site.domain)
    if (!place || place.host || place.paths[0] === undefined) throw wrong('url', 'other_website')
    if (!VitalPageQuery.shape.page.safeParse(place.paths[0]).success) throw wrong('url', 'invalid_value')
    const { id, fetchedAt } = await sourceOf(call)
    if (!fetchedAt)
      return {
        data: { issue: null, metrics: [] },
        ...{ missing: [{ fields: ['metrics'], reason: 'not_measured' as const }], link: paths.visitors },
      }
    const query = { id, fetchedAt, page: place.paths[0] }
    const found = await measurementOf(db).sources.pageVitals(actor, site.id, query)
    const values = found.ok ? found.vitals : null
    return {
      data: {
        issue: found.ok ? null : found.issue,
        metrics: values
          ? VitalMetric.options.map((metric) => {
              const p75 = values[metric] ?? null
              return { metric, p75, rating: p75 === null ? null : rateVital(metric, p75) }
            })
          : [],
      },
      source: 'analytics',
      link: paths.visitors,
      ...(found.ok &&
        !values && {
          missing: [{ fields: ['metrics'], reason: 'not_delivered' as const }],
        }),
    }
  },
})
const syncTool = tool(
  {
    name: 'visitors_sync',
    title: { de: 'Besucherzahlen abrufen', en: 'Read visitor numbers' },
    text: {
      de: 'refresh holt neue Werte aus der verbundenen Quelle, mit period auch einen längeren Zeitraum. verify prüft, ob der Zählcode eingebaut ist. vitals holt die Web Vitals einer Seite. Kostet nichts und ist fertig, wenn die Antwort kommt. issue nennt den Grund, wenn die Quelle nichts lieferte.',
      en: 'refresh reads new values from the connected source, with period also a longer period. verify checks whether the counting code is in place. vitals reads the web vitals of one page. Costs nothing and is done when the answer arrives. issue names the reason if the source delivered nothing.',
    },
  },
  { action: { refresh, verify, vitals: readVitals } },
)
const connect = capability({
  id: 'visitors.connect_link',
  right: 'write',
  idempotent: true,
  additive: true,
  title: { de: 'Link zum Verbinden', en: 'Link to connect' },
  text: {
    de: 'Adresse, unter der eine Person eine Besucherquelle verbindet.',
    en: 'Address where a person connects a source of visitor numbers.',
  },
  input: ConnectInput,
  output: ConnectLink,
  rest: { method: 'POST', path: '/visitor-sources/connect-link' },
  example: {},
  run: (call) => Promise.resolve(connectLink(call, paths.visitors)),
})
const change = capability({
  id: 'visitors.change',
  right: 'write',
  idempotent: true,
  title: { de: 'Quelle ändern', en: 'Change the source' },
  text: {
    de: 'Wählt eine andere Google-Analytics-Property oder schaltet den täglichen Abruf.',
    en: 'Chooses another Google Analytics property or switches the daily read.',
  },
  input: VisitorSourceChange,
  output: Sources,
  rest: { method: 'PATCH', path: '/visitor-sources/{sourceId}' },
  untrusted: ['items.name', 'items.target'],
  example: { sourceId: sample.source, dailyFetch: false },
  async run(call, { sourceId, ...edit }) {
    const choice = { feature, id: sourceId }
    const wanted = { provider: 'ga4' as const, ...sourceEdit(edit) }
    accepted(await editSource(call.db, call.actor, call.site.id, choice, wanted))
    return state(call)
  },
})
const saveTool = tool(
  {
    name: 'visitor_source_save',
    title: { de: 'Besucherquelle einrichten', en: 'Set up the source of visitors' },
    text: {
      de: 'connect liefert den Link, unter dem eine Person den eigenen Zähler, Google Analytics oder einen anderen Anbieter verbindet. change wählt eine Property aus visitors view properties oder schaltet den täglichen Abruf. goals legt fest, welche Ereignisse hier als Ziel zählen und wie sie heißen, danach holt visitors_sync die Zahlen neu. Schlüssel nimmt nur die App an. Kostet nichts.',
      en: 'connect returns the link where a person connects the own counter, Google Analytics or another provider. change chooses a property from visitors view properties or switches the daily read. goals chooses which events count as goals here and what they are called, visitors_sync then reads the figures again. Only the app accepts keys. Costs nothing.',
    },
  },
  { action: { connect, change, ...goalActions } },
)
const disconnect = capability({
  id: 'visitors.disconnect',
  right: 'delete',
  title: { de: 'Besucherquelle trennen', en: 'Disconnect the source of visitors' },
  text: {
    de: 'Trennt die Quelle. Gespeicherte Werte gehen verloren.',
    en: 'Disconnects the source. Stored values are lost.',
  },
  input: SourceInput,
  output: Disconnected,
  rest: { method: 'DELETE', path: '/visitor-sources/{sourceId}' },
  example: { sourceId: sample.source },
  async run({ db, actor, site }, { sourceId }) {
    await dropSource(db, actor, site.id, { feature, id: sourceId })
    return { data: { disconnected: true as const }, link: paths.visitors }
  },
})
const disconnectTool = tool(
  {
    name: 'visitor_source_disconnect',
    title: { de: 'Besucherquelle trennen', en: 'Disconnect the source of visitors' },
    text: {
      de: 'Trennt die Quelle der Besucherzahlen. Gespeicherte Berichte und Daten des eigenen Zählers gehen endgültig verloren, der Papierkorb hilft nicht. Neu verbinden kann nur eine Person in der App. Frage vorher nach.',
      en: 'Disconnects the source of visitor numbers. Stored reports and data of the own counter are lost for good, the trash does not help. Only a person can connect again in the app. Ask before.',
    },
  },
  disconnect,
)
const file = capability({
  id: 'visitors.export',
  ...read,
  title: { de: 'Besucher als Datei', en: 'Visitors as a file' },
  text: {
    de: 'Aufteilungen, Tage oder das Verhalten als CSV, Excel oder JSON.',
    en: 'Parts, days or behavior as CSV, Excel or JSON.',
  },
  input: VisitorExportInput,
  output: FileReady,
  rest: { method: 'GET', path: base + '/export' },
  example: { type: 'days' },
  run(call, { type = 'breakdown', by, format, period }) {
    if (by && type !== 'breakdown') throw wrong('by', 'only_for_breakdown')
    const last = { last: lastOf(period) }
    if (type === 'behavior') return measurementFile(call, 'behavior.pages', format)
    if (type === 'days') return measurementFile(call, 'visitors.days', format, last)
    return measurementFile(call, 'visitors.breakdown', format, { ...last, by: by ?? 'page' })
  },
})

export const visitors = removingLast(
  area(
    'visitors',
    { de: 'Besucher und Verhalten', en: 'Visitors and behavior' },
    {
      tools: [visitorTool, syncTool, saveTool, disconnectTool],
      rest: [series, file],
    },
  ),
)
