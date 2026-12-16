import type { VitalDevice, VitalMetric, Vitals } from '@crawlfoundry/contracts/monitoring'
import type { Label } from './messages.ts'

// Capture and transport use milliseconds for timings. CLS is unitless.
// Both boundary values are inclusive.
export const vitalLimits = {
  lcp: [2500, 4000],
  inp: [200, 500],
  cls: [0.1, 0.25],
  fcp: [1800, 3000],
  ttfb: [800, 1800],
} as const satisfies Record<VitalMetric, readonly [number, number]>
export type Metric = VitalMetric
export const vitalDevices = {
  desktop: 'auDeviceDesktop',
  laptop: 'auDeviceLaptop',
  mobile: 'auDeviceMobile',
  tablet: 'auDeviceTablet',
  console: 'auDeviceConsole',
  smarttv: 'auDeviceTv',
  wearable: 'auDeviceWearable',
  embedded: 'auDeviceEmbedded',
  xr: 'auDeviceXr',
} as const satisfies Record<VitalDevice, Label>
export function rateVital(metric: Metric, value: number) {
  const [good, poor] = vitalLimits[metric]
  return value <= good ? 'good' : value <= poor ? 'medium' : 'poor'
}
export function vitalRating(data: Vitals, metric: Metric) {
  const value = data[metric]
  // A measured p75 can exist even when the exact sample size is unknown.
  const unmeasured = data.details ? data.details[metric].count === 0 : !data.count
  return unmeasured || value == null ? null : rateVital(metric, value)
}
export function displayVital(metric: Metric, value: number, locale: string) {
  switch (metric) {
    case 'lcp':
    case 'fcp':
      return (value / 1000).toLocaleString(locale, { maximumFractionDigits: 4 }) + ' s'
    case 'inp':
    case 'ttfb':
      return value.toLocaleString(locale) + ' ms'
    case 'cls':
      if (value > 0 && value < 0.0001)
        return '< ' + (0.0001).toLocaleString(locale, { maximumFractionDigits: 4 })
      return value.toLocaleString(locale, { maximumFractionDigits: 4 })
  }
}
