import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { ProviderError } from '../fault.ts'
import {
  asJson,
  providerHttp,
  ProviderResponse,
  type ProviderRequest,
  type Transport,
} from './provider-http.ts'

// SE Ranking Data API (https://seranking.com/api). The key travels in the header only.
export const seRankingRoot = 'https://api.seranking.com/v1/'
const sign = (key: string) => ({ authorization: 'Token ' + key })

// The supplier counts requests of a key in a rolling second, one for trial accounts and ten for others
// (https://seranking.com/api/rate-limits/). One request per key starts every 1.1 seconds.
const spacing = 1100
const balanceUrl = seRankingRoot + 'account/subscription'
const patience = [2000, 4000]
const clock = { now: () => performance.now(), wait: (ms: number) => delay(ms) }
export function seRankingPace({ now, wait }: typeof clock) {
  const turns = new Map<string, Promise<number>>()
  // The connection opens after the wait, so its time limit does not run before.
  return (open: () => Transport): Transport =>
    async (request) => {
      const key = request.headers?.authorization ?? ''
      const turn = () => {
        const mine = (turns.get(key) ?? Promise.resolve(-spacing)).then(async (last) => {
          const rest = last + spacing - now()
          if (rest > 0) await wait(rest)
          return now()
        })
        turns.set(key, mine)
        return mine
      }
      // Only the free question about the balance may be asked again.
      for (const pause of request.url === balanceUrl ? patience : []) {
        await turn()
        try {
          return await open()(request)
        } catch (error) {
          if (!(error instanceof ProviderResponse) || error.status !== 429) throw error
        }
        await wait(pause)
      }
      await turn()
      return open()(request)
    }
}
// One pace for all purchases and checks of this process.
const paced = seRankingPace(clock)
export const seRankingHttp = (timeout?: number, maximumBytes?: number, ready?: () => Promise<boolean>) =>
  paced(() => providerHttp(undefined, timeout, true, ready, maximumBytes))

const Subscription = z.object({
  subscription_info: z.object({
    status: z.string().max(40),
    units_left: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }),
})
// The free balance of the account, the only receipt this supplier gives. Costs nothing.
export async function seRankingBalance(send: Transport, key: string) {
  const raw = await send({
    method: 'GET',
    url: balanceUrl,
    headers: sign(key),
  })
  try {
    const { status, units_left: left } = Subscription.parse(JSON.parse(raw)).subscription_info
    return { active: status === 'active' && left > 0, left: Math.floor(left) }
  } catch {
    throw new ProviderError('invalid')
  }
}

// What a request used, from the balance before and after it. Other work with the same account can only
// lower the balance further, so a request is never charged above its maximum.
export const seRankingReceipt = (
  most: number,
  { before, after }: { before: number; after: number },
) => ({
  carriedOut: after < before,
  units: Math.min(Math.max(0, before - after), most),
})

// What became of one paid request. refused: the supplier answered with a refusal, which it never
// charges. lost: nobody knows whether it was carried out, only the balance tells. tooLarge: status
// 244, the website is too large. Successful answers cost credits, so here too the balance decides.
export type SeRankingAnswer =
  | { state: 'answered'; raw: string }
  | { state: 'refused'; status: number }
  | { state: 'lost'; tooLarge?: true }
export async function seRankingPost(
  send: Transport,
  key: string,
  path: string,
  body: unknown,
): Promise<SeRankingAnswer> {
  const { headers, ...content } = asJson(body)
  return ask(send, {
    ...{ method: 'POST', url: seRankingRoot + path, ...content },
    headers: { ...headers, ...sign(key) },
  })
}
export const seRankingGet = (send: Transport, key: string, path: string, query: URLSearchParams) =>
  ask(send, {
    method: 'GET',
    url: seRankingRoot + path + '?' + query.toString(),
    headers: sign(key),
  })
async function ask(send: Transport, request: ProviderRequest): Promise<SeRankingAnswer> {
  try {
    return { state: 'answered', raw: await send(request) }
  } catch (error) {
    if (!(error instanceof ProviderResponse)) return { state: 'lost' }
    if (error.status === 244) return { state: 'lost', tooLarge: true }
    // Behind an error of the server the request may still have been carried out.
    return error.status >= 400 && error.status < 500
      ? { state: 'refused', status: error.status }
      : { state: 'lost' }
  }
}

// A value beside the ones a row needs. Missing or unreadable, it is null and the row stays.
export const aside = <T extends z.ZodType>(value: T) => value.nullable().catch(null)
// Reads a paid list row by row. An unreadable row or a second one with the same key is left out
// and counted. Null: the answer has rows, but not one of them is readable.
export function readRows<T>(raw: unknown, most: number, row: z.ZodType<T>, keyOf?: (row: T) => string) {
  const all = z
    .array(z.unknown())
    .parse(raw === null ? [] : raw)
    .slice(0, most)
  const seen = new Set<string>()
  const rows: T[] = []
  for (const item of all) {
    const read = row.safeParse(item)
    if (!read.success) continue
    const key = keyOf?.(read.data)
    if (key !== undefined && seen.has(key)) continue
    if (key !== undefined) seen.add(key)
    rows.push(read.data)
  }
  return all.length && !rows.length ? null : { rows, skipped: all.length - rows.length }
}
