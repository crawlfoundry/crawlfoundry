import { z } from 'zod'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { RateCard } from '@crawlfoundry/contracts/keyword-orders'
import type { MarketReportType } from '@crawlfoundry/contracts/market-reports'
import { apiOrigin, products } from './dataforseo-products.ts'
import { digest } from '../digest.ts'
import { purchaseCost, ceilingCents } from '../pricing.ts'
import { channelCents, type WalletChannel } from '../wallet-purchase.ts'
import type { MarketSupplier } from './market-supplier.ts'

const login = z
  .string()
  .min(1)
  .max(320)
  .regex(/^[!-9;-~]+$/)
const password = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[!-~]+$/)
const exchange = RateCard.shape.eurPerUsd.refine((value) => /[1-9]/.test(value) && !/^\d{5}/.test(value))
const maximum = z.int().positive().max(100_000_000)
// The operator caps the rows of one order. Ranked keywords default to 500 rows,
// other lists keep 100 (see `standardRows`). The supplier returns at most 1000.
export const rowCap = 1000
const slice = z.strictObject({ rows: z.int().min(1).max(rowCap) })

export function marketPrice(
  kind: 'domainSnapshot' | 'marketLinks',
  rows: number,
  eurPerUsd: string,
  report?: MarketReportType,
  wallet?: WalletChannel,
) {
  const { baseUsd, rowUsd } = products[report ?? kind]
  const cost = purchaseCost({
    currency: 'USD',
    eurPerUnit: eurPerUsd,
    lines: [
      { id: 'request', quantity: 1, unitPrice: baseUsd },
      { id: 'row', quantity: rows, unitPrice: rowUsd },
    ],
  })
  return {
    // `pricing` is always the supplier's own price, only the maximum follows the channel.
    maximumCents: wallet ? channelCents(wallet, cost.total, eurPerUsd) : ceilingCents(cost.totalEur),
    pricing: { baseUsd, rowUsd, eurPerUsd, externalUsd: cost.total },
  }
}

export const directSettings = z.strictObject({
  login,
  password,
  eurPerUsd: exchange,
  keywords: z.boolean(),
})

// A native profile never accepts an endpoint, a caller-defined price or an
// upstream token for another service. The secret never enters the order plan.
export const nativeConfig = z
  .strictObject({
    provider: z.literal('dataforseo'),
    organizationId: OrganizationId,
    workspaceId: WorkspaceId,
    customerId: z.uuid(),
    grantId: z.uuid(),
    keepCopy: z.literal(true),
    validUntil: RateCard.shape.validUntil,
    priceVersion: RateCard.shape.priceVersion,
    dailyBudgetCents: maximum,
    login,
    password,
    eurPerUsd: exchange,
    keywords: z.boolean().default(false),
    domainSnapshot: slice.optional(),
    marketLinks: slice.optional(),
    wallet: z
      .strictObject({ channel: z.enum(['cloud', 'connect']), scope: z.string().regex(/^[a-f0-9]{64}$/) })
      .optional(),
  })
  .transform((input): MarketSupplier => {
    const {
      login,
      password,
      keywords,
      eurPerUsd,
      domainSnapshot,
      marketLinks,
      organizationId,
      workspaceId,
      customerId,
      grantId,
      keepCopy,
      validUntil,
      priceVersion,
      dailyBudgetCents,
      wallet,
    } = input
    const tariff = (kind: 'domainSnapshot' | 'marketLinks', offer?: z.infer<typeof slice>) =>
      offer && {
        rows: offer.rows,
        maximumCents: marketPrice(kind, offer.rows, eurPerUsd, undefined, wallet?.channel).maximumCents,
      }
    return {
      organizationId,
      workspaceId,
      customerId,
      grantId,
      keepCopy,
      validUntil,
      priceVersion,
      dailyBudgetCents,
      origin: apiOrigin,
      simulated: false,
      ...(wallet && { wallet }),
      dataforseo: { login, password, keywords, eurPerUsd },
      domainSnapshot: tariff('domainSnapshot', domainSnapshot),
      marketLinks: tariff('marketLinks', marketLinks),
    }
  })

export function validNative(config: MarketSupplier) {
  const direct = config.dataforseo
  if (!direct)
    return (
      config.bearer !== undefined && config.origin !== apiOrigin && !config.account && !config.wallet
    )
  if (
    config.bearer !== undefined ||
    config.simulated ||
    config.origin !== apiOrigin ||
    !maximum.safeParse(config.dailyBudgetCents).success ||
    !RateCard.shape.priceVersion.safeParse(config.priceVersion).success
  )
    return false
  return (['domainSnapshot', 'marketLinks'] as const).every((kind) => {
    const offer = config[kind]
    return (
      !offer ||
      (offer.rows <= rowCap &&
        marketPrice(kind, offer.rows, direct.eurPerUsd, undefined, config.wallet?.channel)
          .maximumCents === offer.maximumCents)
    )
  })
}

// The account from the settings of an installation, the same for all its websites.
export const installationAccount = (grantId: string, login: string | undefined) =>
  digest(JSON.stringify(['dataforseo/installation/v1', grantId, login]))
export function accountScope(config: MarketSupplier) {
  // The hosted account is known by the scope its written agreement names.
  if (config.wallet) return config.wallet.scope
  if (config.account) return installationAccount(config.account, config.dataforseo?.login)
  const { organizationId, workspaceId, customerId, grantId } = config
  return digest(
    JSON.stringify([
      'dataforseo/v1',
      organizationId,
      workspaceId,
      customerId,
      grantId,
      config.dataforseo?.login,
    ]),
  )
}

export function keywordRates(config: MarketSupplier): RateCard | undefined {
  const settings = config.dataforseo
  if (!settings?.keywords) return undefined
  if (!validNative(config)) throw new Error('Invalid direct profile')
  const { organizationId, workspaceId, customerId, grantId } = config
  const accountId = tariffAccountId(accountScope(config))
  return RateCard.parse({
    accountId,
    direct: { organizationId, workspaceId, customerId, grantId },
    channel: 'selfhost',
    simulated: false,
    priceVersion: config.priceVersion,
    validUntil: config.validUntil,
    riskLimitCents: config.dailyBudgetCents,
    eurPerUsd: settings.eurPerUsd,
    metricsBase: products.metrics.baseUsd,
    metricsEach: products.metrics.rowUsd,
    serp10: products.serp.baseUsd,
    // Reserve the full price of all ten pages. Only a receipt can establish a discount.
    serp100: purchaseCost({
      currency: 'USD',
      eurPerUnit: '1',
      lines: [{ id: 'page', quantity: 10, unitPrice: products.serp.baseUsd }],
    }).total,
  })
}

export const rateScope = (rates: RateCard) =>
  digest(JSON.stringify(['keyword-data/v1', rates.accountId.toLowerCase(), rates.simulated]))

export function tariffAccountId(hash: string) {
  // RateCard uses UUIDs. RFC 9562 v8 stores the truncated private profile hash.
  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    '8' + hash.slice(13, 16),
    'a' + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join('-')
}
