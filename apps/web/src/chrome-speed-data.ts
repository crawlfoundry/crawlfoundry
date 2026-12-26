import {
  speedChange,
  speedCourse,
  speedDays,
  speedOf,
  speedPlace,
  speedState,
  speedValue,
  type ChromeSpeed,
  type SpeedDevice,
  type SpeedPage,
  type SpeedPageSort,
  type SpeedPagesQuery,
} from '@crawlfoundry/contracts/chrome-speed'
import type { VitalMetric } from '@crawlfoundry/contracts/monitoring'
import { rateVital, vitalLimits, type coreMetrics } from '@crawlfoundry/contracts/vitals'
import { sideOf } from './competitors-data.ts'
import type { Search } from './context.ts'

export type SpeedMetric = (typeof coreMetrics)[number]
export const speedNames = { lcp: 'csLcp', inp: 'csInp', cls: 'csCls' } as const

// One entry for each of the three main values.
export const perMetric = <T>(of: (metric: SpeedMetric) => T): Record<SpeedMetric, T> => ({
  lcp: of('lcp'),
  inp: of('inp'),
  cls: of('cls'),
})

const digits = { lcp: 1, inp: 0, cls: 2 } as const
const units = { lcp: '\u00a0s', inp: '\u00a0ms', cls: '' } as const
const shown = (metric: SpeedMetric, value: number, places: number, locale: string) =>
  (metric === 'lcp' ? value / 1000 : value).toLocaleString(locale, {
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  }) + units[metric]
// Short figures. One more digit stands only where rounding would hide that a limit is passed.
export function speedText(metric: SpeedMetric, value: number, locale: string) {
  const scale = metric === 'lcp' ? 1000 : 1
  let places: number = digits[metric]
  while (places < 3) {
    const rounded = Number((value / scale).toFixed(places)) * scale
    if (rateVital(metric, rounded) === rateVital(metric, value)) break
    places++
  }
  return shown(metric, value, places, locale)
}
export const speedDelta = (metric: SpeedMetric, value: number, locale: string) =>
  shown(metric, Math.abs(value), digits[metric], locale)
// A difference too small for its own digits is none.
export const speedMoved = (metric: SpeedMetric, value: number) =>
  Number((metric === 'lcp' ? value / 1000 : value).toFixed(digits[metric])) !== 0
// The finest step an axis can name.
export const speedSteps = { lcp: 100, inp: 10, cls: 0.01 } as const

// Where a value lies on the scale from good over medium to poor, in percent of its width.
export const scaleParts = [40, 70] as const
export function scaleAt(metric: VitalMetric, value: number) {
  const [good, poor] = vitalLimits[metric]
  const [first, second] = scaleParts
  if (value <= good) return Math.max(3, (value / good) * first)
  if (value <= poor) return first + ((value - good) / (poor - good)) * (second - first)
  return Math.min(97, second + ((value - poor) / poor) * 60)
}

// The website and its competitors on one device: newest values, courses on the same days and the
// place of the own website.
export function speedBoard({ hosts, ready }: ChromeSpeed, device: SpeedDevice) {
  const found = hosts.map(({ host, own, readings }, i) => {
    const reading = readings.find((entry) => entry.device === device)
    const weeks = reading?.weeks ?? []
    const state = speedState(ready, reading)
    return { side: sideOf({ host, own, label: null }, i), state, reading, weeks }
  })
  const days = speedDays(found.flatMap(({ weeks }) => weeks.map(({ to }) => to)))
  const rows = found.map(({ side, state, reading, weeks }) => {
    const newest = state === 'measured' ? weeks[0] : undefined
    const metrics = perMetric((metric): SpeedCourse => {
      const course = speedCourse(days, speedOf(weeks, metric))
      const value = speedValue(newest, metric)
      return { value, course, change: value && speedChange(course) }
    })
    return { host: side.host, side, state, reading, newest, metrics }
  })
  return { days, rows, own: rows.find(({ side }) => side.own) }
}
export type SpeedCourse = {
  value: ReturnType<typeof speedValue>
  course: (number | null)[]
  change: number | null
}
export type SpeedBoard = ReturnType<typeof speedBoard>
export type SpeedRow = SpeedBoard['rows'][number]
export const placeOf = ({ rows }: SpeedBoard, metric: SpeedMetric) =>
  speedPlace(
    rows.map(({ side, metrics }) => ({ own: side.own, value: metrics[metric].value?.p75 ?? null })),
  )
// The day a change counts from.
export const sinceOf = (days: string[], course: (number | null)[]) =>
  days[course.findIndex((value) => value !== null)]

// The weeks behind the course of one page, which may end before those of the website.
export const pageDays = ({ to, course }: Pick<SpeedPage, 'to' | 'course'>) =>
  to
    ? course.map((_, i) =>
        new Date(Date.parse(to) - (course.length - 1 - i) * 7 * 86400000).toISOString().slice(0, 10),
      )
    : []

export const speedDevice = (device: Search['device']): SpeedDevice =>
  device === 'all' || device === 'desktop' ? device : 'phone'
// The list of pages as the address describes it.
export function pagesQuery(search: Search) {
  const [, down, sort] = /^(-?)(.+)$/.exec(search.spSort ?? '-clicks') ?? []
  return {
    device: speedDevice(search.device),
    ...(search.spText && { find: search.spText }),
    ...(search.spShow && { show: search.spShow }),
    sort: (sort ?? 'clicks') as SpeedPageSort,
    dir: down ? 'desc' : 'asc',
    page: Math.max(1, search.page ?? 1),
    size: search.spSize === '50' ? 50 : search.spSize === '100' ? 100 : 25,
  } satisfies SpeedPagesQuery
}
