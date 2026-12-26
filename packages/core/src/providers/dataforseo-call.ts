import type { LookedUp } from './dataforseo-serps.ts'
import type { Figures } from './dataforseo-bulk.ts'
import type { Courses } from './dataforseo-trends.ts'
import type { Listing, Reviews } from './dataforseo-business.ts'

// What a request that belongs to no research may bring.
export type Bought = LookedUp | Figures | Courses | Listing | Reviews
export type Where = { location_code: number; language_code: string }

// Everything the engine needs to know about such a request (keyword-discovery-runner.ts).
export type Call = {
  maximumUsd: string
  payload: (where: Where) => Record<string, unknown>
  // The answer repeats the request. It may leave out an option, never change one.
  matches: (sent: Record<string, unknown>, data: Record<string, unknown>) => boolean
  // Paths the answer may name.
  paths: string[]
  // The supplier only takes the order. The result is fetched for free, about a minute later.
  later?: true
  // result: null when the supplier found nothing. undefined: paid, but not readable.
  read: (result: unknown, where: Where, domain: string | undefined) => Bought | undefined
}
