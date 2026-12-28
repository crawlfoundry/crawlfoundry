// Where the installation reaches Crawl Foundry and whose signature it accepts.
import { z } from 'zod'
import { asJson, providerHttp, ProviderResponse } from '../providers/provider-http.ts'
import { RelayUnavailable, type Post } from './client.ts'

const relayOrigin = 'https://connect.crawlfoundry.com'
export const cloudOrigin = 'https://app.crawlfoundry.com'
// The public keys of the relay, the current one and its successor. Without one
// no reply can be verified, so Connect stays unavailable.
const relayKeys: readonly string[] = ['MCowBQYDK2VwAyEAJxl2dh_Uz2rfTGSlNeiWXxnKBzzs_bFwbcblP1zaWy4']

const Keys = z.array(z.string().min(40).max(200)).max(4)
// Both can be replaced together for a test relay, never one of them alone.
export function relayEndpoint(env: NodeJS.ProcessEnv = process.env) {
  const own = env.CF_CONNECT_RELAY
  return own
    ? {
        origin: new URL(own).origin,
        cloud: env.CF_CONNECT_CLOUD ?? cloudOrigin,
        keys: Keys.parse(env.CF_CONNECT_RELAY_KEYS?.split(',') ?? []),
      }
    : { origin: relayOrigin, cloud: cloudOrigin, keys: [...relayKeys] }
}
// An answer travels as text inside the signed reply.
const replyBytes = 16 * 1024 * 1024
export function relayPost(origin = relayEndpoint().origin): Post {
  const send = providerHttp(
    origin.startsWith('http://') ? origin : undefined,
    110_000,
    false,
    undefined,
    replyBytes,
  )
  return async (path, body, signal) => {
    try {
      const raw = await send({ method: 'POST', url: origin + path, ...asJson(body), signal })
      return { status: 200, body: JSON.parse(raw) as unknown }
    } catch (error) {
      if (error instanceof ProviderResponse && error.status === 400) return { status: 400, body: null }
      throw new RelayUnavailable('no reply')
    }
  }
}
