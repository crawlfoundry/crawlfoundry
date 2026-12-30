import { createPrivateKey, createPublicKey } from 'node:crypto'
import { isIP, BlockList } from 'node:net'
import { z } from 'zod'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { ConnectEnvelope } from '@crawlfoundry/contracts/connect'
import { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { directSettings } from './providers/dataforseo-config.ts'
import { digest } from './digest.ts'

export const AllowedOrigin = outboundPolicy({ isIP, BlockList }).AllowedOrigin.refine((origin) =>
  origin.startsWith('https://'),
)
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/)
const bound = z.strictObject({
  id: z.uuid().toLowerCase(),
  origin: AllowedOrigin,
  epoch: z.uuid(),
  privateKey: z.string().regex(/^[A-Za-z0-9_-]{64}$/),
  payer: OrganizationId,
  agreement: z.strictObject({
    reference: z.uuid(),
    channel: z.literal('connect-wallet-keyword-metrics'),
    validUntil: z.int().positive(),
  }),
  priceVersion: RateCard.shape.priceVersion.min(2),
  eurPerUsd: directSettings.shape.eurPerUsd,
  riskLimitCents: z.int().positive().max(500),
})
const profiles = z.discriminatedUnion('side', [
  bound.extend({
    side: z.literal('local'),
    organizationId: OrganizationId,
    relayOrigin: AllowedOrigin,
    relayKey: ConnectEnvelope.shape.key,
  }),
  bound.extend({
    side: z.literal('cloud'),
    account: directSettings.pick({ login: true, password: true }),
    approvedLoginHash: fingerprint,
    cloudLoginHash: fingerprint,
    sharedLogin: z.literal(true).optional(),
  }),
])
export type ConnectProfile = z.infer<typeof profiles>

function validPeer(config: ConnectProfile) {
  try {
    const key = createPrivateKey({
      key: Buffer.from(config.privateKey, 'base64url'),
      format: 'der',
      type: 'pkcs8',
    })
    if (key.asymmetricKeyType !== 'ed25519') return false
    if (config.side === 'local') {
      const pin = createPublicKey({
        key: Buffer.from(config.relayKey, 'base64url'),
        format: 'der',
        type: 'spki',
      })
      return (
        pin.asymmetricKeyType === 'ed25519' &&
        config.relayOrigin !== config.origin &&
        !pin.equals(createPublicKey(key))
      )
    }
    return (
      (config.approvedLoginHash === config.cloudLoginHash) === (config.sharedLogin === true) &&
      digest(config.account.login.toLowerCase()) === config.approvedLoginHash
    )
  } catch {
    return false
  }
}

// Shared by the standalone installer, server and worker. Keep the validation
// independent of network adapters, database connections and user input logs.
export function connectProfile(raw: unknown, id: string, origin: string, epoch: string): ConnectProfile {
  const parsed = profiles.safeParse(raw)
  if (
    !parsed.success ||
    parsed.data.id !== id ||
    parsed.data.origin !== origin ||
    parsed.data.epoch !== epoch ||
    parsed.data.agreement.validUntil <= Date.now() ||
    !validPeer(parsed.data)
  )
    throw new Error('Invalid or expired Connect profile for this installation')
  return parsed.data
}
