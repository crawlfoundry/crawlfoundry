import { nativeConfig, rowCap } from './dataforseo-config.ts'
import { simulateChecks } from './check-simulator.ts'
import { supplierScope, type MarketSupplier } from './market-supplier.ts'
import type { Transport } from './provider-http.ts'
import type { WalletChannel } from '../wallet-purchase.ts'

// The supplier account that pays the checks of an organization. A check has no website,
// so nothing here depends on one. The server only reads prices from it, the worker sends.
export type CheckAccount = {
  config: MarketSupplier
  // Named by every order. A changed account never pays an older offer.
  scope: string
  channel: 'selfhost' | Exclude<WalletChannel, 'connect'>
  links: boolean
  ai: boolean
  simulated: boolean
  send?: Transport
}
const none = '00000000-0000-4000-8000-000000000000'
const standardRate = '0.95'

export function checkAccount(source: MarketSupplier | undefined, ai: boolean): CheckAccount | undefined {
  if (!source || source.validUntil <= Date.now()) return undefined
  const scope = supplierScope(source)
  if (source.simulated)
    // The played supplier answers in the real format, so a demo and the tests take the
    // same way as a purchase. No request ever leaves the process.
    return {
      config: nativeConfig.parse({
        provider: 'dataforseo',
        organizationId: source.organizationId,
        workspaceId: none,
        customerId: none,
        grantId: source.grantId,
        keepCopy: true,
        validUntil: source.validUntil,
        priceVersion: source.priceVersion,
        dailyBudgetCents: source.dailyBudgetCents,
        login: 'simulation',
        password: 'simulation',
        eurPerUsd: source.eurPerUsd ?? standardRate,
        marketLinks: { rows: rowCap },
      }),
      scope,
      channel: 'selfhost',
      links: !!source.marketLinks,
      ai: true,
      simulated: true,
      send: simulateChecks(),
    }
  const channel = source.wallet?.channel ?? 'selfhost'
  // A shop gateway sells fixed offers for one website. Connect has its own way to buy.
  if (!source.dataforseo || channel === 'connect') return undefined
  return { config: source, scope, channel, links: !!source.marketLinks, ai, simulated: false }
}
