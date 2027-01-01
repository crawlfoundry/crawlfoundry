import { isLinkLogin } from '../connect-relay/account.ts'
import { checkRelay, type CheckRelay } from '../connect-relay/checks.ts'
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
  relay?: CheckRelay
}
const none = '00000000-0000-4000-8000-000000000000'
const standardRate = '0.95'

export function checkAccount(
  source: MarketSupplier | undefined,
  ai: boolean,
  running = false,
): CheckAccount | undefined {
  if (!source) return undefined
  if (source.validUntil <= Date.now() && !(running && isLinkLogin(source.dataforseo?.login ?? '')))
    return undefined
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
  if (!source.dataforseo || channel === 'connect') return undefined
  const settings = source.dataforseo
  if (isLinkLogin(settings.login)) {
    if (!source.account || settings.login !== 'connect.' + source.account || source.wallet)
      return undefined
    // The link tariff already includes the markup. Only the signed transport
    // may use the link key, including when another service reads this account.
    return {
      config: { ...source, dataforseo: { ...settings, login: 'checks', password: 'withheld' } },
      scope,
      channel: 'selfhost',
      links: !!source.marketLinks,
      ai,
      simulated: false,
      relay: checkRelay(settings.password),
    }
  }
  return { config: source, scope, channel, links: !!source.marketLinks, ai, simulated: false }
}
