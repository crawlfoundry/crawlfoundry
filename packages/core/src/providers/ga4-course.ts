import { z } from 'zod'
import { aiService } from '@crawlfoundry/contracts/ai-services'
import type { Window } from '@crawlfoundry/contracts/analytics'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import {
  countsAsGoal,
  GoalReading,
  maxChannels,
  plainEvents,
  purchaseEvent,
  type CourseMeasure,
  type CourseRow,
  type GoalChoice,
} from '@crawlfoundry/contracts/visitor-goals'
import { split } from '@crawlfoundry/contracts/measured-calendar'
import { ProviderError } from '../fault.ts'
import { aiSources } from './ai-visits.ts'
import { batch, windowLength, type Windows } from './periods.ts'
import { asJson, result, type Transport } from './provider-http.ts'

// How visits became goals: by day, channel, first page, search and AI service.
const Cells = z.array(z.object({ value: z.string().nullish() })).max(5)
const Report = z.object({
  metadata: z
    .object({
      currencyCode: z.string().optional(),
      subjectToThresholding: z.boolean().nullish().catch(null),
      dataLossFromOtherRow: z.boolean().optional(),
    })
    .optional(),
  rows: z
    .array(z.object({ dimensionValues: Cells.optional(), metricValues: Cells }))
    .max(100_000)
    .optional(),
})
type Report = z.infer<typeof Report>
const Reports = z.object({ reports: z.array(Report).max(5), error: z.never().optional() })
const KeyEvents = z.object({
  nextPageToken: z.string().max(4096).optional(),
  error: z.never().optional(),
  keyEvents: z
    .array(z.object({ eventName: z.string(), countingMethod: z.string().optional() }))
    .optional(),
})
export const keyEventPage = KeyEvents
export type KeyEventPage = z.infer<typeof KeyEvents>

// Answers above 4 MB are refused, so questions are cut to stay below.
const answerBytes = 3_000_000
const storedBytes = 500_000
// PostgreSQL writes a space behind every comma and colon, and lists of numbers are full of them.
const stored = (value: unknown) => {
  const text = JSON.stringify(value)
  return Buffer.byteLength(text) + (text.match(/[,:]/g)?.length ?? 0)
}
const topPages = 24
const topTerms = 30
const channelField = 'sessionDefaultChannelGroup'
const visitMetrics = ['sessions', 'ecommercePurchases', 'purchaseRevenue']
// Visits without a channel of their own. No name of the source holds this character.
const other = '\0'

type Question = {
  window: Window
  dimensions: string[]
  metrics: string[]
  // At most this many rows can come back.
  rows: number
  only?: object[] | undefined
  // Also ask for the period before in the same answer.
  before?: Window | undefined
  // Take the largest rows only.
  largest?: boolean | undefined
  // Length of the longest name in a row.
  longest?: number | undefined
}
// One row as the source writes it: names and numbers, each in an object of its own.
const rowBytes = ({ dimensions, metrics, longest = 30 }: Omit<Question, 'rows' | 'window'>) =>
  72 + 13 * dimensions.length + 18 * metrics.length + longest
const inList = (fieldName: string, values: readonly string[]) => ({
  filter: { fieldName, inListFilter: { values, caseSensitive: true } },
})
function invalid(): never {
  throw new ProviderError('invalid')
}
function whole(raw: string | null | undefined) {
  const n = Number(raw || 0)
  if (!Number.isSafeInteger(n) || n < 0) invalid()
  return n
}
// Refunds can exceed the sales of a day.
function cents(raw: string | null | undefined) {
  const n = Math.round(Number(raw || 0) * 100)
  if (!Number.isSafeInteger(n)) invalid()
  return n || 0
}
// 202653 for the last days of 2026: a week belongs to the year of its Thursday.
export function isoWeek(day: string) {
  const date = new Date(day)
  const thursday = shiftDay(day, 3 - ((date.getUTCDay() + 6) % 7))
  const year = Number(thursday.slice(0, 4))
  const days = (Date.parse(thursday) - Date.UTC(year, 0, 1)) / 86400000
  return String(year) + String(1 + Math.floor(days / 7)).padStart(2, '0')
}

const read = (report: Report | undefined) =>
  (report?.rows ?? []).map(({ dimensionValues, metricValues }) => ({
    by: (at: number) => dimensionValues?.[at]?.value ?? '',
    metric: (at: number) => metricValues[at]?.value,
  }))
// Every event of both periods, with the goals nobody reached yet.
function eventsOf(
  report: Report | undefined,
  eventLimit: number,
  marked: Map<string, { once: boolean }> | null,
  choice: GoalChoice,
  nameOf: (raw: string) => string | null,
) {
  const missingBefore = report?.rows?.length === eventLimit ? null : 0
  const events = new Map<string, { count: number; before: number | null; marked: boolean }>()
  for (const { by, metric } of read(report)) {
    const name = nameOf(by(0))
    if (!name) continue
    const known = events.get(name) ?? { count: 0, before: missingBefore, marked: !!marked?.has(name) }
    if (by(1) === 'previous') known.before = (known.before ?? 0) + whole(metric(0))
    else known.count += whole(metric(0))
    if (!marked && Number(metric(1)) > 0) known.marked = true
    events.set(name, known)
  }
  // A goal nobody reached yet. A shop without a sale shows none, most websites sell nothing.
  const wanted = Object.keys(choice.counts).filter((name) => choice.counts[name])
  for (const name of [...(marked?.keys() ?? []), ...wanted])
    if (nameOf(name) === name && !events.has(name) && (name !== purchaseEvent || wanted.includes(name)))
      events.set(name, { count: 0, before: missingBefore, marked: !!marked?.has(name) })
  return [...events]
    .map(([name, event]) => ({ name, ...event, once: !!marked?.get(name)?.once }))
    .filter(
      (event) =>
        event.marked || Object.hasOwn(choice.counts, event.name) || !plainEvents.has(event.name),
    )
    .sort(
      (a, b) => b.count - a.count || (b.before ?? -1) - (a.before ?? -1) || a.name.localeCompare(b.name),
    )
}

export async function readCourse(
  source: {
    send: Transport
    url: string
    scope: object
    marked: () => Promise<Map<string, { once: boolean }> | null>
    label: { name: (raw: string) => string | null; path: (raw: string) => string | null | undefined }
  },
  { current, previous }: Windows,
  choice: GoalChoice,
): Promise<GoalReading> {
  const { label } = source
  const size = windowLength(current)
  let withheld = false

  async function ask(questions: Question[]) {
    const requests = questions.map((question) => {
      const range = ({ from: startDate, to: endDate }: Window, name?: string) => ({
        startDate,
        endDate,
        ...(name && { name }),
      })
      const { window, before, dimensions, metrics, only, rows, largest } = question
      return {
        bytes: rows * rowBytes(question),
        body: {
          dateRanges: before ? [range(window, 'current'), range(before, 'previous')] : [range(window)],
          dimensions: dimensions.map((name) => ({ name })),
          metrics: metrics.map((name) => ({ name })),
          dimensionFilter: only ? { andGroup: { expressions: [source.scope, ...only] } } : source.scope,
          ...(largest && { orderBys: [{ metric: { metricName: metrics[0] }, desc: true }] }),
          limit: String(Math.min(100_000, rows)),
        },
      }
    })
    const packs: number[][] = []
    let bytes = 0
    requests.forEach((request, index) => {
      const pack = packs.at(-1)
      if (pack && pack.length < 5 && bytes + request.bytes <= answerBytes) pack.push(index)
      else packs.push([index])
      bytes = packs.at(-1)?.length === 1 ? request.bytes : bytes + request.bytes
    })
    const answers: Report[] = []
    // Google works on ten questions of a property at a time.
    await batch(packs, 2, async (pack) => {
      const { reports } = await result(
        source.send,
        {
          url: source.url,
          method: 'POST',
          ...asJson({ requests: pack.map((index) => requests[index]?.body) }),
        },
        Reports,
      )
      if (reports.length !== pack.length) invalid()
      pack.forEach((index, at) => {
        const report = reports[at] ?? invalid()
        const { metadata } = report
        if (metadata?.subjectToThresholding || metadata?.dataLossFromOtherRow) withheld = true
        answers[index] = report
      })
    })
    return answers
  }
  // First what there is: channels by day, events, first pages and searches.
  const eventLimit = 600
  const byDay = { dimensions: ['date', channelField], metrics: visitMetrics, rows: size * 20 }
  const [marked, [nowByDay, beforeByDay, eventRows, pageRows, termRows]] = await Promise.all([
    source.marked(),
    ask([
      { ...byDay, window: current },
      { ...byDay, window: previous },
      {
        ...{
          window: current,
          before: previous,
          dimensions: ['eventName'],
          rows: eventLimit,
          largest: true,
        },
        metrics: ['eventCount', 'keyEvents'],
      },
      ...(['landingPage', 'searchTerm'] as const).map((name) => ({
        ...{ window: current, dimensions: [name], rows: 80, largest: true },
        metrics: [name === 'landingPage' ? 'sessions' : 'eventCount'],
      })),
    ]),
  ])

  const offered = eventsOf(eventRows, eventLimit, marked, choice, label.name)
  const goals = offered.filter((event) => countsAsGoal(event, choice.counts)).slice(0, 120)
  const goalNames = goals.map((event) => event.name)
  const reached = goals.length ? [inList('eventName', goalNames)] : null

  // Names that are none, such as "(not set)", and everything behind the largest twelve.
  const channelOf = (raw: string) => label.name(raw) ?? other
  const visitsOf = new Map<string, [now: number, before: number]>()
  for (const [at, report] of [nowByDay, beforeByDay].entries())
    for (const { by, metric } of read(report)) {
      const name = channelOf(by(1))
      const known = visitsOf.get(name) ?? [0, 0]
      known[at ? 1 : 0] += whole(metric(0))
      visitsOf.set(name, known)
    }
  const channels = [...visitsOf]
    .filter(([name]) => name !== other)
    .sort(([a, m], [b, n]) => n[0] - m[0] || n[1] - m[1] || a.localeCompare(b))
    .slice(0, maxChannels)
    .map(([name]) => name)
  const position = (raw: string) => {
    const at = channels.indexOf(channelOf(raw))
    return at < 0 ? null : at
  }
  const sources = visitsOf.size + 2

  const unit = size <= 90 ? ('day' as const) : ('week' as const)
  const parts = split(current, unit)
  const field = unit === 'day' ? 'date' : 'isoYearIsoWeek'
  const at = new Map(
    parts.map(({ from }, index) => [unit === 'day' ? from.replaceAll('-', '') : isoWeek(from), index]),
  )
  const partOf = (raw: string) => at.get(raw) ?? invalid()
  const dayOf = (window: Window) => {
    const days = new Map(
      Array.from({ length: size }, (_, i) => [shiftDay(window.from, i).replaceAll('-', ''), i]),
    )
    return (raw: string) => days.get(raw) ?? invalid()
  }
  // Rows of numbers by name and channel. What stays zero is left out.
  function table(length: number) {
    const rows = new Map<string, Map<number | null, Partial<Record<CourseMeasure, number[]>>>>()
    return {
      add(name: string, channel: number | null, measure: CourseMeasure, index: number, value: number) {
        if (!value) return
        const byChannel =
          rows.get(name) ?? new Map<number | null, Partial<Record<CourseMeasure, number[]>>>()
        rows.set(name, byChannel)
        const row = byChannel.get(channel) ?? {}
        byChannel.set(channel, row)
        const values = (row[measure] ??= Array.from({ length }, () => 0))
        values[index] = (values[index] ?? 0) + value
      },
      of: (name: string): { channel: number | null; row: CourseRow }[] =>
        [...(rows.get(name) ?? [])]
          .map(([channel, row]) => ({ channel, row }))
          .sort((a, b) => (a.channel ?? 99) - (b.channel ?? 99)),
    }
  }
  const days = table(size)
  for (const [name, window, report] of [
    ['now', current, nowByDay],
    ['before', previous, beforeByDay],
  ] as const) {
    const day = dayOf(window)
    for (const { by, metric } of read(report)) {
      const [index, channel] = [day(by(0)), position(by(1))]
      days.add(name, channel, 'visits', index, whole(metric(0)))
      days.add(name, channel, 'purchases', index, whole(metric(1)))
      days.add(name, channel, 'revenue', index, cents(metric(2)))
    }
  }

  // Variants of one address differ only behind the path.
  const variants = new Map<string, string[]>()
  for (const { by } of read(pageRows)) {
    const path = label.path(by(0))
    if (!path) continue
    const known = variants.get(path)
    if (known) known.push(by(0))
    else if (variants.size < topPages) variants.set(path, [by(0)])
  }
  const terms = read(termRows)
    .map(({ by }) => by(0))
    .filter((raw) => label.name(raw))
    .slice(0, topTerms)

  // Then how each of them developed, in as many questions as their answers need.
  function named<T>(
    items: readonly T[],
    raw: (item: T) => readonly string[],
    dimension: string,
    metrics: string[],
    only: object[] = [],
  ) {
    const dimensions = [field, channelField, dimension]
    const groups: { names: string[]; bytes: number }[] = []
    for (const item of items) {
      const names = raw(item)
      const longest = Math.max(...names.map((name) => Buffer.byteLength(JSON.stringify(name))))
      const bytes = names.length * parts.length * sources * rowBytes({ dimensions, metrics, longest })
      const last = groups.at(-1)
      if (last && last.bytes + bytes <= answerBytes) {
        last.names.push(...names)
        last.bytes += bytes
      } else groups.push({ names: [...names], bytes })
    }
    return groups.map(({ names }) => ({
      ...{ window: current, dimensions, metrics, only: [inList(dimension, names), ...only] },
      longest: Math.max(...names.map((name) => Buffer.byteLength(JSON.stringify(name)))),
      rows: parts.length * sources * names.length,
    }))
  }
  const questions: (Question & { take: (report: Report | undefined) => void })[] = []
  const eventCount = ['eventCount']
  const perGoal = table(parts.length)
  const goalsBefore = new Map<string, number>()
  if (reached) {
    for (const [name, window] of [
      ['now', current],
      ['before', previous],
    ] as const) {
      const day = dayOf(window)
      questions.push({
        ...{ window, dimensions: ['date', channelField], metrics: eventCount, only: reached },
        rows: size * sources,
        take: (report) => {
          for (const { by, metric } of read(report))
            days.add(name, position(by(1)), 'goals', day(by(0)), whole(metric(0)))
        },
      })
    }
    for (const question of named(goalNames, (name) => [name], 'eventName', eventCount))
      questions.push({
        ...question,
        take: (report) => {
          for (const { by, metric } of read(report))
            perGoal.add(by(2), position(by(1)), 'goals', partOf(by(0)), whole(metric(0)))
        },
      })
    questions.push({
      ...{ window: previous, dimensions: [channelField, 'eventName'], metrics: eventCount },
      ...{ only: reached, rows: sources * goals.length },
      take: (report) => {
        for (const { by, metric } of read(report)) {
          const key = JSON.stringify([by(1), position(by(0))])
          goalsBefore.set(key, (goalsBefore.get(key) ?? 0) + whole(metric(0)))
        }
      },
    })
  }
  const perPage = table(parts.length)
  const pathOf = (raw: string) => label.path(raw) ?? invalid()
  const pages = [...variants.values()]
  for (const question of named(pages, (raw) => raw, 'landingPage', visitMetrics))
    questions.push({
      ...question,
      take: (report) => {
        for (const { by, metric } of read(report)) {
          const [index, channel, path] = [partOf(by(0)), position(by(1)), pathOf(by(2))]
          perPage.add(path, channel, 'visits', index, whole(metric(0)))
          perPage.add(path, channel, 'purchases', index, whole(metric(1)))
          perPage.add(path, channel, 'revenue', index, cents(metric(2)))
        }
      },
    })
  for (const question of reached ? named(pages, (raw) => raw, 'landingPage', eventCount, reached) : [])
    questions.push({
      ...question,
      take: (report) => {
        for (const { by, metric } of read(report))
          perPage.add(pathOf(by(2)), position(by(1)), 'goals', partOf(by(0)), whole(metric(0)))
      },
    })
  const perTerm = table(parts.length)
  for (const question of named(terms, (raw) => [raw], 'searchTerm', eventCount))
    questions.push({
      ...question,
      take: (report) => {
        for (const { by, metric } of read(report))
          perTerm.add(
            label.name(by(2)) ?? '',
            position(by(1)),
            'visits',
            partOf(by(0)),
            whole(metric(0)),
          )
      },
    })
  const perService = table(parts.length)
  questions.push({
    ...{ window: current, dimensions: [field, channelField, 'sessionSource'], metrics: ['sessions'] },
    // Sources are compared without regard to case. A few services share few channels.
    only: [{ filter: { fieldName: 'sessionSource', inListFilter: { values: aiSources } } }],
    rows: parts.length * 40,
    take: (report) => {
      for (const { by, metric } of read(report)) {
        const service = aiService(by(2))
        if (service)
          perService.add(service.id, position(by(1)), 'visits', partOf(by(0)), whole(metric(0)))
      }
    },
  })
  const answers = await ask(questions)
  questions.forEach(({ take }, index) => take(answers[index]))

  const currency = nowByDay?.metadata?.currencyCode
  const termNames = [...new Set(terms.map((raw) => label.name(raw) ?? ''))]
  const everyChannel = [...channels.keys(), null]
  const reading = (most: number, searches: number) =>
    GoalReading.parse({
      unit,
      currency: currency && /^[A-Z]{3}$/.test(currency) ? currency : null,
      withheld,
      listed: !!marked,
      events: offered.slice(0, 300),
      channels,
      daily: everyChannel.flatMap((channel) => {
        const of = (name: string) => days.of(name).find((row) => row.channel === channel)?.row
        const [now, before] = [of('now'), of('before')]
        return now || before || channel !== null
          ? [{ channel, now: now ?? {}, before: before ?? {} }]
          : []
      }),
      goals: goalNames.map((event) => ({
        event,
        channels: everyChannel.flatMap((channel) => {
          const now = perGoal.of(event).find((row) => row.channel === channel)?.row.goals
          const before = goalsBefore.get(JSON.stringify([event, channel])) ?? 0
          return now || before ? [{ channel, ...(now && { now }), before }] : []
        }),
      })),
      pages: [...variants.keys()].slice(0, most).map((path) => ({
        path,
        channels: perPage.of(path).map(({ channel, row }) => ({ channel, ...row })),
      })),
      searches: termNames.slice(0, searches).map((term) => ({
        term,
        channels: perTerm.of(term).map(({ channel, row }) => ({ channel, now: row.visits ?? [] })),
      })),
      services: [...new Set(aiSources.flatMap((raw) => aiService(raw)?.id ?? []))].flatMap((id) =>
        perService.of(id).map(({ channel, row }) => ({ id, channel, visits: row.visits ?? [] })),
      ),
    })
  // Long lists of pages give way before the rest.
  for (const [most, searches] of [
    [topPages, topTerms],
    [12, 15],
    [6, 5],
  ] as const) {
    const value = reading(most, searches)
    if (stored(value) <= storedBytes) return value
  }
  return invalid()
}
