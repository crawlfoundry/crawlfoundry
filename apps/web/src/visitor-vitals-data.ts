import type { Window } from '@crawlfoundry/contracts/analytics'
import type { VitalDetail } from '@crawlfoundry/contracts/monitoring'
import { vitalLimits } from './audit-vitals.ts'

export const coreMetrics = ['lcp', 'inp', 'cls'] as const
export const extraMetrics = ['fcp', 'ttfb'] as const
export const vitalLabels = {
  lcp: 'msSpeedLCP',
  inp: 'msSpeedINP',
  cls: 'msSpeedCLS',
  fcp: 'auVitFcpTitle',
  ttfb: 'auVitTtfbTitle',
} as const
export const vitalNotes = {
  lcp: 'auVitLcp',
  inp: 'auVitInp',
  cls: 'auVitCls',
  fcp: 'auVitFcp',
  ttfb: 'auVitTtfb',
} as const

// The visitor score uses the original anchors. It is not a percentile or
// a combined score. The status uses the unrounded measurement instead.
export function visitorScore(metric: (typeof coreMetrics)[number], value: number) {
  const [good, poor] = vitalLimits[metric]
  const score = value <= good ? 100 - (25 * value) / good : 75 - (25 * (value - good)) / (poor - good)
  return Math.max(0, Math.round(score))
}

export { vitalReading } from '@crawlfoundry/contracts/monitoring'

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
