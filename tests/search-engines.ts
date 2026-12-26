import type { Transport } from '@crawlfoundry/core/providers'
import { bingWorld } from './bing.ts'
import { googleFixture } from './google.ts'

// One website at Google and at Bing with the same queries and pages, by day and by week.
const site = 'https://garten.example'
type Figure = { clicks: number; change: number; position: number; rate: number }
type Topic = { query: string; path: string; google?: Figure; bing?: Figure }
const at = (clicks: number, change: number, position: number, rate = 6): Figure => ({
  ...{ clicks, change, position, rate },
})
const topic = (query: string, path: string, google?: Figure, bing?: Figure): Topic => ({
  ...{ query, path: '/ratgeber/' + path },
  ...(google && { google }),
  ...(bing && { bing }),
})
const topics = [
  topic('hochbeet bepflanzen', 'hochbeete', at(612, -8, 4.2, 9), at(96, 35, 2.1, 12)),
  topic('hochbeet lärche', 'hochbeete-laerche', at(436, 17, 3.1, 11.6), at(118, 31, 3.4, 9)),
  topic('rosen schneiden herbst', 'rosen-schneiden', at(306, -12, 7.8), at(84, 40, 3, 12)),
  topic('pflanzkübel frostsicher', 'pflanzkuebel', at(214, -2, 2.3, 15), at(22, -12, 9.6, 3)),
  topic('balkon bepflanzen winter', 'balkon-winter', at(170, 34, 5.2, 7.6), at(41, 46, 4.8)),
  topic('rasenkante metall', 'rasenkanten', at(136, -5, 8.9, 5), at(12, -14, 12.4, 2)),
  topic('kompost anlegen', 'kompost', at(126, 2, 4.4, 8.7), at(36, 9, 5.1)),
  topic('winterschutz oleander', 'oleander', at(74, 38, 6.1, 6.7)),
  topic('gartenhaus streichen', 'gartenhaus', at(44, 35, 13.6, 3.7), at(57, 84, 4.1, 8)),
  topic('hochbeet bausatz lärche', 'bausatz', undefined, at(19, 111, 6.2, 5)),
  topic('teich winterfest machen', 'teich', at(39, 11, 9.2, 4), at(8, 14, 9.9, 3)),
  topic('hecke schneiden zeitpunkt', 'hecke', at(31, -6, 15.4, 2), at(9, 20, 21.5, 2)),
]
// Queries neither names, counted in the totals only.
const unnamed = topic('', '', at(820, 14, 11.3, 3), at(60, 21, 9.4, 3))

const day = 86_400_000
const iso = (date: number) => new Date(date).toISOString().slice(0, 10)
const start = (date: string) => Date.parse(date + 'T00:00:00Z')
// A calm rhythm with quieter weekends, the same every time.
const week = [0.86, 1.08, 1.12, 1.06, 1.04, 0.98, 0.86]
const wave = (date: number) =>
  (week[new Date(date).getUTCDay()] ?? 1) * (1 + 0.06 * Math.sin(date / day / 5))
type Sum = { clicks: number; impressions: number; places: number }
// The newest days carry the named clicks, everything before them the earlier level.
function add(
  sum: Sum,
  { clicks, change, position, rate }: Figure,
  date: number,
  since: number,
  days: number,
  part = 1,
) {
  const recent = date > since
  const now = ((recent ? clicks : clicks / (1 + change / 100)) / days) * wave(date) * part
  const seen = (100 * now) / rate
  sum.clicks += now
  sum.impressions += seen
  sum.places += seen * Math.max(1, position + (recent ? 0 : change / 40))
}
const total = (sum: Sum) => ({
  ...{ clicks: Math.round(sum.clicks), impressions: Math.round(sum.impressions) },
  position: Math.round((10 * sum.places) / sum.impressions) / 10,
})
const nothing = (): Sum => ({ clicks: 0, impressions: 0, places: 0 })

const parts: Record<string, [string, number][]> = {
  device: [
    ['MOBILE', 0.63],
    ['DESKTOP', 0.33],
    ['TABLET', 0.04],
  ],
  country: [
    ['deu', 0.82],
    ['aut', 0.1],
    ['che', 0.06],
    ['nld', 0.02],
  ],
}
type Asked = {
  startDate: string
  endDate: string
  type: string
  dimensions?: string[]
  dimensionFilterGroups?: { filters: { dimension: string; operator: string; expression: string }[] }[]
}

export function searchEngines(today: string) {
  const google = googleFixture()
  const bing = bingWorld()
  bing.accounts.set('own', [{ Url: site + '/', IsVerified: true }])
  const newest = start(today) - 2 * day

  function rows({ startDate, endDate, type, dimensions = [], dimensionFilterGroups = [] }: Asked) {
    if (type !== 'web' || dimensions.includes('searchAppearance')) return []
    const filters = dimensionFilterGroups.flatMap((group) => group.filters)
    const only = (name: string) =>
      filters.find(({ dimension, operator }) => dimension === name && operator === 'equals')?.expression
    const [query, page] = [only('query'), only('page')]
    const named = topics.filter(
      (row) => (!query || row.query === query) && (!page || site + row.path === page),
    )
    const whole = !query && !page && !dimensions.some((name) => name === 'query' || name === 'page')
    const found = new Map<string, { keys: string[]; sum: Sum }>()
    const last = Math.min(newest, start(endDate))
    for (let date = start(startDate); date <= last; date += day)
      for (const row of whole ? [...named, unnamed] : named) {
        if (!row.google) continue
        const split = dimensions.flatMap((name) => parts[name] ?? [])
        for (const [label, part] of split.length ? split : [['', 1] as const]) {
          const names: Record<string, string> = {
            ...{ date: iso(date), query: row.query, page: site + row.path },
          }
          const keys = dimensions.map((name) => names[name] ?? label)
          const own = found.get(keys.join('\n')) ?? { keys, sum: nothing() }
          found.set(keys.join('\n'), own)
          add(own.sum, row.google, date, newest - 30 * day, 30, part)
        }
      }
    return [...found.values()]
      .map(({ keys, sum }) => ({ keys, ...total(sum) }))
      .filter(({ impressions }) => impressions > 0)
      .map((row) => ({ ...row, ctr: row.clicks / row.impressions }))
      .sort((a, b) => (dimensions[0] === 'date' ? 0 : b.clicks - a.clicks))
  }

  // Bing counts clicks by day, queries and pages by week.
  const stamp = (date: number) => `/Date(${date + 7 * 3_600_000}-0700)/`
  const weeks = Array.from({ length: 26 }, (_, i) => start(today) - 7 * day * (i + 1))
  const recent = start(today) - 28 * day - 1
  const weekly = (name: (row: Topic) => string) =>
    weeks.flatMap((first) =>
      topics.flatMap((row) => {
        if (!row.bing) return []
        const sum = nothing()
        for (let i = 0; i < 7; i++) add(sum, row.bing, first + i * day, recent, 28)
        const { clicks, impressions, position } = total(sum)
        return [
          {
            ...{ Query: name(row), Date: stamp(first), Clicks: clicks, Impressions: impressions },
            ...{ AvgClickPosition: position, AvgImpressionPosition: position },
          },
        ]
      }),
    )
  const days = Array.from({ length: 26 * 7 }, (_, i) => newest - day * (26 * 7 - 1 - i))
  bing.answers.GetQueryStats = weekly(({ query }) => query)
  bing.answers.GetPageStats = weekly(({ path }) => site + path)
  bing.answers.GetRankAndTrafficStats = days.map((date) => {
    const sum = nothing()
    for (const row of [...topics, unnamed]) if (row.bing) add(sum, row.bing, date, recent, 28)
    const { clicks, impressions } = total(sum)
    return { Date: stamp(date), Clicks: clicks, Impressions: impressions }
  })
  bing.answers.GetCrawlStats = days.map((date, i) => ({
    ...{ Date: stamp(date), InIndex: 330 + Math.floor(i * 0.45), InLinks: 1520 + Math.floor(i * 1.93) },
    ...{ CrawledPages: 140, CrawlErrors: i < 150 ? 10 : 6, BlockedByRobotsTxt: 23 },
    ...{ Code2xx: 130, ContainsMalware: 0 },
  }))

  const send: Transport = (request) => {
    const { hostname, pathname } = new URL(request.url)
    if (hostname.endsWith('.bing.com')) return bing.send(request)
    if (pathname.endsWith('/searchAnalytics/query'))
      return Promise.resolve(JSON.stringify({ rows: rows(JSON.parse(request.body ?? '{}') as Asked) }))
    if (!google.providers.externalSend) throw new Error('No Search Console')
    return google.providers.externalSend(request)
  }
  return { google, bing, send }
}
