import type { Sample } from '../displays.ts'
import { frame } from './purchase.ts'

const at = '2026-12-20T05:30:00.000Z'
const site = 'laufschuhe-profi.example'
const link = 'https://app.example/o/nordlicht/w/laufschuhe-profi/research'
const answered = (data: object, more?: object) => ({
  ...{ ...frame, data, asOf: at, source: 'crawl', link },
  ...more,
})
const place = { market: 'DE', language: 'de', device: 'mobile', location: null }
const id = (end: string) => `a0000000-0000-4000-8000-0000000000${end}`
export const benchmarkId = id('e1')
export const lookupId = id('d1')
const own = `https://${site}/damen/laufschuhe`
const started = {
  ...{ benchmarkId, state: 'running', phrase: 'laufschuhe damen', ...place, lookupId, keywordId: null },
  ...{ measuredAt: at, startedAt: at, finishedAt: null, url: own, position: 7, done: 4, total: 10 },
}
const heads = [
  'Laufschuhe für Damen',
  'Welcher Laufschuh passt zu welchem Fuß?',
  'Dämpfung und Sprengung',
  'Neutral oder mit Stütze',
  'Häufige Fragen',
]
const page = (
  [position, host, path]: [number | null, string, string],
  [words, headings, internalLinks, externalLinks, authority]: (number | null)[],
  title: string | null,
  [kind, sign, missingTopics]: [string | null, string | null, number | null],
  more?: object,
) => ({
  ...{ position, url: `https://${host}${path}`, host, state: 'read', reason: null, title },
  ...{ kind, sign, missingTopics },
  ...{ words, headings, internalLinks, externalLinks, authority },
  ...more,
})
const unread = (position: number, host: string, reason: string) =>
  page([position, host, '/'], [null, null, null, null, 61], null, [null, null, null], {
    ...{ state: 'unreachable', reason },
  })
const mine = page([7, site, '/damen/laufschuhe'], [640, 6, 48, 2, 33], 'Laufschuhe für Damen kaufen', [
  'offer',
  'cart_button',
  7,
])
const pages = [
  page(
    [1, 'laufmagazin.example', '/test/damen'],
    [2850, 24, 96, 8, 72],
    'Laufschuhe für Damen im Test',
    ['guide', 'article_data', 0],
  ),
  page(
    [2, 'sporthaus.example', '/laufen/damen'],
    [1240, 11, 182, 1, 68],
    'Damen Laufschuhe online kaufen',
    ['offer', 'product_data', 3],
  ),
  page(
    [3, 'runners.example', '/beratung'],
    [3410, 31, 64, 12, 57],
    'Der richtige Laufschuh für Frauen',
    ['guide', 'path_words', 0],
  ),
  unread(4, 'marktplatz.example', 'robots'),
  page([5, 'laufblog.example', '/schuhe'], [1980, 18, 41, 9, 28], 'Meine zehn liebsten Laufschuhe', [
    'guide',
    'article_data',
    2,
  ]),
  page([6, 'schuhwelt.example', '/damen'], [890, 9, 154, 0, 49], 'Laufschuhe Damen', [
    'offer',
    'price_list',
    5,
  ]),
  page([8, 'fitness.example', '/laufen'], [2120, 19, 73, 6, 55], 'Laufschuhe für Einsteigerinnen', [
    'other',
    'mixed',
    1,
  ]),
  unread(9, 'preise.example', 'status'),
  page([10, 'verein.example', '/tipps'], [1560, 14, 22, 5, 19], 'Tipps vom Lauftreff', [
    'guide',
    'path_words',
    2,
  ]),
]
const measure = (
  name: string,
  own: number | null,
  median: number | null,
  [lowest, highest]: (number | null)[],
) => ({
  ...{ measure: name, own, median, lowest, highest },
  gap: own === null || median === null ? null : Math.max(0, median - own),
})
const topic = (word: string, pages: number) => ({ word, pages })
const topics = [
  topic('pronation', 6),
  topic('dämpfung', 6),
  topic('sprengung', 5),
  topic('laufanalyse', 5),
  topic('wettkampf', 4),
  topic('zwischensohle', 4),
  topic('einlagen', 4),
]
const read = pages.flatMap(({ state, position }) => (state === 'read' && position ? [position] : []))
const coverage = (own: boolean | null) =>
  topics.map(({ word, pages: count }) => ({ word, own, positions: read.slice(0, count) }))
export const compared = {
  ...{ ...started, state: 'complete', finishedAt: at, done: 10 },
  ...{ own: mine, pages, compared: 7, basis: 'all', basisReason: 'too_few' },
  kinds: [
    { kind: 'guide', pages: 4 },
    { kind: 'offer', pages: 2 },
    { kind: 'other', pages: 1 },
  ],
  measures: [
    measure('words', 640, 1980, [890, 3410]),
    measure('headings', 6, 18, [9, 31]),
    measure('internalLinks', 48, 73, [22, 182]),
    measure('externalLinks', 2, 6, [0, 12]),
    measure('authority', 33, 57, [19, 72]),
  ],
  topics,
  coverage: coverage(false),
}
const outline = heads.map((text, index) => ({ level: index === 0 ? 1 : index % 3 ? 2 : 3, text }))
export const outlined = {
  ...compared,
  own: { ...mine, outline: outline.slice(0, 3) },
  pages: pages.map((entry) => ({ ...entry, outline: entry.state === 'read' ? outline : [] })),
}
const result = (position: number, host: string, path: string, title: string | null) => ({
  ...{ position, url: `https://${host}${path}`, host, title, own: host === site },
})
const hits = [
  ...pages.map(({ position, host, title }) => result(position ?? 0, host, '/laufschuhe/damen', title)),
  result(7, site, '/damen/laufschuhe', 'Laufschuhe für Damen kaufen'),
].sort((a, b) => a.position - b.position)
const texts = {
  questions: ['Welche Laufschuhe sind gut für Damen?', 'Wie lange hält ein Laufschuh?'],
  related: ['laufschuhe damen test', 'laufschuhe damen wasserdicht', 'laufschuhe damen sale'],
}
const parts = ['ai_overview', 'people_also_ask', 'popular_products', 'images', 'math_solver']
export const looked = {
  ...{ lookupId, phrase: 'laufschuhe damen', keywordId: null, ...place, measuredAt: at },
  ...{ position: 7, url: own, depth: 10, types: parts, results: hits, unknown: null, ...texts },
}
const keywordId = id('a1')
const move = (host: string, position: number | null, previous: number | null) => ({
  ...{ url: `https://${host}/laufschuhe`, host, own: host === site, position, previous },
})
const saved = (phrase: string, position: number | null, more?: object) => ({
  ...{
    phrase,
    position,
    url: position ? own : null,
    depth: 10,
    types: parts,
    measuredAt: at,
    ...more,
  },
})
const run = { period: { from: '2026-06-01', to: '2026-12-20', compare: null, interval: 'month' } }
const span = [9, 8, null, 8, 7, 6, 7]

// Answers to the calls of the buttons.
export const answers = ({ view, outline, fresh, lookupId: page }: Record<string, unknown>) => {
  const { laeuft, vergleich, gliederung, aenderungen, verlauf, treffer } = cases
  if (view === 'changes') return aenderungen?.answered ?? {}
  if (view === 'history') return verlauf?.answered ?? {}
  if (view === 'lookup') return treffer?.answered ?? {}
  if (fresh || (page && view === undefined)) return laeuft?.answered ?? {}
  return (outline ? gliederung : vergleich)?.answered ?? {}
}
export const cases: Record<string, Sample> = {
  vergleich: {
    ...{ tool: 'serp_get', input: { view: 'benchmark', benchmarkId } },
    answered: answered(compared, { source: 'mixed', coverage: { known: 10, total: 10 } }),
  },
  // Before a page of its own exists. No missing topics, since nothing is there to miss them.
  ohneSeite: {
    ...{ tool: 'serp_get', input: { view: 'benchmark', benchmarkId } },
    answered: answered(
      {
        ...{
          ...compared,
          url: null,
          position: null,
          own: null,
          basisReason: null,
          coverage: coverage(null),
        },
        pages: pages.map((entry) => ({ ...entry, missingTopics: null })),
        measures: compared.measures.map((entry) => ({ ...entry, own: null, gap: null })),
      },
      { source: 'mixed', coverage: { known: 10, total: 10 } },
    ),
  },
  gliederung: {
    ...{ tool: 'serp_get', input: { view: 'benchmark', benchmarkId, outline: true } },
    answered: answered({ ...outlined, topics: [] }, { source: 'mixed' }),
  },
  laeuft: { tool: 'serp_benchmark', input: { lookupId }, answered: answered(started) },
  unlesbar: {
    ...{ tool: 'serp_get', input: { view: 'benchmark', benchmarkId } },
    answered: answered({
      ...{ ...compared, state: 'stopped', done: 6, topics: [], coverage: [], compared: 4 },
      own: page([7, site, '/damen/laufschuhe'], [null, null, null, null, 33], null, [null, null, null], {
        ...{ state: 'unreachable', reason: 'denied' },
      }),
      basisReason: 'kind_unknown',
      measures: [measure('words', null, 1980, [890, 3410]), measure('headings', null, 18, [9, 31])],
    }),
  },
  treffer: {
    ...{ tool: 'serp_get', input: { view: 'lookup', lookupId } },
    answered: answered(looked, { source: 'purchased' }),
  },
  keyword: {
    ...{ tool: 'serp_get', input: { view: 'page', keywordId } },
    answered: answered(
      {
        ...{ keywordId, phrase: 'trailrunning schuhe', measuredAt: at, position: null, url: null },
        ...{ depth: 10, types: [], results: hits.filter(({ own }) => !own), ...texts, related: [] },
        days: ['2026-12-20', '2026-12-13', '2026-12-06'],
      },
      { source: 'purchased' },
    ),
  },
  aenderungen: {
    ...{ tool: 'serp_get', input: { view: 'changes', keywordId } },
    answered: answered({
      ...{
        keywordId,
        phrase: 'laufschuhe damen',
        measuredAt: at,
        previousAt: '2026-12-13T05:30:00.000Z',
      },
      ...{ depth: 10, note: null },
      items: [
        move('laufmagazin.example', 1, 2),
        move(site, 7, 9),
        move('fitness.example', 8, null),
        move('sporthaus.example', 2, 1),
        move('altbekannt.example', null, 8),
      ],
    }),
  },
  verlauf: {
    ...{ tool: 'serp_get', input: { view: 'history', keywordId, period: '12m' } },
    answered: answered(
      {
        ...{ keywordId, phrase: 'laufschuhe damen', stability: 64 },
        hosts: [
          { host: 'laufmagazin.example', own: false, pages: 7, best: 1, position: 1 },
          { host: site, own: true, pages: 6, best: 6, position: 7 },
          { host: 'altbekannt.example', own: false, pages: 5, best: 4, position: null },
        ],
        items: span.map((position, n) => ({
          measuredAt: `2026-${String(12 - n).padStart(2, '0')}-15T05:30:00.000Z`,
          ...{ from: n ? 'archive' : 'measured', position, depth: 10, entered: [], left: [] },
        })),
      },
      { ...run, source: 'purchased' },
    ),
  },
  domains: {
    ...{ tool: 'serp_get', input: { view: 'competitors' } },
    answered: answered({
      ...{ keywords: 120, withPage: 84 },
      items: [
        ['laufmagazin.example', 61, 38, 3.4, 5200],
        [site, 42, 11, 6.8, 1830],
        ['sporthaus.example', 39, 14, 5.9, null],
      ].map(([host, keywords, top3, averagePosition, estimatedVisits]) => ({
        ...{ host, own: host === site, keywords, top3, averagePosition, estimatedVisits },
      })),
    }),
  },
  gespeichert: {
    ...{ tool: 'serp_get', input: { view: 'lookups' } },
    answered: answered({
      items: [
        saved('laufschuhe damen', 7, { lookupId, keywordId: null, unknown: null, ...place }),
        saved('laufanalyse münchen', null, {
          ...{ ...place, lookupId: id('d2'), keywordId, location: 'Munich,Bavaria,Germany' },
          unknown: null,
        }),
      ],
    }),
  },
  seiten: {
    ...{ tool: 'serp_get', input: { view: 'pages', type: 'ai_overview' } },
    answered: answered({
      items: [
        saved('laufschuhe damen', 7, { keywordId, volume: 40_500 }),
        saved('trailrunning schuhe', null, { keywordId: id('a2'), volume: null }),
      ],
    }),
  },
  vergleiche: {
    ...{ tool: 'serp_get', input: { view: 'benchmarks' } },
    answered: answered({
      items: [started, { ...started, ...{ benchmarkId: id('e2'), state: 'complete', done: 10 } }],
    }),
  },
}
