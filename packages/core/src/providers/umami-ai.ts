import { z } from 'zod'
import { aiService } from '@crawlfoundry/contracts/ai-services'
import type { Window } from '@crawlfoundry/contracts/analytics'
import { ProviderError } from '../sources.ts'
import { aiDays, aiRowLimit, aiVisits, type AiReading } from './ai-visits.ts'
import { batch, dayMs, dayName } from './periods.ts'

type Read = <T>(query: string, schema: z.ZodType<T>) => Promise<T>
const count = z.int().nonnegative()
const Rows = z.array(z.object({ name: z.string().nullable(), pageviews: count })).max(1000)
const Trend = z.object({ pageviews: z.array(z.object({ x: z.string().min(10), y: count })).max(550) })

// Umami keeps the referrer on the page view, not on the visit. Page views with the
// referrer of an AI service are its arrivals, and their path is the page opened.
export async function umamiAi(
  read: Read,
  root: string,
  range: (window: Window) => string,
  windows: { current: Window; previous: string | null },
  path: (raw: string) => string | null | undefined,
  limit: number,
) {
  const metrics = (type: string, dates: string, size: number) =>
    read(root + '/metrics/expanded?' + dates + '&type=' + type + '&limit=' + size, Rows)
  async function reading(dates: string): Promise<AiReading & { filter: string }> {
    const sources = (await metrics('referrer', dates, limit)).filter(({ name }) => aiService(name ?? ''))
    // Only names the service list knows enter the filter, so a comma always separates.
    const names = sources.map(({ name }) => name).join(',')
    const filter = names && '&' + new URLSearchParams({ referrer: 'eq.' + names }).toString()
    const pages = filter ? await metrics('path', dates + filter, aiRowLimit) : []
    const rows = (list: typeof sources) =>
      list.map(({ name, pageviews }): [string | null, number] => [name, pageviews])
    return { sources: rows(sources), pages: rows(pages), filter }
  }
  const { current, previous } = windows
  const now = await reading(range(current))
  const then = previous ? await reading(previous) : null

  const parts: Window[] = []
  if (now.filter)
    for (let from = Date.parse(current.from); from <= Date.parse(current.to); from += 175 * dayMs)
      parts.push({
        from: dayName(from),
        to: dayName(Math.min(from + 174 * dayMs, Date.parse(current.to))),
      })
  const trends = await batch(parts, 2, (part) =>
    read(root + '/pageviews?' + range(part) + now.filter, Trend),
  )
  const days = aiDays(
    current,
    trends.flatMap(({ pageviews }) => pageviews.map(({ x, y }) => [x.slice(0, 10), y] as const)),
  )
  const result = aiVisits('arrivals', days, now, then, path)
  // Versions without this filter answer with nothing or with every page view.
  const difference = Math.abs(days.reduce((a, b) => a + b, 0) - result.value)
  if (difference > Math.max(1, result.value / 10)) throw new ProviderError('invalid')
  return result
}
