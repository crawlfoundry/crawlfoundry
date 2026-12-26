import type { Sample } from '../displays.ts'
import { frame } from './purchase.ts'

const at = '2026-12-20T05:30:00.000Z'
const site = 'laufschuhe-profi.example'
const head = { domain: site, market: 'de', language: 'de' }
const answered = (data: object, more?: object) => ({
  ...{ ...frame, data, asOf: at, source: 'purchased' },
  link: 'https://app.example/o/nordlicht/w/laufschuhe-profi/domains/laufschuhe-profi.example/history',
  ...more,
})
const months = Array.from({ length: 12 }, (_, n) => `2026-${String(n + 1).padStart(2, '0')}-01`)
const traffic = [8200, 8900, 10400, 11800, 12600, 12900, 13100, 13400, 9700, 10200, 11300, 12480]
const before = [6100, 6500, 7400, 8200, 8900, 9100, 9400, 9900, 9800, 9100, 8600, 8100]
const words = [2110, 2180, 2390, 2520, 2640, 2700, 2730, 2790, 2310, 2360, 2480, 2610]
const period = { from: '2026-01-01', to: '2026-12-20', compare: null, interval: 'month' }
const parts = [
  { part: 'figures', day: '2026-12-20' },
  { part: 'links', day: '2026-12-18' },
]
const history = {
  ...head,
  parts,
  search: months.map((month, n) => ({
    ...{ month, traffic: traffic[n], keywords: words[n], valueUsd: 5400 + n * 200 },
    ...{ top3: 0.06, top10: 0.21, paidTraffic: null },
    ...{ gained: n ? 140 + n * 6 : null, lost: n === 8 ? 612 : n ? 80 + n * 4 : null },
  })),
  links: months.map((day, n) => ({
    ...{ day, linkingDomains: 412 + n * 9 - (n > 8 ? 14 : 0), links: 3100 + n * 60 },
    authority: 31 + Math.floor(n / 4),
  })),
  moves: { unit: 'domains', gained: 148, lost: 63 },
  yearOverYear: months.map((month, n) => ({ month, now: traffic[n], before: before[n] })),
}
const figure = (name: string, value: number | null, change: number | null) => ({
  ...{ name, value, change },
  ...{ from: '2026-11-20', to: '2026-12-20' },
})
const figures = [
  figure('traffic', 12_480, 1180),
  figure('keywords', 2610, 130),
  figure('valueUsd', 7600, 200),
  figure('authority', 33, 0),
  figure('linkingDomains', 497, 9),
  figure('links', 3760, -40),
]
const page = (path: string) => `https://${site}${path}`
const item = (
  phrase: string,
  state: string,
  [from, to]: (number | null)[],
  path: string,
  trafficChange: number,
) => ({
  ...{ phrase, state, before: from, after: to, url: page(path), volume: 2400 },
  trafficChange,
})
const changed = {
  ...head,
  earlier: { day: '2026-11-20', rows: 2480, whole: true },
  later: { day: '2026-12-20', rows: 2610, whole: true },
  proof: 'proven',
  counts: { new: 212, lost: 82, up: 640, down: 418 },
  items: [
    item('laufschuhe breite füße', 'up', [11, 4], '/laufschuhe/breite-fuesse', 410),
    item('laufschuhe test', 'down', [6, 14], '/ratgeber/laufschuhe-test', -320),
    item('laufschuhe überpronation', 'lost', [12, null], '/ratgeber/ueberpronation', -190),
    item('trailrunning schuhe herren', 'new', [null, 8], '/laufschuhe/trail/herren', 160),
    item('laufschuhe damen wasserdicht', 'up', [9, 6], '/laufschuhe/damen', 90),
  ],
}
const summary = {
  ...{ ...head, own: true, figures },
  movements: { new: 212, up: 640, same: 1340, down: 418, lost: 82 },
  chances: {
    ...{ keywords: 486, gain: 3900 },
    top: [
      { phrase: 'laufschuhe herren', position: 7, gain: 840 },
      { phrase: 'laufschuhe test', position: 14, gain: 610 },
      { phrase: 'laufschuhe für breite füße', position: 5, gain: 320 },
    ],
  },
  parts: [
    { part: 'figures', state: 'ready', day: '2026-12-20' },
    { part: 'keywords', state: 'ready', day: '2026-12-20' },
  ],
}
export const cases: Record<string, Sample> = {
  verlauf: {
    tool: 'domains_get',
    input: { view: 'history' },
    answered: answered(history, { period }),
  },
  ueberblick: { tool: 'domains_get', input: {}, answered: answered(summary) },
  uebersicht: {
    tool: 'domains_get',
    input: { view: 'overview', domain: 'schuhwerk-nord.example', period: '3m' },
    answered: answered(
      {
        ...{ ...head, domain: 'schuhwerk-nord.example', parts, figures },
        ...{ bands: { top3: 160, top10: 380, top20: 520, top50: 810, top100: 740 } },
        ...{ movements: summary.movements, intents: [], rivals: [] },
        keywords: [
          { phrase: 'laufschuhe', position: 3, change: 2, volume: 60_500, traffic: 2900 },
          { phrase: 'laufschuhe damen', position: 5, change: -1, volume: 40_500, traffic: 1200 },
          { phrase: 'trailrunning schuhe', position: 2, change: null, volume: 14_800, traffic: 980 },
        ],
        pages: [
          { url: 'https://schuhwerk-nord.example/laufschuhe', keywords: 312, traffic: 4100 },
          { url: 'https://schuhwerk-nord.example/trail', keywords: 140, traffic: 1700 },
        ],
      },
      { period: { ...period, from: '2026-09-21', interval: null } },
    ),
  },
  geaendert: {
    tool: 'domains_history',
    input: { view: 'changes', period: '1m' },
    answered: answered(changed, {
      period: { ...period, from: '2026-11-21', interval: null },
      page: { total: 1352, next: 'seite-nummer-2' },
    }),
  },
  auszug: {
    tool: 'domains_history',
    input: { view: 'changes', period: '1m', state: 'lost' },
    answered: answered({
      ...{ ...changed, proof: 'later_partial', items: [] },
      counts: { new: null, lost: null, up: 640, down: 418 },
      later: { day: '2026-12-20', rows: 1000, whole: false },
    }),
  },
  reihen: {
    tool: 'domains_history',
    input: { view: 'trends', metrics: ['traffic', 'top10', 'lostDomains'] },
    answered: answered(
      {
        ...{ ...head, interval: 'month' },
        trends: [
          { metric: 'traffic', values: traffic },
          { metric: 'top10', values: words.map((value) => Math.round(value / 5)) },
          { metric: 'lostDomains', values: [4, 6, 3, 5, 8, 4, 3, 5, 17, 9, 6, 4] },
        ].map(({ metric, values }) => {
          const points = months.map((day, n) => ({ day, value: values[n] ?? 0 }))
          return {
            ...{ metric, points, first: points[0], last: points.at(-1), change: null },
            ...{ high: Math.max(...values), low: Math.min(...values) },
          }
        }),
      },
      { period },
    ),
  },
  leer: {
    tool: 'domains_get',
    input: { view: 'history', domain: 'neue-domain.example' },
    answered: answered(
      {
        ...{ ...head, domain: 'neue-domain.example', parts: [], search: [], links: [] },
        ...{ moves: null, yearOverYear: [] },
      },
      { period, asOf: null, missing: [{ fields: ['search', 'links'], reason: 'not_measured' }] },
    ),
  },
  text: {
    tool: 'domains_history',
    input: { view: 'snapshots' },
    answered: answered({ items: [] }),
  },
}
export const answers = ({ view, action }: Record<string, unknown>) => {
  if (action) return { ...frame, data: { task: page('/'), number: 61, status: 'created' } }
  const { verlauf, geaendert, reihen } = cases
  return (view === 'changes' ? geaendert : view === 'trends' ? reihen : verlauf)?.answered ?? {}
}
