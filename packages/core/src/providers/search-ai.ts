import { z } from 'zod'
import { Day, type Window } from '@crawlfoundry/contracts/analytics'
import {
  SearchAiValue,
  searchAiStart,
  shiftDay,
  type SearchAi,
  type SearchAiDays,
} from '@crawlfoundry/contracts/monitoring'
import { ProviderError } from '../fault.ts'
import { asJson, ProviderResponse, result, type Transport } from './provider-http.ts'
import { rangeEnding, windowLength } from './periods.ts'

const Results = z.object({
  error: z.never().optional(),
  responseAggregationType: z.literal('byPage').optional(),
  rows: z
    .array(z.object({ ...SearchAiValue.shape, keys: z.tuple([z.string()]) }))
    .max(1000)
    .optional(),
})
const zero = { clicks: 0, impressions: 0 }
const counts = ({ clicks, impressions }: SearchAiValue) => ({ clicks, impressions })
function total(days: SearchAiDays, period: Window) {
  const values = { ...zero }
  let measured = false
  for (const day of days) {
    if (day.date < period.from || day.date > period.to) continue
    measured = true
    values.clicks += day.clicks
    values.impressions += day.impressions
  }
  return measured ? { period, values } : null
}

export function optionalSearchFailure(error: unknown) {
  if (error instanceof ProviderError && error.issue === 'unavailable') return 'unknown'
  if (error instanceof ProviderResponse && error.status === 400 && error.issue === 'invalid')
    return 'unsupported'
  throw error
}

export function googleAi(
  request: Transport,
  url: string,
  site: { dimension: string; operator: string; expression: string },
) {
  async function rows(range: Window, dimension: 'page' | 'date', startRow = 0, expression?: string) {
    const filters = expression
      ? [{ dimension: 'page', operator: 'includingRegex', expression }, site]
      : [site]
    const rowLimit = dimension === 'date' ? windowLength(range) : 1000
    const input = asJson({
      startDate: range.from,
      endDate: range.to,
      type: 'web',
      scope: 'generativeAi',
      dataState: 'final',
      dimensions: [dimension],
      dimensionFilterGroups: [{ filters }],
      rowLimit,
      ...(startRow && { startRow }),
    })
    const answer = await result(request, { url, method: 'POST', ...input }, Results)
    const list = answer.rows ?? []
    if (list.length > rowLimit || list.some((r) => !r.impressions && r.clicks))
      throw new ProviderError('invalid')
    return list
  }

  async function daily(range: Window, expression?: string) {
    const found = new Map<string, SearchAiValue>()
    for (const row of await rows(range, 'date', 0, expression)) {
      const date = Day.safeParse(row.keys[0]).data
      if (!date || date < range.from || date > range.to || found.has(date))
        throw new ProviderError('invalid')
      found.set(date, counts(row))
    }
    // Only an empty response confirms zero for the entire requested range.
    if (found.size)
      return [...found]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, value]) => ({ date, ...value }))
    return Array.from({ length: windowLength(range) }, (_, index) => ({
      date: shiftDay(range.from, index),
      ...zero,
    }))
  }

  async function pages(range: Window, verify: (raw: string) => string | null) {
    const values = new Map<string, SearchAiValue>()
    let limited = false
    for (let offset = 0; offset < 5000; offset += 1000) {
      const list = await rows(range, 'page', offset)
      for (const row of list) {
        const name = verify(row.keys[0])
        if (!name || name.length > 1024) {
          limited = true
          continue
        }
        if (values.has(name)) throw new ProviderError('invalid')
        values.set(name, counts(row))
      }
      if (list.length < 1000) break
      if (offset === 4000) limited = true
    }
    return { values, limited }
  }

  async function report(
    to: string,
    earliest: string,
    saved: SearchAiDays,
    verify: (raw: string) => string | null,
  ): Promise<SearchAi> {
    const start = earliest > searchAiStart ? earliest : searchAiStart
    const { current, previous } = rangeEnding(to, 28)
    if (current.from < start) current.from = start
    const prior = previous.from >= start ? previous : null
    const last = saved.at(-1)?.date
    const next = last && shiftDay(last, 1)
    const refresh = previous.from > start ? previous.from : start
    const from = !next || next < start ? start : next < refresh ? next : refresh
    const history = saved.filter((day) => day.date >= start && day.date <= to)
    try {
      const days = [...history.filter((day) => day.date < from), ...(await daily({ from, to }))]
      const latest = total(days, current)
      if (!latest) return { status: 'unknown', days }
      const now = await pages(current, verify)
      const before = prior ? await pages(prior, verify) : null
      const ranked = [...now.values].sort((a, b) => b[1].impressions - a[1].impressions)
      const top = []
      let budget = 1024 * 1024
      for (const [name, value] of ranked) {
        const previous =
          before?.values.get(name) ?? (before && !before.limited && !before.values.size ? zero : null)
        const entry = { name, ...value, previous }
        budget -= Buffer.byteLength(JSON.stringify(entry))
        if (budget < 0) break
        top.push(entry)
      }
      return {
        status: 'ready',
        days,
        current: latest,
        previous: prior && total(days, prior),
        limited: now.limited || !!before?.limited || top.length < ranked.length,
        pages: top,
      }
    } catch (error) {
      return { status: optionalSearchFailure(error), days: history }
    }
  }

  async function impact(windows: { before: Window; after: Window }, expressions: string[]) {
    const { before, after } = windows
    if (before.from < searchAiStart) return null
    const days: SearchAiDays = []
    try {
      for (const expression of expressions)
        days.push(...(await daily({ from: before.from, to: after.to }, expression)))
      const a = total(days, before)
      const b = total(days, after)
      return a && b && { before: a.values, after: b.values }
    } catch (error) {
      optionalSearchFailure(error)
      return null
    }
  }
  return { report, impact }
}
