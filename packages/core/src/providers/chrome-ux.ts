import { z } from 'zod'
import type { SpeedDevice, SpeedWeek } from '@crawlfoundry/contracts/chrome-speed'
import { VitalMetric } from '@crawlfoundry/contracts/monitoring'
import { ProviderError } from '../fault.ts'
import { asJson, ProviderResponse, result, type Transport } from './provider-http.ts'

// The history of the Chrome UX Report, at most 40 weeks in one free request.
// https://developer.chrome.com/docs/crux/history-api
const address = 'https://chromeuxreport.googleapis.com/v1/records:queryHistoryRecord'
const weeksPerRequest = 40
const names = {
  lcp: 'largest_contentful_paint',
  inp: 'interaction_to_next_paint',
  cls: 'cumulative_layout_shift',
  fcp: 'first_contentful_paint',
  ttfb: 'experimental_time_to_first_byte',
} as const satisfies Record<VitalMetric, string>
const devices = { phone: 'PHONE', desktop: 'DESKTOP' } as const

const CalendarDay = z.object({
  year: z.int().min(2000).max(9999),
  month: z.int().min(1).max(12),
  day: z.int().min(1).max(31),
})
// A week without enough visits carries null and "NaN". CLS arrives as text.
const measured = z.union([z.number(), z.string(), z.null()]).transform((value) => {
  const number = value === null || value === '' ? NaN : Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
})
const metric = z.object({
  histogramTimeseries: z.array(z.object({ densities: z.array(measured) })),
  percentilesTimeseries: z.object({ p75s: z.array(measured) }),
})
const Answer = z.object({
  record: z.object({
    metrics: z.record(z.string(), z.unknown()),
    collectionPeriods: z
      .array(z.object({ firstDate: CalendarDay, lastDate: CalendarDay }))
      .min(1)
      .max(weeksPerRequest),
  }),
})
const date = ({ year, month, day }: z.infer<typeof CalendarDay>) =>
  z.iso.date().parse([year, month, day].map((part) => String(part).padStart(2, '0')).join('-'))
const share = (value: number | null | undefined) =>
  value == null || value > 1.001 ? null : Math.min(1000, Math.round(value * 1000))

export type ChromeHistory = {
  // The newest week has no values, so nothing can be said about today.
  empty: boolean
  weeks: SpeedWeek[]
}
// null: Chrome knows too few visits of this address.
export async function chromeHistory(
  send: Transport,
  key: string,
  target: { origin: string } | { url: string },
  device: SpeedDevice,
): Promise<ChromeHistory | null> {
  let answer: z.infer<typeof Answer>
  try {
    const { body, headers } = asJson({
      ...target,
      ...(device !== 'all' && { formFactor: devices[device] }),
      metrics: Object.values(names),
      collectionPeriodCount: weeksPerRequest,
    })
    // The key travels in a header, never in the address.
    const request = { url: address, body, headers: { ...headers, 'x-goog-api-key': key } }
    answer = await result(send, request, Answer)
  } catch (error) {
    if (!(error instanceof ProviderResponse)) throw error
    if (error.status === 404) return null
    // Google answers a wrong key with 400. Only the address of a page can be wrong otherwise.
    if (error.status === 400 && 'origin' in target) throw new ProviderError('setup')
    throw error
  }
  const { metrics, collectionPeriods } = answer.record
  const series = VitalMetric.options.flatMap((name) => {
    const found = metric.safeParse(metrics[names[name]])
    return found.success ? [[name, found.data] as const] : []
  })
  const weeks = collectionPeriods.map((period, i): SpeedWeek => {
    const values = series.flatMap(([name, { percentilesTimeseries, histogramTimeseries }]) => {
      const p75 = percentilesTimeseries.p75s[i]
      if (p75 == null) return []
      const [good, , poor] = histogramTimeseries.map(({ densities }) => share(densities[i]))
      return [[name, [p75, good ?? null, poor ?? null]] as const]
    })
    return {
      from: date(period.firstDate),
      to: date(period.lastDate),
      metrics: Object.fromEntries(values),
    }
  })
  const known = weeks.filter((week) => Object.keys(week.metrics).length)
  return { empty: known.at(-1) !== weeks.at(-1), weeks: known }
}
