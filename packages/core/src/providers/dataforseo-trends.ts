import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { trendLimit, type TrendMonth } from '@crawlfoundry/contracts/agent/search-trends'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { decimal, scale, units } from '../amount.ts'
import { products } from './dataforseo-products.ts'
import type { Call } from './dataforseo-call.ts'

// Monthly searches of keywords since 2019.
// https://docs.dataforseo.com/v3/dataforseo_labs/google/historical_search_volume/live/

export const TrendRequest = z.strictObject({
  product: z.literal('searchHistory'),
  keywords: z.array(z.string().min(1)).min(1).max(trendLimit),
})
export type TrendRequest = z.infer<typeof TrendRequest>
export const asksTrends = <T extends { product: string }>(request: T): request is T & TrendRequest =>
  request.product === 'searchHistory'

export type Courses = { kind: 'courses'; rows: { phrase: string; months: TrendMonth[] }[] }

const count = z.int().nonnegative()
const market = { location_code: z.int().nullish(), language_code: z.string().nullish() }
const row = z.object({
  ...market,
  keyword: z.string().trim().min(1).max(512),
  keyword_info: z
    .object({
      monthly_searches: z
        .array(
          z.object({
            year: z.int().min(2000).max(2100),
            month: z.int().min(1).max(12),
            search_volume: count.nullable(),
          }),
        )
        .max(400)
        .nullish(),
    })
    .nullish(),
})
const group = z.object({
  ...market,
  items_count: count,
  items: z.array(z.unknown()).max(trendLimit).nullable(),
})
// One value a month, oldest first. A month that has not ended is no value yet.
function monthsOf(raw: z.infer<typeof row>): TrendMonth[] {
  const now = new Date().toISOString().slice(0, 7)
  const months = new Map<string, number>()
  const conflicts = new Set<string>()
  for (const { year, month, search_volume } of raw.keyword_info?.monthly_searches ?? []) {
    const name = `${year}-${String(month).padStart(2, '0')}`
    if (search_volume === null || name >= now || conflicts.has(name)) continue
    if (months.has(name) && months.get(name) !== search_volume) {
      conflicts.add(name)
      months.delete(name)
    } else months.set(name, search_volume)
  }
  return [...months].sort(([a], [b]) => a.localeCompare(b)).map(([month, volume]) => ({ month, volume }))
}

export function trendCall({ product, keywords }: TrendRequest): Call {
  const { baseUsd, rowUsd, metadata, path } = products[product]
  // Neither is asked for. The second one would double the price.
  const extras = { include_serp_info: false, include_clickstream_data: false }
  return {
    maximumUsd: decimal(units(baseUsd) + units(rowUsd) * BigInt(keywords.length), scale),
    payload: (where) => ({ keywords, ...where, ...extras }),
    matches: (sent, data) =>
      Object.entries({ ...metadata, ...sent }).every(
        ([name, value]) =>
          isDeepStrictEqual(data[name], value) ||
          (Object.hasOwn(extras, name) && data[name] === undefined),
      ),
    paths: ['v3/' + path],
    read(result, where) {
      const other = (value: z.infer<z.ZodObject<typeof market>>) =>
        (value.location_code != null && value.location_code !== where.location_code) ||
        (value.language_code != null && value.language_code !== where.language_code)
      const wanted = new Map(keywords.map((phrase) => [normalize(phrase), phrase]))
      const rows = new Map<string, TrendMonth[]>()
      if (result !== null) {
        const found = group.safeParse(result).data
        if (!found || other(found) || found.items_count !== (found.items?.length ?? 0)) return
        for (const item of found.items ?? []) {
          const read = row.safeParse(item).data
          const phrase = read && wanted.get(normalize(read.keyword))
          if (!read || !phrase || other(read) || rows.has(phrase)) return
          rows.set(phrase, monthsOf(read))
        }
      }
      // A keyword the supplier does not know is stored as asked, so it is not bought again.
      const all = keywords.map((phrase) => ({ phrase, months: rows.get(phrase) ?? [] }))
      return { kind: 'courses', rows: all }
    },
  }
}
