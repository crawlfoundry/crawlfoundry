import { z } from 'zod'
import { aiService, aiServices } from '@crawlfoundry/contracts/ai-services'
import { Day, type Window } from '@crawlfoundry/contracts/analytics'
import { aiPageLimit, type AiServiceId, type AiVisits } from '@crawlfoundry/contracts/monitoring'
import { ProviderError } from '../sources.ts'
import { dayMs, windowLength } from './periods.ts'

// Every spelling a tool may store as a source. Filters compare exact values.
export const aiHosts = aiServices.flatMap(({ hosts }) => hosts.flatMap((host) => [host, 'www.' + host]))
export const aiSources = [
  ...new Set<string>(
    aiServices.flatMap(({ name, names, hosts }) => [
      name,
      ...names,
      ...hosts,
      ...hosts.map((host) => 'www.' + host),
    ]),
  ),
]
// Longest list requested per window.
export const aiRowLimit = 100

type Rows = [name: unknown, count: number | null][]
export type AiReading = { sources: Rows; pages: Rows; total?: number }

function sums<K extends string>(rows: Rows, key: (raw: string) => K | undefined) {
  const found = new Map<K, number>()
  for (const [raw, count] of rows) {
    const name = typeof raw === 'string' && count ? key(raw) : undefined
    if (name && count) found.set(name, (found.get(name) ?? 0) + count)
  }
  return found
}
const sum = (values: Iterable<number>) => [...values].reduce((a, b) => a + b, 0)

export function aiDays(period: Window, rows: readonly (readonly [day: string, count: number])[]) {
  const days = Array.from({ length: windowLength(period) }, () => 0)
  const seen = new Set<string>()
  for (const [day, count] of rows) {
    if (!Day.safeParse(day).success || day < period.from || day > period.to || seen.has(day))
      throw new ProviderError('invalid')
    seen.add(day)
    days[(Date.parse(day) - Date.parse(period.from)) / dayMs] = count
  }
  return days
}

// Visits have exactly one source and one first page, so rows may be added up.
export function aiVisits(
  unit: AiVisits['unit'],
  days: number[],
  current: AiReading,
  previous: AiReading | null,
  path: (raw: string) => string | null | undefined,
): AiVisits {
  function read({ sources, pages, total }: AiReading) {
    const services = sums<AiServiceId>(sources, (raw) => aiService(raw)?.id)
    const known = sum(services.values())
    return {
      services,
      pages: sums(pages, (raw) => path(raw) ?? undefined),
      complete: pages.length < aiRowLimit,
      total: Math.max(known, total ?? 0),
    }
  }
  const now = read(current)
  const then = previous && read(previous)
  const ranked = <K extends string>(rows: Map<K, number>) =>
    [...rows].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  return {
    unit,
    value: now.total,
    before: then ? then.total : null,
    days,
    services: ranked(now.services).map(([id, value]) => ({
      id,
      value,
      before: then ? (then.services.get(id) ?? 0) : null,
    })),
    pages: ranked(now.pages)
      .slice(0, aiPageLimit)
      .map(([name, value]) => ({
        path: name,
        value,
        before: then ? (then.pages.get(name) ?? (then.complete ? 0 : null)) : null,
      })),
  }
}

// An addition to the totals. Its failure must not cost the whole measurement.
export async function optional<T>(read: () => Promise<T>, preserveAccess = false) {
  try {
    return await read()
  } catch (error) {
    if (
      preserveAccess &&
      error instanceof ProviderError &&
      (error.issue === 'access' || error.issue === 'quota')
    )
      throw error
    if (error instanceof ProviderError || error instanceof z.ZodError) return null
    throw error
  }
}
