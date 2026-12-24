import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { Headers } from './provider.ts'

export const bodyDigest = (body: string) => createHash('sha256').update(body, 'utf8').digest('hex')
export const deliveryWindow = 300_000

// Standard Webhooks: HMAC-SHA256 over id.timestamp.body with the decoded secret.
export function signStandard(secret: string, id: string, seconds: number, body: string) {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
  return 'v1,' + createHmac('sha256', key).update(`${id}.${seconds}.${body}`).digest('base64')
}
export function same(a: string, b: string) {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}
// The delivery ID when the message is genuine and fresh.
export function openStandard(secret: string, headers: Headers, body: string, now: number) {
  const id = headers.get('webhook-id')
  const stamp = headers.get('webhook-timestamp')
  const given = headers.get('webhook-signature')
  if (!id || id.length > 200 || !stamp || !/^\d{1,12}$/.test(stamp) || !given || given.length > 4096)
    return undefined
  const seconds = Number(stamp)
  if (Math.abs(now - seconds * 1000) > deliveryWindow) return undefined
  const expected = signStandard(secret, id, seconds, body)
  // Several signatures are allowed while the provider rotates the secret.
  return given.split(' ').some((signature) => same(signature, expected)) ? id : undefined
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
