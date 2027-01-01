import type { RefusalReason } from '@crawlfoundry/contracts/connect-link'
import { ProviderError } from '../fault.ts'
import { apiRoot, products } from '../providers/dataforseo-products.ts'
import type { Transport } from '../providers/provider-http.ts'
import { clientOf, LinkSecret, type Client } from './account.ts'

export type CheckRelay = Pick<Client, 'open' | 'part'> & Partial<Pick<Client, 'questionSources'>>

// Quotes need the terms only. The worker opens the key on its first signed call.
export function checkRelay(password: string): CheckRelay {
  const client = () => clientOf(password, LinkSecret.parse(JSON.parse(password)))
  return {
    questionSources: (ai, signal) => client().questionSources(ai, signal),
    open: (order) => client().open(order),
    part: (call, again) => client().part(call, again),
  }
}

export function checkRefusal(reason: RefusalReason) {
  switch (reason) {
    case 'link':
      return 'revoked'
    case 'price':
    case 'changed':
      return 'tariff'
    case 'balance':
      return 'balance'
    case 'busy':
    case 'supplier':
      return 'busy'
    case 'unknown':
      return 'late'
    case 'invalid':
      return 'rejected'
    case 'blocked':
    case 'budget':
    case 'limit':
    case 'closed':
      return 'blocked'
  }
}

// Translate the confirmed reservation into the account response read by
// nativeMarket. The relay checks the actual supplier tariff before each part.
function reservation(usd: string, path: string) {
  const item = Object.values(products).find((p) => p.path === path)
  if (!item || item.metadata.api !== 'backlinks') throw new ProviderError('setup')
  const priority_normal = [
    { cost_type: 'per_request', cost: Number(item.baseUsd) },
    { cost_type: 'per_result', cost: Number(item.rowUsd) },
  ]
  const price = { backlinks: { [item.metadata.function]: { live: { priority_normal } } } }
  const free = { status_code: 20000, cost: 0 }
  const account = { price, money: { balance: Number(usd) } }
  return JSON.stringify({ ...free, tasks: [{ ...free, result: [account] }] })
}

// A check has one reservation. Each recorded call owns one number until
// settlement. A lost reply can only be fetched, even after a worker restart.
export function checkPart(
  relay: CheckRelay,
  operation: string,
  usd: string,
  path: string,
  number: () => number | undefined,
  replay: boolean,
) {
  let failure: ReturnType<typeof checkRefusal> | undefined
  let used = false
  const send: Transport = async ({ method, url, body }) => {
    if (method === 'GET' && url === apiRoot + 'appendix/user_data') return reservation(usd, path)
    const part = number()
    if (used || !part || method !== 'POST' || url !== apiRoot + path || !body)
      throw new ProviderError('access')
    used = true
    const fetch = { action: 'fetch', operation, part } as const
    let reply = replay
      ? await relay.part(fetch)
      : await relay.part({ action: 'send', operation, part, path, body: JSON.parse(body) }, () =>
          Promise.resolve(false),
        )
    const collecting = replay || reply.state === 'pending'
    if (reply.state === 'pending') reply = await relay.part(fetch)
    if (reply.state === 'answered') return reply.answer
    if (reply.state === 'refused') {
      const reason = checkRefusal(reply.reason)
      if (!collecting || reason !== 'busy') failure = reason
    } else if (reply.state === 'failed') failure = reply.free ? 'busy' : 'rejected'
    else if (reply.state === 'lost') failure = 'late'
    throw new ProviderError('unavailable')
  }
  return { send, failure: () => failure }
}
