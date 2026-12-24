import type { Blocked } from '@crawlfoundry/contracts/cancellation'
import { isLinkModule, type DomainStatus } from '@crawlfoundry/contracts/domain-profile'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { marketObstacle, type MarketObstacle } from '@crawlfoundry/contracts/market-library'
import type { Label } from './messages.ts'

// Why no first fetch is offered. rights and provider come from the server, which knows who
// can help. Everything else is about the selection and never about the person: the market
// does not cover it, or nothing is offered for it right now (offer).
export type FetchBlock = 'rights' | 'provider' | MarketObstacle | 'offer'

type SelectionBlock = Exclude<FetchBlock, 'rights' | 'provider'>
export const blockNote = {
  device: 'dvNoDevice',
  area: 'dvNoArea',
  domain: 'mlNoWww',
  offer: 'dvNoOffer',
} as const satisfies Record<SelectionBlock, Label>

// The person can change the selection. Rights and providers need somebody else.
export const ofSelection = (reason: FetchBlock | undefined): reason is SelectionBlock =>
  !!reason && reason !== 'rights' && reason !== 'provider'

// The reason a selection has no price, given the right to buy and an active provider.
export function selectionBlock(domain: string, market: Market, keywords = true) {
  return marketObstacle({ kind: keywords ? 'domainSnapshot' : 'marketLinks', domain, market }) ?? 'offer'
}

// The same for prices that state the right to manage and only list what is offered.
// Undefined while something is offered.
export function priceBlock(
  offer: { canManage: boolean; offered: boolean },
  domain: string,
  market: Market,
  keywords = true,
): FetchBlock | undefined {
  if (!offer.canManage) return 'rights'
  if (offer.offered) return undefined
  // With the right to buy and a covered selection, only a provider can be missing.
  const reason = selectionBlock(domain, market, keywords)
  return reason === 'offer' ? 'provider' : reason
}

export function fetchBlock(view: {
  domain: string
  market: Market
  groups: readonly DomainStatus['group'][]
  canBuy: boolean
  blocked: Blocked | null
  modules: readonly (Pick<DomainStatus['modules'][number], 'module' | 'price'> &
    Partial<Pick<DomainStatus['modules'][number], 'state'>>)[]
}): FetchBlock | undefined {
  const keywords = view.groups.includes('keywords')
  if (view.canBuy) {
    // Link data alone can be offered. Then the reason only explains the missing keywords.
    const offered = view.modules.some((m) => m.price && !isLinkModule(m.module))
    if (!keywords || offered || view.blocked) return undefined
    const reason = selectionBlock(view.domain, view.market)
    return reason === 'offer' ? undefined : reason
  }
  if (view.blocked) return view.blocked.reason
  const reason = selectionBlock(view.domain, view.market, keywords)
  // An order without a confirmed result holds its offer back and explains itself. Another
  // domain or market would not help.
  return reason === 'offer' && view.modules.some((m) => m.state === 'failed') ? undefined : reason
}
