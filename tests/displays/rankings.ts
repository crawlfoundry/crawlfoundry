import type { Sample } from '../displays.ts'
import { frame } from './purchase.ts'

const id = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const site = 'https://laufschuhe-profi.example'
// A wave without chance, so that every picture of a display is the same.
const wave = (index: number, size: number) => Math.round(Math.sin(index * 1.7) * size * 10) / 10
const days = Array.from({ length: 13 }, (_, week) =>
  new Date(Date.UTC(2026, 8, 25 + week * 7)).toISOString().slice(0, 10),
)
const period = {
  from: '2026-09-25',
  to: '2026-12-24',
  compare: { from: '2026-06-25', to: '2026-09-24' },
  interval: 'week',
}
const range = { period: '3m' }
const answered = (data: object, more?: object) => ({
  ...frame,
  data,
  period,
  asOf: '2026-12-24T05:10:00.000Z',
  source: 'purchased',
  link: 'https://app.example/o/nordlicht/w/laufschuhe-profi/rankings',
  ...more,
})

const figures = (week: number) => {
  const top3 = 6 + Math.round(week / 3)
  const top10 = top3 + 17 + week
  return {
    measured: 118,
    visibility: 14.2 + week * 0.9 + wave(week, 1.4),
    averagePosition: Math.round((31.4 - week * 0.7 + wave(week, 1)) * 10) / 10,
    averageOf: 104,
    top3,
    top10,
    top20: top10 + 26,
    top100: 104,
    notFound: 14,
    estimatedClicks: 1840 + week * 95 + Math.round(wave(week, 60)),
  }
}
const [first, last] = [figures(0), figures(12)]
const none = { up: 0, down: 0, unchanged: 0, new: 0, lost: 0, first: 0 }
const moves = { up: 31, down: 12, unchanged: 58, new: 5, lost: 2, first: 0 }
const mover = (
  n: number,
  phrase: string,
  position: number | string,
  previousPosition: number | string,
  path: string | null,
  volume: number | null,
) => ({
  id: id(n),
  phrase,
  device: 'desktop',
  location: null,
  position,
  previousPosition,
  change:
    typeof position === 'number' && typeof previousPosition === 'number'
      ? previousPosition - position
      : null,
  url: path && site + path,
  volume,
})
const movers = {
  counts: moves,
  up: [
    mover(1, 'laufschuhe mit breiter zehenbox', 3, 14, '/ratgeber/breite-fuesse', 5400),
    mover(2, 'laufanalyse hamburg', 6, 11, '/laufanalyse', 880),
  ],
  down: [
    mover(3, 'laufschuhe damen', 17, 8, '/damen', 49500),
    mover(
      4,
      'laufschuhe für überpronation und breite füße im herbst',
      24,
      21,
      '/ratgeber/ueberpronation?filter=breit',
      320,
    ),
  ],
  new: [mover(5, 'trailrunning einsteiger', 42, '>100', '/trail', 1300)],
  lost: [mover(6, 'laufsocken merino', '>100', 71, null, null)],
}
const row = (entry: ReturnType<typeof mover>, status: string, flags: string[], state = 'measured') => ({
  ...entry,
  market: 'DE',
  language: 'de',
  status,
  flags,
  state,
  measuredAt: '2026-12-24T05:10:00.000Z',
})
const rows = [
  row(movers.up[0]!, 'up', []),
  row(movers.up[1]!, 'up', ['multipleUrls']),
  row(movers.down[0]!, 'down', ['leftTop10', 'urlChanged']),
  row(movers.down[1]!, 'down', []),
  row(movers.new[0]!, 'new', []),
  row(movers.lost[0]!, 'lost', ['leftTop100'], 'unconfirmed'),
]
const own = [14, 13, 14, 12, 9, 8, null, 7, 6, 4, 5, 3, 3]
const history = {
  keyword: {
    id: id(1),
    phrase: 'laufschuhe mit breiter zehenbox',
    market: 'DE',
    language: 'de',
    device: 'desktop',
    location: null,
    targetPage: `${site}/ratgeber/breite-fuesse`,
  },
  interval: 'week',
  points: days.map((day, week) => ({
    day,
    position: own[week] ?? null,
    url: own[week] === null ? null : site + (week < 4 ? '/ratgeber' : '/ratgeber/breite-fuesse'),
  })),
  competitors: [
    { host: 'laufladen-nord.example', chosen: true, positions: days.map((_, week) => 4 + (week % 3)) },
    {
      host: 'schuhvergleich.example',
      chosen: false,
      positions: days.map((_, week) => (week > 9 ? null : 9 + Math.round(wave(week, 2)))),
    },
  ],
  urlChanges: [
    { day: days[4], from: `${site}/ratgeber`, to: `${site}/ratgeber/breite-fuesse` },
    { day: days[1], from: null, to: `${site}/ratgeber` },
  ],
  urls: [],
}

export const cases: Record<string, Sample> = {
  stand: {
    tool: 'rankings_get',
    input: { view: 'summary', ...range },
    answered: answered({
      verdict: 'Visibility rose.',
      keywords: 120,
      current: { ...last, visibilityByVolume: null },
      previous: { ...first, visibilityByVolume: null },
      compared: { ...last, visibilityByVolume: null },
      comparable: 116,
      sinceStart: moves,
      sinceLast: {
        ...{ up: 9, down: 4, unchanged: 93, new: 1, lost: 0, first: 0 },
        comparedWith: '2026-12-17T05:10:00.000Z',
      },
      nearTop10: 26,
      demand: null,
    }),
  },
  leer: {
    tool: 'rankings_get',
    input: { view: 'summary', ...range },
    answered: answered(
      {
        verdict: 'Nothing was measured for this selection yet.',
        keywords: 3,
        ...Object.fromEntries(
          ['current', 'previous'].map((name) => [
            name,
            {
              measured: 0,
              ...Object.fromEntries(
                [...Object.keys(last).slice(1), 'visibilityByVolume'].map((key) => [key, null]),
              ),
            },
          ]),
        ),
        compared: null,
        comparable: 0,
        sinceStart: none,
        sinceLast: { ...none, comparedWith: null },
        nearTop10: null,
        demand: null,
      },
      { missing: [{ fields: ['current'], reason: 'not_measured' }] },
    ),
  },
  verlauf: {
    tool: 'rankings_get',
    input: { view: 'timeline', ...range },
    answered: answered({
      interval: 'week',
      points: days.map((day, week) => ({ day, ...figures(week) })),
    }),
  },
  bewegung: {
    tool: 'rankings_get',
    input: { view: 'movers', ...range },
    answered: answered({ baseline: 'start', ...movers }),
  },
  tage: {
    tool: 'rankings_get',
    input: { view: 'heatmap', ...range },
    answered: answered(
      {
        days: days.slice(-8),
        items: [2, 24, 9, 68].map((start, n) => ({
          id: id(n + 1),
          phrase: rows[n]?.phrase,
          device: 'desktop',
          location: null,
          positions: days
            .slice(-8)
            .map((_, day) =>
              n === 3 && day > 5 ? '>100' : n === 2 && day === 2 ? null : start + (day % (n + 3)),
            ),
          urlChanges: [],
        })),
      },
      { page: { next: null, total: 4 } },
    ),
  },
  seiten: {
    tool: 'rankings_get',
    input: { view: 'groups', by: 'page', ...range },
    answered: answered(
      {
        by: 'page',
        withConflict: 1,
        items: [
          ['/ratgeber/breite-fuesse', 14, 8.4, 3.1, 2100],
          ['/damen', 9, 17.2, -6.5, 640],
          ['/laufanalyse', 6, 6.1, 0, null],
        ].map(([path, keywords, averagePosition, change, traffic]) => ({
          name: site + String(path),
          ...{ keywords, averagePosition, change, traffic, pages: 1, volume: 12000 },
          ...{ top3: 1, top10: 4, top20: 6, top100: 6, notFound: 0, best: null, conflicts: 0 },
          otherPages: [],
        })),
      },
      { page: { next: null, total: 3 } },
    ),
  },
  konkurrenz: {
    tool: 'rankings_get',
    input: { view: 'cannibalization', ...range },
    answered: answered({
      ...{ measured: 118, keywords: 1, pages: 2, switches: 3 },
      items: [
        {
          id: id(2),
          phrase: 'laufanalyse hamburg',
          position: 6,
          urls: [
            { url: `${site}/laufanalyse`, position: 6 },
            { url: `${site}/ratgeber/laufanalyse-im-laden`, position: 13 },
          ],
          switches: [
            { day: days[9], from: `${site}/laufanalyse`, to: `${site}/ratgeber/laufanalyse-im-laden` },
          ],
        },
      ],
    }),
  },
  wettbewerber: {
    tool: 'rankings_get',
    input: { view: 'competitors', ...range },
    answered: answered({
      sample: 118,
      weightedByVolume: false,
      own: {
        host: 'laufschuhe-profi.example',
        ...{ keywords: 104, top3: 10, top10: 39, averagePosition: 23, visibility: 25.6 },
      },
      items: [
        {
          host: 'laufladen-nord.example',
          ...{ keywords: 88, top3: 21, top10: 52, averagePosition: 14.6, visibility: 33.8 },
          label: null,
          chosen: true,
          shared: 80,
        },
        {
          host: 'schuhvergleich.example',
          ...{ keywords: 61, top3: 4, top10: 18, averagePosition: null, visibility: 11.2 },
          label: null,
          chosen: false,
          shared: 47,
        },
      ],
    }),
  },
  vergleich: {
    tool: 'rankings_get',
    input: { view: 'competitor_timeline', ...range },
    answered: answered({
      interval: 'week',
      days,
      websites: [
        ['laufschuhe-profi.example', true, 14],
        ['laufladen-nord.example', false, 33],
        ['schuhvergleich.example', false, 11],
      ].map(([host, own, start]) => ({
        ...{ host, own, chosen: !own },
        visibility: days.map((_, week) =>
          own ? figures(week).visibility : Number(start) + wave(week, 2),
        ),
        ...{ top10: days.map(() => 1), averagePosition: days.map(() => 1) },
      })),
    }),
  },
  text: {
    tool: 'rankings_get',
    input: { view: 'scatter', ...range },
    answered: answered({ plotted: 0, withoutVolume: 0, aggregated: false, items: [] }),
  },
  tabelle: {
    tool: 'rankings_keywords',
    input: { view: 'table', ...range },
    answered: answered(
      { baseline: 'start', flagged: 3, items: rows },
      { page: { next: 'cursor-2-abcdef', total: 120 } },
    ),
  },
  keyword: {
    tool: 'rankings_keywords',
    input: { view: 'history', keywordId: id(1), ...range },
    answered: answered(history),
  },
}
// What the tools answer when the display asks them.
export const answers = ({ view }: Record<string, unknown>) =>
  Object.values(cases).find(({ input }) => input?.view === view)?.answered ?? {}
