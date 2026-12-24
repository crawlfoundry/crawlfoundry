import { aiServices } from '@crawlfoundry/contracts/ai-services'
import type { AiVisits, PeriodSeries } from '@crawlfoundry/contracts/monitoring'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import type { VisibilitySummary } from '@crawlfoundry/contracts/visibility-summary'

export type Measured = NonNullable<VisibilitySummary['total']>
type Traffic = Extract<PeriodSeries, { kind: 'traffic' }>
type Point = { date: string; value: number }

const dayMs = 86_400_000
// From six months on single days are only noise.
export const byWeek = (days: number) => days >= 180

// The daily counts as chart points, added up to whole weeks in a long period.
export function visitPoints(days: readonly number[], from: string): Point[] {
  const points = days.map((value, index) => ({
    date: new Date(Date.parse(from) + index * dayMs).toISOString().slice(0, 10),
    value,
  }))
  if (!byWeek(days.length)) return points
  const weeks: Point[] = []
  // The incomplete week is the oldest one and stays out, else the line starts with a false low.
  for (let start = points.length % 7; start < points.length; start += 7) {
    const first = points[start]
    if (!first) break
    const value = points.slice(start, start + 7).reduce((sum, point) => sum + point.value, 0)
    weeks.push({ date: first.date, value })
  }
  return weeks
}

// The part of all visits. Arrivals are page views, so they only compare with page views.
export function visitShare(ai: AiVisits, values: Traffic['current']['values']) {
  const all = ai.unit === 'visits' ? values.visits : values.views
  return all && all >= ai.value ? (100 * ai.value) / all : null
}
// The change in whole percent. Without an earlier value there is none.
export const change = (value: number, before: number | null) =>
  before ? Math.round((100 * (value - before)) / before) : null

export const serviceName = (id: AiVisits['services'][number]['id']) =>
  aiServices.find((service) => service.id === id)?.name ?? id

const assistants: Partial<Record<VisibilityProvider, string>> = {
  openai: 'ChatGPT',
  gemini: 'Gemini',
  perplexity: 'Perplexity',
  anthropic: 'Claude',
  google_ai_overview: 'Google AI Overviews',
  google_ai_mode: 'Google AI Mode',
  chatgpt_app: 'ChatGPT-App',
  gemini_app: 'Gemini-App',
}
export const assistantName = ({
  provider,
  model,
}: Pick<Measured['assistants'][number], 'provider' | 'model'>) =>
  (provider && assistants[provider]) ?? model

// The place of a measurement in the chart: its day, with the moment when the day holds several.
// pointLabel in analytics-labels.ts writes it out.
export function pointKey(points: readonly { day: string; at: number }[], index: number) {
  const point = points[index]
  if (!point) return ''
  return points.filter(({ day }) => day === point.day).length > 1
    ? [point.day, point.at, index].join('#')
    : point.day
}

// Measurements of different size only compare as shares.
export function samplePoints(points: VisibilitySummary['points']) {
  const line = (key: 'mentioned' | 'cited') =>
    points.map((point, i) => ({
      date: pointKey(points, i),
      value: point.answers ? (100 * point[key]) / point.answers : 0,
    }))
  return { mentioned: line('mentioned'), cited: line('cited') }
}

const listLength = 5
type Brand = VisibilitySummary['share']['brands'][number]
// The website always stays in its own comparison, also when others fill the list.
export function brandRows(brands: readonly Brand[]) {
  const by = (a: Brand, b: Brand) => (b.mentioned ?? -1) - (a.mentioned ?? -1)
  const own = brands.filter((brand) => brand.id === null)
  const others = brands.filter((brand) => brand.id !== null).sort(by)
  return [...own, ...others.slice(0, listLength - own.length)]
    .sort(by)
    .map((brand) => ({ ...brand, own: brand.id === null, name: brand.brand ?? brand.domain }))
}
export function sourceRows(sources: Measured['sources']) {
  const top = sources.slice(0, listLength)
  const own = sources.find((source) => source.own)
  return !own || top.includes(own) ? top : [...top.slice(0, -1), own]
}
