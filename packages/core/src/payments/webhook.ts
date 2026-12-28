import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { Headers } from './provider.ts'

export const bodyDigest = (body: string) => createHash('sha256').update(body, 'utf8').digest('hex')
export const deliveryWindow = 300_000

function signature(key: string | Buffer, id: string, seconds: number, body: string) {
  return 'v1,' + createHmac('sha256', key).update(`${id}.${seconds}.${body}`).digest('base64')
}
// Standard Webhooks uses the decoded secret. Reject malformed base64 instead of truncating it.
export function signStandard(secret: string, id: string, seconds: number, body: string) {
  const key = Buffer.from(atob(secret.replace(/^whsec_/, '')), 'latin1')
  if (!key.length) throw new Error('Empty webhook key')
  return signature(key, id, seconds, body)
}
export function same(a: string, b: string) {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}
// The delivery ID when the message is genuine and fresh.
export function openPolar(secret: string, headers: Headers, body: string, now: number) {
  const id = headers.get('webhook-id')
  const stamp = headers.get('webhook-timestamp')
  const given = headers.get('webhook-signature')
  if (!id || id.length > 200 || !stamp || !/^\d{1,12}$/.test(stamp) || !given || given.length > 4096)
    return undefined
  const seconds = Number(stamp)
  if (Math.abs(now - seconds * 1000) > deliveryWindow) return undefined
  if (!secret) return undefined
  // Polar's SDK accepts both Standard Webhooks and the full UTF-8 secret used by
  // older endpoints and the CLI. The signature must cover the original request body.
  const matches = (expected: string) => given.split(' ').some((value) => same(value, expected))
  if (matches(signature(secret, id, seconds, body))) return id
  try {
    return matches(signStandard(secret, id, seconds, body)) ? id : undefined
  } catch {
    return undefined
  }
}

// Stripe: HMAC-SHA256 over timestamp.body with the secret exactly as it is shown.
export function signStripe(secret: string, seconds: number, body: string) {
  return createHmac('sha256', secret).update(`${seconds}.${body}`).digest('hex')
}
export function openStripe(secret: string, headers: Headers, body: string, now: number) {
  const given = headers.get('stripe-signature')
  if (!given || given.length > 4096) return false
  const parts = given.split(',').map((part) => part.split('='))
  const stamp = parts.find(([name]) => name === 't')?.[1]
  if (!stamp || !/^\d{1,12}$/.test(stamp)) return false
  if (Math.abs(now - Number(stamp) * 1000) > deliveryWindow) return false
  const expected = signStripe(secret, Number(stamp), body)
  // Other entries of the header are unsigned hints. While the secret is being
  // replaced there is one v1 entry for each.
  return parts.some(([name, value]) => name === 'v1' && !!value && same(value, expected))
}
