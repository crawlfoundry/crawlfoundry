import type { Window } from './analytics.ts'
import type { VitalDetail, VitalMetric, Vitals } from './monitoring.ts'

// Capture and transport use milliseconds for timings. CLS is unitless.
// Both boundary values are inclusive.
export const vitalLimits = {
  lcp: [2500, 4000],
  inp: [200, 500],
  cls: [0.1, 0.25],
  fcp: [1800, 3000],
  ttfb: [800, 1800],
} as const satisfies Record<VitalMetric, readonly [number, number]>
export function rateVital(metric: VitalMetric, value: number) {
  const [good, poor] = vitalLimits[metric]
  return value <= good ? 'good' : value <= poor ? 'medium' : 'poor'
}
export function vitalRating(data: Vitals, metric: VitalMetric) {
  const value = data[metric]
  // A measured p75 can exist even when the exact sample size is unknown.
  const unmeasured = data.details ? data.details[metric].count === 0 : !data.count
  return unmeasured || value == null ? null : rateVital(metric, value)
}

export const coreMetrics = ['lcp', 'inp', 'cls'] as const
// The visitor score uses the original anchors. It is not a percentile or
// a combined score. The status uses the unrounded measurement instead.
export function visitorScore(metric: (typeof coreMetrics)[number], value: number) {
  const [good, poor] = vitalLimits[metric]
  const score = value <= good ? 100 - (25 * value) / good : 75 - (25 * (value - good)) / (poor - good)
  return Math.max(0, Math.round(score))
}

export function vitalDays(period: Window, detail: VitalDetail) {
  if (detail.daily === null) return null
  const measurements = new Map<string, number | null>()
  for (const { date, p75 } of detail.daily) {
    measurements.set(date, measurements.has(date) ? null : p75)
  }
  const first = Date.parse(period.from)
  const length = 1 + (Date.parse(period.to) - first) / 86400000
  return Array.from({ length }, (_, i) => {
    const date = new Date(first + i * 86400000).toISOString().slice(0, 10)
    return { date, value: detail.count === 0 ? null : (measurements.get(date) ?? null) }
  })
}

export function vitalDevicesFor(detail: VitalDetail) {
  if (detail.devices === null) return null
  if (detail.count === 0) return []
  const observed = new Set(detail.devices.map(({ device }) => device))
  if (observed.size !== detail.devices.length) return null
  return detail.devices.toSorted((a, b) => (b.count ?? -1) - (a.count ?? -1))
}
