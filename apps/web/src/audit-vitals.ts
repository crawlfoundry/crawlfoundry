import type { VitalDevice, VitalMetric } from '@crawlfoundry/contracts/monitoring'
import type { Label } from './messages.ts'

export { rateVital, vitalLimits, vitalRating } from '@crawlfoundry/contracts/vitals'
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
