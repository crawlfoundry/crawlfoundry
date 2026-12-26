import { instant, type PeriodName } from '@crawlfoundry/contracts/agent/common'
import type { SearchValue } from '@crawlfoundry/contracts/analytics'
import {
  BingCompare,
  BingCompareInput,
  BingCourseInput,
  BingCourseOutput,
  BingDisconnected,
  BingInput,
  BingLinksInput,
  BingLinksOutput,
  BingPages,
  BingQueries,
  BingRowsInput,
  BingState,
  BingSummary,
  BingSummaryInput,
} from '@crawlfoundry/contracts/agent/bing-api'
import {
  bingWeeks,
  type BingConnection,
  type BingReport,
  type BingRowKind,
} from '@crawlfoundry/contracts/bing'
import { addresses, searchCompare, webmastersOf } from '@crawlfoundry/core'
import { windowed } from './audit-parts.ts'
import { wrong } from './execute.ts'
import { lastOf } from './measured-parts.ts'
import { capability, tool, type Call } from './registry.ts'

type BingLook = NonNullable<BingReport['index']>['now']

// The own website at Bing. Every answer names Bing as its source, so no value passes for a
// figure of Google or for search volume.
const base = '/search-console/bing'
const link = addresses.sitePaths.connections
const source = 'bing' as const
const service = ({ db }: Pick<Call<'site'>, 'db'>) => webmastersOf(db).bing
function stateOf({ configured, connection }: BingConnection) {
  const time = (at: number | null | undefined) => (at ? instant(at) : null)
  return {
    state: !configured
      ? ('not_set_up' as const)
      : !connection
        ? ('not_connected' as const)
        : connection.signedIn && connection.failure !== 'access'
          ? ('connected' as const)
          : ('sign_in' as const),
    ...{ address: connection?.address ?? null, issue: connection?.failure ?? null },
    ...{ fetchedAt: time(connection?.fetchedAt), from: connection?.from ?? null },
    to: connection?.to ?? null,
  }
}
// Without a valid sign-in nothing new arrives, even where older values are still there.
function gaps(found: BingConnection, fields: string[]) {
  const connected = stateOf(found).state === 'connected'
  if (connected && found.connection?.fetchedAt) return []
  return [{ fields, reason: connected ? ('not_measured' as const) : ('not_connected' as const) }]
}
const share = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : null)

const tenth = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10)
const figures = ({ clicks, impressions, position }: SearchValue) => ({
  ...{ clicks, impressions, ctr: share(clicks, impressions), position: tenth(position) },
})
const look = ({ day, pages, links, crawled, errors, blocked }: BingLook) => ({
  ...{ date: day, pages, links },
  ...{ crawledPages: crawled, crawlErrors: errors, blockedByRobots: blocked },
})

const summary = capability({
  id: 'search_console.bing',
  right: 'read',
  title: { de: 'Bing: Klicks, Index und Verbindung', en: 'Bing: clicks, index and connection' },
  text: {
    de: 'Klicks und Impressionen der eigenen Website bei Bing mit dem gleich langen Zeitraum davor, dazu die Seiten im Index von Bing, bekannte Links und Fehler beim Crawlen.',
    en: 'Clicks and impressions of the own website at Bing with the equally long period before, plus the pages in the index of Bing, known links and crawl errors.',
  },
  input: BingSummaryInput,
  output: BingSummary,
  rest: { method: 'GET', path: base },
  example: {},
  async run(call, { period = '1m', series }) {
    const { actor, site } = call
    const found = await service(call).read(actor, site.id)
    const { course, index } = await service(call).summary(actor, site.id, bingWeeks[period])
    return {
      data: {
        connection: stateOf(found),
        figures: course && figures(course.current.values),
        before: course?.previous ? figures(course.previous.values) : null,
        series: series
          ? (course?.current.days.map(({ date, clicks, impressions }) => ({
              ...{ date, clicks, impressions },
            })) ?? [])
          : null,
        index: index && look(index.now),
        indexBefore: index?.before ? look(index.before) : null,
      },
      ...(course
        ? { period: { period: course.current.period, compare: course.previous?.period ?? null } }
        : {}),
      asOf: found.connection?.fetchedAt,
      missing: gaps(found, ['figures', 'index']),
      ...{ source, link },
    }
  },
})

const place = (after: string | null) => {
  if (after === null) return 0
  if (!/^\d{1,6}$/.test(after)) throw wrong('cursor', 'invalid_value')
  return Number(after)
}
async function rowsOf(
  call: Call<'site'>,
  kind: BingRowKind,
  { period = '1m', search }: { period?: PeriodName | undefined; search?: string | undefined },
) {
  const { actor, site, page } = call
  const skip = place(page.after)
  const found = await service(call).read(actor, site.id)
  const { items, total, from, to, compared } = await service(call).rows(
    ...([actor, site.id, kind, bingWeeks[period]] as const),
    { search, skip, size: page.limit },
  )
  return {
    rows: items.map(({ name, clicksBefore, impressionsBefore, ...row }) => ({
      name,
      figures: {
        ...{ ...row, ctr: share(row.clicks, row.impressions) },
        clicksBefore: compared ? clicksBefore : null,
        impressionsBefore: compared ? impressionsBefore : null,
      },
    })),
    answer: {
      ...{ total, next: skip + items.length < total ? String(skip + items.length) : null },
      ...(from && to ? { period: { period: { from, to } } } : {}),
      ...{ asOf: found.connection?.fetchedAt, missing: gaps(found, ['items']), source, link },
    },
  }
}
const queries = capability({
  id: 'search_console.bing_queries',
  right: 'read',
  paged: true,
  title: { de: 'Bing: Suchanfragen', en: 'Bing: search queries' },
  text: {
    de: 'Suchanfragen, bei denen die Website in Bing erschien, die meisten Klicks zuerst. Impressionen sind Einblendungen bei Bing, kein Suchvolumen.',
    en: 'Search queries for which the website appeared in Bing, most clicks first. Impressions were counted at Bing and are no search volume.',
  },
  input: BingRowsInput,
  output: BingQueries,
  rest: { method: 'GET', path: base + '/queries' },
  untrusted: ['items.query'],
  example: { period: '3m' },
  async run(call, input) {
    const { rows, answer } = await rowsOf(call, 'query', input)
    return {
      data: { items: rows.map(({ name, figures }) => ({ query: name, ...figures })) },
      ...answer,
    }
  },
})
const pages = capability({
  id: 'search_console.bing_pages',
  right: 'read',
  paged: true,
  title: { de: 'Bing: Seiten', en: 'Bing: pages' },
  text: {
    de: 'Seiten der Website, die in Bing erschienen, die meisten Klicks zuerst.',
    en: 'Pages of the website that appeared in Bing, most clicks first.',
  },
  input: BingRowsInput,
  output: BingPages,
  rest: { method: 'GET', path: base + '/pages' },
  untrusted: ['items.page'],
  example: {},
  async run(call, input) {
    const { rows, answer } = await rowsOf(call, 'page', input)
    return {
      data: { items: rows.map(({ name, figures }) => ({ page: name, ...figures })) },
      ...answer,
    }
  },
})
const compare = capability({
  id: 'search_console.bing_compare',
  right: 'read',
  paged: true,
  title: { de: 'Google und Bing nebeneinander', en: 'Google and Bing side by side' },
  text: {
    de: 'Dieselben Suchanfragen oder Seiten bei Google und bei Bing mit Klicks, Änderung und Position, die meisten Klicks bei Google zuerst. show zeigt nur, was bei einer der beiden weiter vorn steht oder nur bei Bing vorkommt. Die Zahlen gehören zu zwei Suchmaschinen und werden nie addiert.',
    en: 'The same search queries or pages at Google and at Bing with clicks, change and position, most clicks at Google first. show keeps only what ranks better at one of the two or appears at Bing only. The figures belong to two search engines and are never added up.',
  },
  input: BingCompareInput,
  output: BingCompare,
  rest: { method: 'GET', path: base + '/compare' },
  untrusted: ['items.query', 'items.page'],
  example: { show: 'bing' },
  async run(call, { by = 'query', period = '1m', search, show }) {
    const { db, actor, site } = call
    const found = await service(call).read(actor, site.id)
    const { first, items, total, next } = await windowed(call, (range) =>
      searchCompare(db, actor, site.id, {
        ...{ by, last: lastOf(period), weeks: bingWeeks[period], ...range, search, show },
      }),
    )
    const side = (row: (typeof items)[number]['google']) =>
      row && {
        ...figures(row),
        clicksChange: tenth(row.clicksChange),
      }
    const { counts, googlePeriod, bingPeriod } = first
    return {
      data: {
        ...{ counts, googlePeriod, bingPeriod },
        items: items.map(({ name, google, bing }) => ({
          ...{ query: by === 'query' ? name : null, page: by === 'page' ? name : null },
          ...{ google: side(google), bing: side(bing) },
        })),
      },
      ...{ total, next, asOf: found.connection?.fetchedAt, link },
      missing: [
        ...gaps(found, ['items.bing']),
        ...(googlePeriod ? [] : [{ fields: ['items.google'], reason: 'not_measured' as const }]),
      ],
    }
  },
})
const course = capability({
  id: 'search_console.bing_course',
  right: 'read',
  title: { de: 'Bing: Verlauf je Woche', en: 'Bing: course by week' },
  text: {
    de: 'Klicks, Impressionen und Position bei Bing Woche für Woche, für eine Suchanfrage, eine Seite oder ohne beides für alle Suchanfragen zusammen.',
    en: 'Clicks, impressions and position at Bing week by week, for one search query, one page or without both for all search queries together.',
  },
  input: BingCourseInput,
  output: BingCourseOutput,
  rest: { method: 'GET', path: base + '/course' },
  example: { period: '3m' },
  async run(call, { period = '1m', query, page }) {
    const { actor, site } = call
    const found = await service(call).read(actor, site.id)
    const kind = page === undefined ? 'query' : 'page'
    const weeks = await service(call).course(
      ...([actor, site.id, kind, page ?? query ?? null, bingWeeks[period]] as const),
    )
    return {
      data: { items: weeks.map(({ week, ...row }) => ({ week, ...figures(row) })) },
      asOf: found.connection?.fetchedAt,
      missing: gaps(found, ['items']),
      ...{ source, link },
    }
  },
})
const links = capability({
  id: 'search_console.bing_links',
  right: 'read',
  paged: true,
  title: { de: 'Bing: Links zur Website', en: 'Bing: links to the website' },
  text: {
    de: 'Seiten der Website mit der Zahl der Links, die Bing kennt. from nennt verlinkende Seiten, aber nur für die zehn Seiten mit den meisten Links.',
    en: 'Pages of the website with the number of links Bing knows. from names linking pages, but only for the ten pages with the most links.',
  },
  input: BingLinksInput,
  output: BingLinksOutput,
  rest: { method: 'GET', path: base + '/links' },
  untrusted: ['items.page', 'items.from'],
  example: {},
  async run(call, { search }) {
    const { actor, site, page, channel } = call
    // Linking addresses can be long, and a tool answer has to stay readable.
    const shown = channel === 'mcp' ? 5 : 100
    const skip = place(page.after)
    const found = await service(call).read(actor, site.id)
    const { total, items } = await service(call).links(actor, site.id, {
      ...{ search, skip, size: page.limit },
    })
    return {
      data: {
        items: items.map(({ path, from, ...rest }) => ({
          ...{ page: path, ...rest, from: from.slice(0, shown) },
        })),
      },
      ...{ total, next: skip + items.length < total ? String(skip + items.length) : null },
      ...{ asOf: found.connection?.fetchedAt, missing: gaps(found, ['items']), source, link },
    }
  },
})

export const bingSync = capability({
  id: 'search_console.bing_sync',
  right: 'run',
  additive: true,
  title: { de: 'Bing abrufen', en: 'Read Bing' },
  text: {
    de: 'Holt die neuesten Tage und Wochen aus Bing Webmaster Tools, höchstens einmal je Minute. Kostet nichts.',
    en: 'Reads the newest days and weeks from Bing Webmaster Tools, once a minute at most. Costs nothing.',
  },
  input: BingInput,
  output: BingState,
  rest: { method: 'POST', path: base + '/runs' },
  example: {},
  async run(call) {
    const { actor, site } = call
    const bing = service(call)
    const before = await bing.read(actor, site.id)
    const found = before.configured && before.connection ? await bing.refresh(actor, site.id) : before
    return {
      data: stateOf(found),
      ...{ asOf: found.connection?.fetchedAt, missing: gaps(found, ['fetchedAt']), source, link },
    }
  },
})
export const bingDisconnect = capability({
  id: 'search_console.bing_disconnect',
  right: 'delete',
  idempotent: true,
  title: { de: 'Bing trennen', en: 'Disconnect Bing' },
  text: {
    de: 'Trennt Bing Webmaster Tools und löscht alle gespeicherten Werte von Bing.',
    en: 'Disconnects Bing Webmaster Tools and deletes every stored value of Bing.',
  },
  input: BingInput,
  output: BingDisconnected,
  rest: { method: 'DELETE', path: base },
  example: {},
  async run(call) {
    await service(call).disconnect(call.actor, call.site.id)
    return { data: { disconnected: true as const }, link }
  },
})

export const bingTools = [
  tool(
    {
      name: 'bing_performance',
      title: { de: 'Suche bei Bing', en: 'Search at Bing' },
      text: {
        de: 'Die eigene Website bei Bing aus Bing Webmaster Tools. summary zeigt Klicks, Index und Verbindung, queries Suchanfragen, pages Seiten, compare beide Suchmaschinen nebeneinander, course den Verlauf je Woche, links bekannte Links. Google allein steht in search_performance. Zahlen von Bing nie zu Google zählen und nie als Suchvolumen ausgeben. Neue Werte kommen täglich von selbst. Steht not_connected unter missing, obwohl Werte da sind, ist die Anmeldung abgelaufen und die Werte bleiben auf dem Stand von asOf. Verbinden und neu anmelden kann nur eine Person in der App unter link.',
        en: 'The own website at Bing from Bing Webmaster Tools. summary shows clicks, index and connection, queries search queries, pages pages, compare both search engines side by side, course the weeks, links known links. Google alone is in search_performance. Never add figures of Bing to Google and never present them as search volume. New values arrive daily by themselves. not_connected under missing next to existing values means that the sign-in ended and the values stay as of asOf. Only a person can connect it or sign in again, in the app under link.',
      },
    },
    { view: { summary, queries, pages, compare, course, links } },
  ),
]
