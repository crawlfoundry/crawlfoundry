import { z } from 'zod'
import { VitalDevice, VitalMetric, Vitals, type VitalDetail } from '@crawlfoundry/contracts/monitoring'
import { ProviderError } from '../sources.ts'
import { batch } from './periods.ts'
import { ProviderResponse } from './provider-http.ts'

type Read = <T>(query: string, schema: z.ZodType<T>, body?: object) => Promise<T>
const SampleCount = z.int().nonnegative()
const timing = z.number().min(0).max(60000).nullable()
const shift = z.number().min(0).max(100).nullable()
const duration = z.object({ p75: timing }).nullable().catch(null)
const Summary = z.object({
  lcp: duration,
  inp: duration,
  cls: z.object({ p75: shift }).nullable().catch(null),
  fcp: duration,
  ttfb: duration,
  count: SampleCount.nullable().catch(null),
})

function deviceGroups(p75: typeof timing) {
  return z
    .array(z.object({ name: z.string().max(80).nullable(), count: SampleCount, p75 }))
    .max(500)
    .transform((rows) => {
      const devices: NonNullable<VitalDetail['devices']> = []
      const names = new Set<string | null>()
      let count = 0
      for (const row of rows) {
        if (names.has(row.name)) return null
        names.add(row.name)
        if (!row.count) continue
        if (row.p75 === null) return null
        count += row.count
        // Unknown classes still contribute to COUNT(metric). Never expose a
        // provider-defined label or combine percentiles into an "other" group.
        const device = VitalDevice.safeParse(row.name).data
        if (device) devices.push({ device, p75: row.p75, count: row.count })
      }
      return Number.isSafeInteger(count) ? { devices, count } : null
    })
}

function dailySeries(p75: typeof timing, dates: string[]) {
  return z
    .object({ chart: z.array(z.object({ t: z.string().max(32), p75 })).max(dates.length) })
    .transform(({ chart }) => {
      const points = new Map<string, number | null>()
      for (const { t, p75 } of chart) {
        const date = t.replace(/(?:T00:00:00(?:\.0+)?Z| 00:00:00)$/, '')
        if (!dates.includes(date) || points.has(date)) return null
        points.set(date, p75)
      }
      return dates.map((date) => ({ date, p75: points.get(date) ?? null }))
    })
}

// The older report endpoint counts *all* performance events, including
// rows with no observation for the selected metric. Never present those
// counts as the sample size of an individual metric or device.
async function reportVitals(read: Read, base: string, range: string, dates: string[]) {
  const q = new URLSearchParams(range),
    path = q.get('path')
  const websiteId = z.uuid().parse(base.slice('/websites/'.length))
  const startDate = Number(q.get('startAt')),
    endDate = Number(q.get('endAt'))
  const rows = await batch(VitalMetric.options, 2, async (metric) => {
    const percentile = metric === 'cls' ? shift : timing
    const schema = z.object({
      summary: Summary,
      pages: z.array(z.object({ name: z.string().nullable() })).max(500),
      devices: z.array(z.object({ name: z.string().nullable(), p75: percentile })).max(500),
      chart: z.array(z.object({ t: z.string(), p75: percentile })).max(dates.length),
    })
    const data = await read('/reports/performance', schema, {
      websiteId,
      type: 'performance',
      parameters: { startDate, endDate, unit: 'day', timezone: 'UTC', metric },
      filters: path ? { path } : {},
    })
    if (
      path &&
      ((data.summary.count && !data.pages.length) || data.pages.some((p) => 'eq.' + p.name !== path))
    )
      throw new ProviderError('mismatch')
    const daily = dailySeries(percentile, dates).parse(data)
    const devices = data.devices.flatMap((row) => {
      const d = VitalDevice.safeParse(row.name)
      return d.success && row.p75 !== null ? [{ device: d.data, p75: row.p75, count: null }] : []
    })
    const seen = daily?.some((d) => d.p75 !== null) || devices.length > 0
    const detail: VitalDetail = { count: null, daily, devices }
    return { metric, detail, value: seen ? (data.summary[metric]?.p75 ?? null) : null }
  })
  if (!rows.some((row) => row.value !== null)) return null
  return Vitals.parse({
    count: null,
    ...Object.fromEntries(rows.map((row) => [row.metric, row.value])),
    details: Object.fromEntries(rows.map((row) => [row.metric, row.detail])),
  })
}

export async function umamiVitals(
  read: Read,
  base: string,
  range: string,
  dates: string[],
): Promise<Vitals | null> {
  let failure: ProviderError | undefined
  const load = <T>(path: string, schema: z.ZodType<T>) =>
    read(base + '/performance/' + path, schema).catch((error: unknown) => {
      failure ??= error instanceof ProviderError ? error : new ProviderError('unavailable')
      return null
    })

  // Umami 3.5.1 strips "metric" from /stats and always returns COUNT(lcp).
  // /metrics groups by device without a limit and counts non-NULL observations
  // for the selected metric. All three endpoints use the same frozen interval.
  const stats = await load('stats?' + range, Summary)
  if (failure instanceof ProviderResponse && failure.status === 404)
    return reportVitals(read, base, range, dates)
  const readings = await batch(VitalMetric.options, 2, async (metric) => {
    const query = '?' + range + '&metric=' + metric
    const p75 = metric === 'cls' ? shift : timing
    const [groups, daily] = await Promise.all([
      load('metrics' + query + '&type=device', deviceGroups(p75)),
      load('chart' + query, dailySeries(p75, dates)),
    ])
    return { metric, groups, daily }
  })
  const rows = readings.map(({ metric, groups, daily }) => {
    const observed = daily?.some((day) => day.p75 !== null)
    const fallback = metric === 'lcp' ? stats?.count : null
    const samples = groups?.count ?? fallback ?? null
    // Independent GETs can see late arrivals. An observed day contradicts an
    // empty device breakdown, so retain the day but suppress the stale count.
    const conflicting = samples === 0 && observed
    const count = conflicting ? null : samples
    const raw = stats?.[metric]?.p75 ?? null
    // Missing percentiles are zero-filled by /stats. Do not invent a period
    // percentile from the per-day or per-device percentiles if /stats failed.
    const consistent = !conflicting && (fallback == null || fallback === count)
    const confirmed = count == null ? observed || (raw !== null && raw > 0) : count > 0
    const value = consistent && confirmed ? raw : null
    const detail: VitalDetail = { count, daily, devices: conflicting ? null : (groups?.devices ?? null) }
    return { metric, detail, value, observed }
  })
  const count = Math.max(...rows.map(({ detail }) => detail.count ?? 0))
  if (!count && !rows.some(({ value, observed }) => value !== null || observed)) {
    // For a dedicated page request, an unreadable series is not proof of an
    // empty page. The full traffic report can still proceed without vitals.
    if (rows.some(({ detail }) => detail.count === null && detail.daily === null))
      throw failure ?? new ProviderError('invalid')
    return null
  }
  return Vitals.parse({
    count: count || null,
    ...Object.fromEntries(rows.map(({ metric, value }) => [metric, value])),
    details: Object.fromEntries(rows.map(({ metric, detail }) => [metric, detail])),
  })
}
