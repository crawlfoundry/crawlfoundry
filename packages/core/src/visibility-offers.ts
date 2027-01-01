import { appSpeaks, isAppProvider } from '@crawlfoundry/contracts/visibility'
import type { VisibilityOffer, VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import {
  visibilityApp,
  visibilityRuns,
  type Database,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { marketServiceState, requireMarketService } from './market-service.ts'
import type { createVisibilityRegistry } from './providers/visibility.ts'
import { fromGoogle, onSale, refused } from './visibility-terms.ts'

export type Registry = ReturnType<typeof createVisibilityRegistry>

// What a website can buy right now, and what has to hold before a price is agreed.
export function visibilityOffers(db: Database, registry: Registry) {
  async function buildOffers(tx: Tx, s: Scope) {
    const wallet = await visibilityRuns.wallet(tx, s)
    const all = registry.offersForScope(s, wallet?.priceVersion ?? 1)
    // Only what can be bought now is offered. A stored purchase is still found in all.
    return { wallet, all, offers: onSale(all, await visibilityRuns.closedSuppliers(tx, s)) }
  }
  // A run of many questions also asks the apps. account: the one that would send them.
  async function buildRunOffers(tx: Tx, s: Scope, queue: visibilityApp.AppQueue) {
    const { wallet, all: live, offers } = await buildOffers(tx, s)
    const found = registry.appOffers(s, queue, wallet?.priceVersion ?? 1)
    // Without a market service nobody orders them (market-service.ts).
    const apps = found && (await marketServiceState(db, tx)) !== 'missing' ? found : null
    return {
      wallet,
      live,
      offers,
      all: [...live, ...(apps?.offers ?? [])],
      account: apps?.account ?? null,
    }
  }
  // The account whose data this brings. Null when only models answer.
  const senderOf = (s: Scope, providers: readonly VisibilityProvider[], apps: string | null) =>
    providers.some(isAppProvider)
      ? apps
      : providers.some(fromGoogle)
        ? (registry.googleAccount(s)?.hash ?? null)
        : null
  // Before a price is agreed: the service that orders runs, and the app is known to speak the language.
  async function requireApps(
    tx: Tx,
    s: Scope,
    providers: readonly VisibilityProvider[],
    prompts: readonly string[] | null,
    extra: string[] = [],
  ) {
    const apps = providers.filter(isAppProvider)
    if (!apps.length) return
    await requireMarketService(db, tx)
    const languages = extra.concat(await visibilityApp.languages(tx, s, prompts))
    const silent = apps.find((app) => languages.some((language) => !appSpeaks(app, language)))
    if (silent) throw refused('language_not_offered', silent)
  }
  // Refuses a closed supplier before anything is reserved.
  async function requireSale(
    tx: Tx,
    s: Scope,
    offers: readonly VisibilityOffer[],
    providers: readonly VisibilityProvider[],
    purchase?: string,
    account: string | null = null,
  ) {
    const chosen = offers.filter((o) => providers.includes(o.provider))
    const closed = await visibilityRuns.closedSuppliers(tx, s, account, purchase)
    if (
      onSale(chosen, closed).length < chosen.length ||
      (db.serviceMode === 'selfhost' &&
        providers.some(isAppProvider) &&
        closed.includes('visibility_app'))
    )
      throw new Fault('conflict', { reason: 'sale_closed' })
  }

  return { buildOffers, buildRunOffers, senderOf, requireApps, requireSale }
}
export type VisibilityOffers = ReturnType<typeof visibilityOffers>
