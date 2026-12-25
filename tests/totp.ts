import { createHmac } from 'node:crypto'

// What an authenticator app shows (RFC 6238).
export function totp(key: string, at = Date.now()) {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const bits = [...key].map((c) => letters.indexOf(c).toString(2).padStart(5, '0')).join('')
  const bytes = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000)))
  const mac = createHmac('sha1', bytes).update(counter).digest()
  const code = (mac.readUInt32BE(mac[19]! & 15) & 0x7fffffff) % 1_000_000
  return String(code).padStart(6, '0')
}
