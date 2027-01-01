// AI answers from the balance at Crawl Foundry. The adapters of the suppliers stay unchanged and only
// receive another transport. It also knows for certain when a request was never carried out.
import { ProviderError } from '../fault.ts'
import { apiRoot, organicLiveMs, products } from '../providers/dataforseo-products.ts'
import type { Transport } from '../providers/provider-http.ts'
import { clientOf, LinkSecret, type Client } from './account.ts'
import { chatUrl, RelayUnavailable } from './client.ts'
import type { RefusalReason } from '@crawlfoundry/contracts/connect-link'

export type AnswerSeller = 'dataforseo' | 'openrouter'
// Stored by the database before anything is sent.
export type AnswerPart = { operation: string; part: number }
export type AnswerPlace = AnswerPart & { usd: string; maximumCents: number; priceVersion: number }
// Nothing was bought. The receipt names the reason in the words of the run.
type Unbought = { issue: 'unavailable' | 'invalid' | 'access'; receipt: Record<string, unknown> }

// Leave time to store the answer before recovery.
const patienceMs = 100_000

const status = (httpStatus: number, issue: Unbought['issue'] = 'unavailable'): Unbought => ({
  issue,
  receipt: { httpStatus },
})
function unbought(reason: RefusalReason): Unbought {
  switch (reason) {
    // Asking again does not help today. `blocked`: nothing is sold now.
    case 'balance':
    case 'limit':
    case 'budget':
    case 'closed':
    case 'blocked':
      return { issue: 'unavailable', receipt: { limit: reason } }
    case 'link':
      return status(403, 'access')
    case 'invalid':
    case 'changed':
      return status(400, 'invalid')
    // A pause for all questions of this account. The next one uses the new price.
    case 'busy':
    case 'price':
    case 'supplier':
    case 'unknown':
      return status(429)
  }
}
// The price or the state of the link changed since the offer.
export const staleAnswer = status(429)

// Tests pass their own client. Nothing else reaches Crawl Foundry.
export function answerAccount(
  password: string,
  client?: Pick<Client, 'open' | 'part'>,
  clock = Date.now,
) {
  const relay = client ?? clientOf(password, LinkSecret.parse(JSON.parse(password)))
  const opened = new Set<string>()

  async function open(seller: AnswerSeller, place: AnswerPlace) {
    const { operation, usd, maximumCents, priceVersion } = place
    const reply = await relay.open({
      operation,
      product: 'visibility',
      supplier: seller,
      usd,
      maximumCents,
      priceVersion,
    })
    if (reply.state === 'refused') return unbought(reply.reason)
    if (opened.size >= 1000) opened.clear()
    opened.add(operation)
    return null
  }

  type Reply = Awaited<ReturnType<Client['part']>>
  // One line stands for one part of an order, so a repetition never buys again.
  function line(run: (request: { path: string; body: unknown }) => Promise<Reply | Unbought>) {
    let nothing: Unbought | undefined
    const send: Transport = async ({ method, url, body }) => {
      const path =
        url === chatUrl ? 'chat/completions' : url.startsWith(apiRoot) ? url.slice(apiRoot.length) : null
      // Other lookups at the supplier have no counterpart here.
      if (method !== 'POST' || !path || body === undefined) throw new ProviderError('unavailable')
      const reply = await run({ path, body: JSON.parse(body) })
      if ('state' in reply && reply.state === 'answered') return reply.answer
      if ('issue' in reply) nothing = reply
      else if (reply.state === 'refused') nothing = unbought(reply.reason)
      else if (reply.state !== 'pending') nothing = { issue: 'unavailable', receipt: {} }
      throw new ProviderError('unavailable')
    }
    return { send, nothing: () => nothing }
  }

  return {
    buy: (seller: AnswerSeller, place: AnswerPlace) =>
      line(async ({ path, body }) => {
        const { operation, part } = place
        const until = clock() + (path === products.liveSerp.path ? organicLiveMs + 30_000 : patienceMs)
        try {
          const refusal = opened.has(operation) ? null : await open(seller, place)
          if (refusal) return refusal
        } catch (error) {
          // Without an order nothing was sent.
          if (error instanceof RelayUnavailable) return { issue: 'unavailable', receipt: {} }
          throw error
        }
        let reply = await relay.part({ action: 'send', operation, part, path, body })
        while (reply.state === 'pending' && clock() < until)
          reply = await relay.part({ action: 'fetch', operation, part })
        if (reply.state === 'refused' && reply.reason === 'unknown') opened.delete(operation)
        return reply
      }),
    // Reads the stored result again. An unknown part was never bought.
    look: ({ operation, part }: AnswerPart) =>
      line(async () => {
        const reply = await relay.part({ action: 'fetch', operation, part })
        if (reply.state !== 'refused') return reply
        return reply.reason === 'unknown' ? { issue: 'unavailable', receipt: {} } : { state: 'pending' }
      }),
  }
}
