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

export { vitalReading } from '@crawlfoundry/contracts/monitoring'
export { coreMetrics, visitorScore, vitalDays, vitalDevicesFor } from '@crawlfoundry/contracts/vitals'
