import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'
import { z } from 'zod'
import type { Database } from '@crawlfoundry/database'
import { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import { AllowedOrigin } from './connect-profile.ts'
import { decimal, units } from './amount.ts'
import { digest } from './digest.ts'
import { readSupplierSecret } from './market-supplier-secret.ts'
import {
  directSettings,
  nativeConfig,
  rateScope,
  rowCap,
  tariffAccountId,
} from './providers/dataforseo-config.ts'
import { providerHub } from './provider-settings.ts'
import { MarketSupplier, type SupplierScope } from './providers/market-supplier.ts'
import { products } from './providers/dataforseo-products.ts'

// The app sees only the approved terms. Only the dedicated worker may read
// the account. Neither file selects an endpoint or sets supplier prices.
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/)
const profile = z.strictObject({
  origin: AllowedOrigin,
  epoch: z.uuid(),
  approvedLoginHash: fingerprint,
  connectLoginHash: fingerprint,
  sharedLogin: z.literal(true).optional(),
  priceVersion: RateCard.shape.priceVersion.min(2),
  validUntil: RateCard.shape.validUntil,
  eurPerUsd: directSettings.shape.eurPerUsd,
  // The operator's own ceiling per order, without the markup.
  riskLimitCents: RateCard.shape.riskLimitCents,
})
const provisioned = new WeakMap<RateCard, { origin: string; epoch: string }>()

export function cloudCard(raw: unknown, origin: string, epoch: string) {
  const match = profile.safeParse(raw)
  if (
    !match.success ||
    match.data.origin !== origin ||
    match.data.epoch !== epoch ||
    (match.data.approvedLoginHash === match.data.connectLoginHash) !==
      (match.data.sharedLogin === true) ||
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
      serp10: products.serp.baseUsd,
      // Reserve the full price of all ten pages. Only a receipt can establish a discount.
      serp100: decimal(units(products.serp.baseUsd) * 10n),
    }),
  )
  provisioned.set(rates, { origin, epoch })
  return rates
}

// Domain, competitor and backlink data of the same hosted account. The app only
// prices and accepts, so it holds no login. The worker passes the real account.
const withheld = { login: 'hosted', password: '*' }
export function cloudMarket(rates: RateCard, account?: { login: string; password: string }) {
  if (!provisioned.has(rates)) throw new Error('Expected a Cloud card')
  const scope = rateScope(rates)
  return (s: SupplierScope): MarketSupplier => {
    const grant = digest(
      JSON.stringify(['crawl-foundry/cloud-grant/v1', rates.accountId, s.org, s.site, s.customer]),
    )
    const native = nativeConfig.parse({
      provider: 'dataforseo',
      organizationId: s.org,
      workspaceId: s.site,
      customerId: s.customer,
      grantId: tariffAccountId(grant),
      keepCopy: true,
      validUntil: rates.validUntil,
      priceVersion: rates.priceVersion,
      dailyBudgetCents: rates.riskLimitCents,
      ...(account ?? withheld),
      eurPerUsd: rates.eurPerUsd,
      keywords: true,
      wallet: { channel: 'cloud', scope },
      domainSnapshot: { rows: rowCap },
      marketLinks: { rows: rowCap },
    })
    return MarketSupplier.parse(native)
  }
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

export function checkedCloudTerms(card: unknown, supplier: unknown, origin: string, epoch: string) {
  const rates = cloudCard(card, origin, epoch)
  cloudSupplier(supplier, origin, epoch)
  // Equal prices alone would miss a changed Connect fingerprint.
  if (!isDeepStrictEqual(card, z.object({ card: z.unknown() }).parse(supplier).card))
    throw new Error('Mismatched Cloud terms')
  return rates
}

// The dedicated worker opens the account and derives each customer's grant.
export function cloudMarketAccount(
  raw: unknown,
  origin: string,
  epoch: string,
  db: Database,
  providerKey?: Buffer,
) {
  const { rates, account } = cloudSupplier(raw, origin, epoch)
  if (!cloudBinding(rates, db)) throw new Error('Expected a Cloud installation')
  return providerHub(db, providerKey && { providerKey }, {
    hosted: { scope: rateScope(rates), supplier: cloudMarket(rates, account) },
  })
}

export async function mountedCard(origin: string, epoch: string, directory = '/run/secrets') {
  return cloudCard(await readSupplierSecret(join(directory, 'cloud-card')), origin, epoch)
}

export { rateScope } from './providers/dataforseo-config.ts'
