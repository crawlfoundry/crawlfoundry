import { useQuery } from '@tanstack/react-query'
import type { Organization } from '@crawlfoundry/contracts/organization'
import { crawlOffer } from '@crawlfoundry/contracts/audit'
import { firstAuditPages, type WelcomeState } from '@crawlfoundry/contracts/signup'
import { api, RequestError, workspaceApi } from './api.ts'
import type { SessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { addWebsite, openAssignment } from './new-site-steps.ts'
import { orgApi } from './organization-api.ts'
import { signupApi } from './signup-api.ts'

// The first website of an organization and its first audit, for whoever signs up and for whoever
// sets up an installation.
export type Offer = { welcome: WelcomeState; availableCents: number }
// Reading it for the first time also books the gift of a new account.
export function useOffer(page: SessionPage, org: Organization) {
  const { session } = page.data.identity
  return useQuery({
    queryKey: ['first-site', session, org.organizationId],
    queryFn: async ({ signal }): Promise<Offer> => {
      const welcome = await signupApi.welcome(session, org.organizationId)
      if (welcome.auditCents === null) return { welcome, availableCents: 0 }
      const { balance } = await orgApi(session, org).balance(signal)
      return { welcome, availableCents: balance.source === 'wallet' ? balance.availableCents : 0 }
    },
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  })
}
export const isFree = ({ welcome }: Offer) => welcome.auditCents === null || welcome.freeAudit
export const isCovered = (offer: Offer | undefined) =>
  !!offer && (isFree(offer) || offer.availableCents >= (offer.welcome.auditCents ?? 0))

export class NotStarted extends Error {
  readonly label: Label
  constructor(label: Label) {
    super(label)
    this.label = label
  }
}
// Starts the crawl only at the price on the card or less.
export async function startAudit(session: string, workspaceId: string, key: string, offer: Offer) {
  const { signal } = new AbortController()
  const site = (await api.dashboard(signal)).sites.find((item) => item.workspaceId === workspaceId)
  if (!site) throw new RequestError('not_found')
  const client = workspaceApi(session, site)
  const status = await client.crawlStatus(signal)
  if (!status.origin) throw new NotStarted('osUnreachable')
  // After an offline installation or a restore the operator still has to switch the crawler on.
  if (!status.online)
    throw new NotStarted(offer.welcome.auditCents === null ? 'osCrawlerOff' : 'osCrawlerBusy')
  const rendering = status.rendering ? status.defaults.rendering : 'off'
  const price = crawlOffer(site, firstAuditPages, rendering)
  if (price === undefined) throw new RequestError('unavailable')
  if (price && (isFree(offer) || price.maximumCents > (offer.welcome.auditCents ?? 0)))
    throw new NotStarted('osPriceChanged')
  await client.crawl(key, {
    pageLimit: firstAuditPages,
    ...(price ?? { priceVersion: null }),
    ...(status.rendering && rendering !== 'auto' && { rendering }),
  })
}

// Adds the website, together with its client if it belongs to one. The page stays while the access
// to the new website arrives.
export async function addFirst(
  { data, feed }: Pick<SessionPage, 'data' | 'feed'>,
  org: Organization,
  domain: string,
  client: string | undefined,
): Promise<string> {
  const { session } = data.identity
  const outcome = await feed.own(() =>
    addWebsite(
      {
        view: () => orgApi(session, org).view(new AbortController().signal),
        change: ({ organization }, command) => orgApi(session, organization).change(command),
      },
      { domain, client: client === undefined ? '' : { name: client } },
    ),
  )
  if (!outcome.site) throw outcome.error
  const { workspaceId } = outcome.site
  if (outcome.missing) openAssignment.set(workspaceId, outcome.missing.id)
  return workspaceId
}
