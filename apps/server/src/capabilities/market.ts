import type { z } from 'zod'
import type { Interval, Missing } from '@crawlfoundry/contracts/agent/common'
import type { FileReady } from '@crawlfoundry/contracts/agent/items'
import { basisOf } from '@crawlfoundry/contracts/agent/market'
import type { Window } from '@crawlfoundry/contracts/analytics'
import type { ProfileModule } from '@crawlfoundry/contracts/domain-profile'
import type { ExportFormat } from '@crawlfoundry/contracts/exports'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain, marketNames } from '@crawlfoundry/contracts/market-domain'
import type { InsightPart } from '@crawlfoundry/contracts/market-insights'
import { dataDays, Fault } from '@crawlfoundry/core'
import { withheldMarket } from '@crawlfoundry/core/market-access'
import { StorageError } from '@crawlfoundry/database'
import { programInput } from '../transport.ts'
import { wrong } from './execute.ts'
import { asFile } from './items.ts'
import { periodOf, reach } from './paging.ts'
import type { Answer, Call } from './registry.ts'

// What the domain, competitor and backlink capabilities share. They read what the views of the
// app read, never buy, and say why a value is missing.

export const own = ({ site }: Call) => marketDomain(site.domain)
type Place = { market?: Market['market'] | undefined; language?: Market['language'] | undefined }
// The market of the website unless both parts of another one are given.
export function marketOf({ market, language }: Place): Market | undefined {
  if (!market && !language) return undefined
  if (!market || !language) throw wrong(market ? 'language' : 'market', 'required')
  return { market, language, device: 'desktop', engine: 'google', location: null }
}
// de-at means Austria in German.
export function placeOf(key: string) {
  const [market = '', language = ''] = key.split('@')[0]!.split('-')
  return { market: market.toUpperCase(), language }
}
// The services take the number of rows already read, which is what they answer as next.
export function paging({ page, channel }: Call, most: number = channel === 'mcp' ? 100 : 500) {
  if (page.after !== null && !/^[1-9]\d{0,5}$/.test(page.after)) throw wrong('cursor', 'invalid_value')
  return { limit: Math.min(page.limit, most), ...(page.after !== null && { cursor: page.after }) }
}
export function range(name: string, min: number | undefined, max: number | undefined) {
  if (min === undefined && max === undefined) return undefined
  if (min !== undefined && max !== undefined && min > max) throw wrong(name + 'Max', 'too_small')
  return { ...(min !== undefined && { min }), ...(max !== undefined && { max }) }
}
// A sort name that belongs to another view of the same tool.
export function sortIn<T extends string>(names: readonly T[], by: string): T {
  const found = names.find((name) => name === by)
  if (!found) throw wrong('sort', 'invalid_value', names)
  return found
}

// Estimates carry no digits nobody can use.
export const short = <T extends number | null>(value: T): T =>
  (value === null ? null : Math.round(value * 10) / 10) as T
export const portion = <T extends number | null>(value: T): T =>
  (value === null ? null : Math.round(value * 1000) / 1000) as T
export const time = (day: string | null | undefined) => (day ? Date.parse(day) : null)
export const newest = (days: readonly (string | null | undefined)[]) =>
  time(
    days
      .filter((day) => day !== null && day !== undefined)
      .sort()
      .at(-1),
  )
export const basis = (parts: readonly { part: InsightPart; day: string }[]) =>
  parts.map(({ part, day }) => ({ part: basisOf[part], day }))

// Why fields are empty: bought for the app and not for this way, or never fetched. An answer that
// would hold nothing but withheld data is refused.
type Empty = Record<string, readonly ProfileModule[] | false>
export async function lacking(
  { db, actor, site }: Call,
  group: 'keywords' | 'backlinks',
  domains: readonly string[],
  empty: Empty,
  nothing: boolean,
): Promise<Missing[]> {
  const fields = Object.entries(empty).flatMap(([name, modules]) => (modules ? [{ name, modules }] : []))
  if (!fields.length || !domains.length) return []
  const names = domains.flatMap((domain) => marketNames(domain))
  const held = new Set(
    (await withheldMarket(db, actor, site.id, group, names)).map(({ module }) => module),
  )
  const kept = fields.filter(({ modules }) => modules.some((module) => held.has(module)))
  if (nothing && kept.length) throw new Fault('not_shared')
  const rest = fields.filter((field) => !kept.includes(field))
  return [
    ...(kept.length ? [{ fields: kept.map(({ name }) => name), reason: 'not_shared' as const }] : []),
    ...(rest.length ? [{ fields: rest.map(({ name }) => name), reason: 'not_measured' as const }] : []),
  ]
}
// The last day with bought data about the domain in question.
export const lastList =
  (group: 'keywords' | 'backlinks') =>
  ({ db, actor, site }: Call, { domain }: Record<string, unknown>) =>
    dataDays.lastSaved(
      ...([db, actor, site.id] as const),
      typeof domain === 'string' ? domain : marketDomain(site.domain),
      group,
    )
// Why the same phrase can have other figures elsewhere.
export const listed =
  'volume, difficulty and intent are those of the saved lists on their day, so another list can name others. Where research_metrics names figures, those count.'
// The days of a comparison between saved lists, if the caller named any.
export const daysOf = (call: Call, asked: Parameters<typeof periodOf>[1]) =>
  asked.period || asked.from || asked.to ? periodOf(call, asked, '3m', reach.open).period : undefined
type Lists = {
  earlier: { day: string } | null
  later: { day: string } | null
  unknown: string | null
}
// The days between the lists that were compared, and an empty answer that does not read like
// nothing changed.
export const comparedLists = ({ earlier, later, unknown }: Lists, proven: string[]) => ({
  ...(earlier && later && { period: { period: { from: earlier.day, to: later.day } } }),
  gap:
    later && unknown
      ? [{ fields: earlier ? proven : ['items', 'counts'], reason: 'no_comparison' as const }]
      : [],
})
// Nothing to work with. Says so differently when it was bought and may not leave on this way.
export async function nothing(
  call: Call,
  group: 'keywords' | 'backlinks',
  domains: readonly string[],
  modules: readonly ProfileModule[],
): Promise<never> {
  await lacking(call, group, domains, { items: modules }, true)
  throw new Fault('not_found')
}
// Saved lists that exist and are left out, because they may not leave on this way.
export async function keptLists(
  { db, actor, site }: Call,
  group: 'keywords' | 'backlinks',
): Promise<Missing[]> {
  const held = await withheldMarket(db, actor, site.id, group, null)
  return held.length ? [{ fields: ['items'], reason: 'not_shared' }] : []
}
// A part of the website that is switched off, or closed to this connection, leaves the rest.
export async function unlessClosed<T>(load: Promise<T>): Promise<T | null> {
  try {
    return await load
  } catch (error) {
    if ((error instanceof Fault || error instanceof StorageError) && error.code === 'forbidden')
      return null
    throw error
  }
}

// ---------------------------------------------------------------- series
const days = ({ from, to }: Window) => (Date.parse(to) - Date.parse(from)) / 86400000 + 1
export function intervalFor(period: Window, wanted: Interval | undefined): Interval {
  const length = days(period)
  if (wanted === 'day' && length > 100) throw wrong('interval', 'too_long')
  return wanted ?? (length <= 31 ? 'day' : length <= 190 ? 'week' : 'month')
}
function bucket(day: string, interval: Interval) {
  if (interval === 'day') return day
  if (interval === 'month') return day.slice(0, 7)
  const monday = new Date(day)
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7))
  return monday.toISOString().slice(0, 10)
}
// Fewer points: the last one of each week or month, or their sum for what came and went.
export function thin<T extends { day: string }>(
  points: readonly T[],
  interval: Interval,
  join: (sum: T, next: T) => T,
): T[] {
  const kept = new Map<string, T>()
  for (const point of points) {
    const key = bucket(point.day, interval)
    const before = kept.get(key)
    kept.set(key, before ? join(before, point) : point)
  }
  return [...kept.values()]
}

// ---------------------------------------------------------------- files
// One way of an export: the input of the list it belongs to and the query its service reads.
// A filter of another list is refused, never ignored.
export type FileWay = (call: Call, given: Record<string, unknown>) => Record<string, unknown>
export const fileOf =
  <S extends z.ZodObject>(
    schema: S,
    query: (call: Call, value: z.output<S>) => Record<string, unknown>,
  ): FileWay =>
  (call, given) =>
    query(call, programInput(schema, given))
export function written(
  call: Call,
  kind: string,
  way: FileWay,
  { format, ...given }: { format?: ExportFormat | undefined } & Record<string, unknown>,
) {
  const filter = way(call, given)
  // The file reads every page itself.
  for (const name of ['limit', 'cursor', 'page', 'size']) delete filter[name]
  const plain = JSON.parse(JSON.stringify(filter)) as Record<string, unknown>
  return asFile(call, kind, format, plain)
}
export async function exported(
  call: Call,
  kind: string,
  way: FileWay,
  { format, ...given }: { format?: ExportFormat | undefined } & Record<string, unknown>,
  // Whose lists the file reads. null: any list of the website.
  group: 'keywords' | 'backlinks',
  domain: string | null,
): Promise<Answer<z.output<typeof FileReady>>> {
  const data = await written(call, kind, way, { format, ...given })
  const names = domain === null ? null : marketNames(domain)
  const held = await withheldMarket(call.db, call.actor, call.site.id, group, names)
  if (held.length && !data.rows) throw new Fault('not_shared')
  return { data, missing: held.length ? [{ fields: ['rows'], reason: 'not_shared' }] : [] }
}
