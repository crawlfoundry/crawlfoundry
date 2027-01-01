import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto'
import { digest } from '../digest.ts'

export const contexts = {
  origin: 'connect-mail-origin/v1',
  call: 'connect-link/v1',
  reply: 'connect-link-reply/v1',
  pair: 'connect-link-pair/v1',
  renew: 'connect-link-renew/v1',
  right: 'connect-link-right/v1',
  use: 'connect-link-use/v1',
} as const
type Context = (typeof contexts)[keyof typeof contexts]
// Sorted keys: reading a message may change the order of its fields, never its meaning.
const sorted = (_: string, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
    : value
const bytes = (context: Context, value: unknown) => Buffer.from(JSON.stringify([context, value], sorted))

export const keyHash = (publicKey: string, context: string = contexts.call) =>
  digest(JSON.stringify([context, publicKey]))

export function identity(secret?: string) {
  const privateKey = secret
    ? createPrivateKey({ key: Buffer.from(secret, 'base64url'), format: 'der', type: 'pkcs8' })
    : generateKeyPairSync('ed25519').privateKey
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Invalid Connect key')
  const publicKey = createPublicKey(privateKey)
    .export({ format: 'der', type: 'spki' })
    .toString('base64url')
  return { privateKey, publicKey, keyHash: keyHash(publicKey) }
}
export type Identity = ReturnType<typeof identity>
export const exportKey = (key: KeyObject) =>
  key.export({ format: 'der', type: 'pkcs8' }).toString('base64url')

export function signed(key: Pick<Identity, 'privateKey'>, context: Context, value: unknown) {
  return sign(null, bytes(context, value), key.privateKey).toString('base64url')
}
export function verified(publicKey: string, context: Context, value: unknown, signature: string) {
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKey, 'base64url'),
      type: 'spki',
      format: 'der',
    })
    return (
      key.asymmetricKeyType === 'ed25519' &&
      verify(null, bytes(context, value), key, Buffer.from(signature, 'base64url'))
    )
  } catch {
    return false
  }
}
