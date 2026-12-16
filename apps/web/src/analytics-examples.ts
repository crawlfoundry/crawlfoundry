import type {
  AnalyticsValues,
  GoogleReport,
  TrafficReport,
  Ranked,
  SearchResult,
} from '@crawlfoundry/contracts/monitoring'
import type { Locale } from './messages.ts'
import type { Measure } from './analytics-data.ts'
import { analyticsMessages as messages } from './analytics-messages.ts'

const exampleNames = new Map<string, string>([
  messages.msSampleGoogle,
  messages.msSampleDirect,
  messages.msSampleOther,
  messages.msSampleGermany,
  messages.msSampleAustria,
  messages.msSampleSwitzerland,
  messages.msSampleItaly,
])

export function exampleLabel(name: string, locale: Locale) {
  return locale === 'en' ? (exampleNames.get(name) ?? name) : name
}

// The unconnected example uses the fixed, public bike shop from the UI reference.
const A_PAGES = [
  ['/', 4280, 19.9, 3.1],
  ['/e-bikes/', 3410, 15.9, 6.8],
  ['/magazin/gravelbike-test-2026/', 2290, 10.7, 14.2],
  ['/leasing/rechner/', 1720, 8, 38.5],
  ['/werkstatt/inspektion/', 760, 3.5, -19.4],
] as const
const A_SOURCES = [
  ['Google, organisch', 13840, 64.4, 6.1],
  ['Direkt', 3610, 16.8, 2],
  ['Google Ads', 1480, 6.9, -4.2],
  ['Newsletter', 1120, 5.2, 18.4],
  ['ChatGPT', 410, 1.9, 36],
] as const
const A_COUNTRIES = [
  ['Deutschland', 18990, 88.4, 5],
  ['Österreich', 1540, 7.2, 8.3],
  ['Schweiz', 610, 2.8, 1.9],
  ['Italien', 190, 0.9, -6],
] as const
const A_DEVICES = [
  ['Smartphone', 12670, 59, 7.4],
  ['Desktop', 7580, 35.3, 2.2],
  ['Tablet', 1120, 5.2, -1.8],
  ['Sonstige', 110, 0.5, 0],
] as const
const G_QUERIES = [
  ['e-bike kaufen', 1840, 8.2, 61200, 11, 3, 4.2, 0.6],
  ['gravelbike test', 1420, 12.4, 10900, 6.1, 13, 3.8, 0.4],
  ['fahrradladen bad tölz', 760, 1.3, 2180, 0.9, 34.9, 1.1, 0],
  ['e-bike leasing rechner', 610, 41, 5900, 18.7, 10.3, 5.1, 2.8],
  ['e-bike akku reparatur', 480, 5.6, 3950, 2.4, 12.2, 3.2, 0.9],
  ['kinderfahrrad 20 zoll', 310, 26.8, 15800, 9.9, 2, 12.6, 4.8],
  ['fahrrad inspektion kosten', 212, -22.1, 4900, -3, 4.3, 11.4, -3.9],
  ['trekkingrad damen', 198, -9.4, 8700, 1.1, 2.3, 8.3, -1.7],
] as const
const G_PAGES = [
  ['/', 3120, 2.9, 48200, 3.3, 6.5, 6.8, 0.2],
  ['/e-bikes/', 2480, 7.1, 96400, 12.6, 2.6, 7.4, 0.7],
  ['/magazin/gravelbike-test-2026/', 1960, 13.8, 21300, 8, 9.2, 4.6, 0.5],
  ['/leasing/rechner/', 1310, 38.2, 14100, 16.9, 9.3, 5.9, 2.4],
  ['/werkstatt/inspektion/', 540, -20.6, 11800, -2.2, 4.6, 11, -3.6],
  ['/e-bikes/trekking/', 412, 4.1, 19600, 5.8, 2.1, 9.7, 0.3],
  ['/e-bikes/city/', 268, -3.2, 12400, 0.6, 2.2, 12.1, -0.4],
  ['/leasing/arbeitgeber/', 190, 9, 7300, 14.2, 2.6, 14.8, 1.2],
] as const

function series(seed: number, drift: number, base = 50, amplitude = 14, total?: number) {
  let state = seed * 9301 + 49297,
    value = base
  const series = Array.from({ length: total === undefined ? 12 : 28 }, () => {
    state = (state * 9301 + 49297) % 233280
    value += (state / 233280 - 0.5) * amplitude + drift
    return Math.max(4, Math.round(value))
  })
  if (total === undefined) return series
  const sum = series.reduce((a, b) => a + b, 0)
  let n = 0
  return series.map((v) => {
    const prior = Math.round((n * total) / sum)
    n += v
    return Math.round((n * total) / sum) - prior
  })
}
// The mockup uses decorative 12-point miniatures for its secondary metrics.
// The full chart and exports always use the underlying 28 daily readings.
export const exampleSpark: Partial<Record<Measure, number[]>> = {
  views: series(211, 2),
  bounce: series(212, -1),
  duration: series(213, 1),
  impressions: series(221, 2),
  ctr: series(222, -0.3),
  position: series(223, 1),
}
const date = (previous: boolean, i: number) =>
  new Date(Date.UTC(2026, 10, 16 + i - (previous ? 28 : 0))).toISOString().slice(0, 10)
const period = (previous: boolean) => ({ from: date(previous, 0), to: date(previous, 27) })
function visits(previous: boolean) {
  const values: AnalyticsValues = previous
    ? { visitors: 20418, views: 54606, visits: 23308, bounce: 43, duration: 125 }
    : { visitors: 21480, views: 58920, visits: 24560, bounce: 41, duration: 134 }
  const visitors = previous ? series(41, 2, 700, 70, 20418) : series(82, 2.2, 735, 70, 21480)
  const hits = series(previous ? 121 : 211, 2, 600, 94, values.views ?? 0)
  const sessions = series(previous ? 31 : 57, 2, 800, 48, values.visits ?? 0)
  const duration = series(previous ? 120 : 213, 1, 130, 16, (values.duration ?? 0) * 28)
  const bounce = series(previous ? 213 : 212, -0.4, 50, 5, (values.bounce ?? 0) * 28)
  return {
    values,
    period: period(previous),
    days: visitors.map((v, i) => ({
      date: date(previous, i),
      visitors: v,
      visits: sessions[i] ?? null,
      views: hits[i] ?? null,
      duration: duration[i] ?? null,
      bounce: bounce[i] ?? null,
    })),
  }
}
function search(previous: boolean) {
  const values = previous
    ? { clicks: 14020, impressions: 377900, position: 15 }
    : { clicks: 14920, impressions: 412300, position: 14.2 }
  const clicks = previous
    ? series(6, 2, 470, 46, values.clicks)
    : series(51, 2.2, 500, 46, values.clicks)
  const impressions = series(previous ? 220 : 221, 2, 570, 48, values.impressions)
  const positions = series(previous ? 223 : 224, -0.4, 150, 18, values.position * 280)
  return {
    values,
    period: period(previous),
    days: clicks.map((n, i) => ({
      date: date(previous, i),
      clicks: n,
      impressions: impressions[i] ?? 0,
      position: (positions[i] ?? 0) / 10,
    })),
  }
}
const before = (value: number, rate: number) => Math.round(value / (1 + rate / 100))
function ranked(items: readonly (readonly [string, number, number, number])[]): Ranked[] {
  return items.map(([name, value, share, change]) => ({
    name,
    value,
    share,
    before: before(value, change),
  }))
}
function results(items: typeof G_QUERIES | typeof G_PAGES): SearchResult[] {
  return items.map(([name, clicks, change, impressions, delta, , position, move]) => ({
    name,
    clicks,
    impressions,
    position,
    previous: {
      clicks: before(clicks, change),
      impressions: before(impressions, delta),
      position: position + move,
    },
  }))
}

export const exampleTraffic: TrafficReport = {
  kind: 'traffic',
  current: visits(false),
  previous: visits(true),
  groupMetric: 'visitors',
  live: null,
  vitals: null,
  groups: {
    page: ranked(A_PAGES),
    channel: ranked(A_SOURCES),
    country: ranked(A_COUNTRIES),
    device: ranked(A_DEVICES),
  },
}
export const exampleGoogle: GoogleReport = {
  kind: 'search',
  current: search(false),
  previous: search(true),
  partial: true,
  groups: { query: results(G_QUERIES), page: results(G_PAGES) },
}
