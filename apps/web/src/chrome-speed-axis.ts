import { vitalLimits } from '@crawlfoundry/contracts/vitals'
import { speedSteps, type SpeedMetric } from './chrome-speed-data.ts'
import type { Limit } from './competitors-chart.tsx'
import { roundTicks } from './competitors-data.ts'
import type { Translate } from './messages.ts'

const plain = (metric: SpeedMetric, value: number, locale: string) =>
  (metric === 'lcp' ? value / 1000 : value).toLocaleString(locale, {
    maximumFractionDigits: metric === 'cls' ? 2 : 1,
  }) + (metric === 'lcp' ? '\u00a0s' : metric === 'inp' ? '\u00a0ms' : '')

// Everything a chart of loading times needs besides its lines: round steps and both limits.
export function speedAxis(metric: SpeedMetric, values: (number | null)[], t: Translate, locale: string) {
  const [good, poor] = vitalLimits[metric]
  const known = values.filter((value) => value !== null)
  const format = (value: number) => plain(metric, value, locale)
  const limits: Limit[] = [
    { value: good, label: t('csGoodUpTo', { value: format(good) }), tone: 'good' },
    { value: poor, label: t('csPoorOver', { value: format(poor) }), tone: 'bad' },
  ]
  const ticks = roundTicks([...known, good], speedSteps[metric])
  const axis = { low: ticks[0] ?? 0, high: ticks.at(-1) ?? 1, ticks }
  return { axis, limits, format }
}
