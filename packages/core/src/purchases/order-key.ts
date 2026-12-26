import { digest } from '../digest.ts'

// One idempotency key per order of a purchase, from its key and a name for the order.
export function orderKey(key: string, name: unknown) {
  const hex = digest(JSON.stringify([key, name]))
  const parts = [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), 'a' + hex.slice(17, 20)]
  return [...parts, hex.slice(20, 32)].join('-')
}
