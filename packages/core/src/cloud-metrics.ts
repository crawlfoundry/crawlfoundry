import { join } from 'node:path'
import { z } from 'zod'
import type { Database } from '@crawlfoundry/database'
import { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { AllowedOrigin } from './connect-profile.ts'
import { digest } from './digest.ts'
import { readSupplierSecret } from './market-supplier-secret.ts'
import { directSettings, tariffAccountId } from './providers/dataforseo-config.ts'
import { products } from './providers/dataforseo-products.ts'

// The app sees only the approved terms. Only the dedicated worker may read
// the account. Neither file selects an endpoint or sets supplier prices.
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/)
const profile = z.strictObject({
  origin: AllowedOrigin,
  epoch: z.uuid(),
  approvedLoginHash: fingerprint,
  connectLoginHash: fingerprint,
  priceVersion: RateCard.shape.priceVersion.min(2),
  validUntil: RateCard.shape.validUntil,
  eurPerUsd: directSettings.shape.eurPerUsd,
  riskLimitCents: z.int().positive().max(500),
})
const provisioned = new WeakMap<RateCard, { origin: string; epoch: string }>()

export function cloudCard(raw: unknown, origin: string, epoch: string) {
  const match = profile.safeParse(raw)
  if (
    !match.success ||
    match.data.origin !== origin ||
    match.data.epoch !== epoch ||
    match.data.approvedLoginHash === match.data.connectLoginHash ||
    match.data.validUntil <= Date.now()
  )
    throw new Error('Invalid Cloud metrics configuration')
  const { approvedLoginHash, priceVersion, validUntil, eurPerUsd, riskLimitCents } = match.data
  const rates = Object.freeze(
    RateCard.parse({
      accountId: tariffAccountId(digest(JSON.stringify(['cloud/metrics/v1', approvedLoginHash]))),
      channel: 'cloud',
      simulated: false,
      priceVersion,
      validUntil,
      riskLimitCents,
      eurPerUsd,
      metricsBase: products.metrics.baseUsd,
      metricsEach: products.metrics.rowUsd,
      serp10: '0',
      serp100: '0',
    }),
  )
  provisioned.set(rates, { origin, epoch })
  return rates
}

export function isCloudCard(rates: RateCard) {
  return provisioned.has(rates)
}

export function cloudBinding(rates: RateCard, db: Database, origin?: string) {
  const identity = provisioned.get(rates)
  return (
    db.serviceMode === 'cloud' &&
    !!identity &&
    db.installationEpoch === identity.epoch &&
    (origin === undefined || identity.origin === origin)
  )
}

const secret = z.strictObject({
  card: profile,
  account: directSettings.pick({ login: true, password: true }),
})
export function cloudSupplier(raw: unknown, origin: string, epoch: string) {
  const parsed = secret.safeParse(raw)
  if (
    !parsed.success ||
    digest(parsed.data.account.login.toLowerCase()) !== parsed.data.card.approvedLoginHash
  )
    throw new Error('Invalid Cloud supplier')
  return { rates: cloudCard(parsed.data.card, origin, epoch), account: parsed.data.account }
}

export async function mountedCard(origin: string, epoch: string, directory = '/run/secrets') {
  return cloudCard(await readSupplierSecret(join(directory, 'cloud-card')), origin, epoch)
}

export { rateScope } from './keyword-quote.ts'
