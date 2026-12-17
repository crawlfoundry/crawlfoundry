import { hc } from 'hono/client'
import type { OrganizationApi } from '@crawlfoundry/server/organizations'
import {
  OrganizationResult,
  OrgView,
  SpendLimit,
  TeamView,
  OrganizationAvailability,
  InvitationPreview,
  type OrganizationChange,
  type Organization,
} from '@crawlfoundry/contracts/organization'
import { Timeline, type TimelineRequest } from '@crawlfoundry/contracts/activity'
import { AvailableBalance, Funds } from '@crawlfoundry/contracts/funds'
import {
  SiteTransferResult,
  SiteTransfers,
  type SiteTransferChange,
} from '@crawlfoundry/contracts/site-transfer'
import { BillingReport, type BillingRequest } from '@crawlfoundry/contracts/billing-report'
import {
  BillingProfile,
  CheckoutBook,
  CheckoutResult,
  type CheckoutCommand,
} from '@crawlfoundry/contracts/checkout'
import { read } from './api.ts'

const endpoint = hc<OrganizationApi>('/').api.v1
const authenticated = (session: string) => ({ 'X-Crawl-Session': session })
export function orgApi(session: string, org: Organization) {
  const param = { organizationId: org.organizationId }
  const headers = { ...authenticated(session), 'X-Crawl-Access': org.accessRevision }
  const api = endpoint.organizations[':organizationId']
  const options = (signal: AbortSignal) => ({ headers, init: { signal } })
  return {
    view: (signal: AbortSignal) => read(api.$get({ param }, options(signal)), OrgView),
    transfers: (signal: AbortSignal) =>
      read(api['site-transfers'].$get({ param }, options(signal)), SiteTransfers),
    transfer: (change: SiteTransferChange) =>
      read(
        api['site-transfers'].$post({ param, json: { revision: org.revision, change } }, { headers }),
        SiteTransferResult,
      ),
    team: (signal: AbortSignal) => read(api.team.$get({ param }, options(signal)), TeamView),
    balance: (signal: AbortSignal) =>
      read(api.balance.$get({ param }, options(signal)), AvailableBalance),
    funds: (signal: AbortSignal) => read(api.funds.$get({ param }, options(signal)), Funds),
    // Monthly money limit. Change it with change({ action: 'monthlyLimit', ... }).
    spendLimit: (signal: AbortSignal) =>
      read(api['spend-limit'].$get({ param }, options(signal)), SpendLimit),
    billingReport: (json: BillingRequest, signal: AbortSignal) =>
      read(api['billing-report'].$post({ param, json }, options(signal)), BillingReport),
    billingProfile: (signal: AbortSignal) =>
      read(api['billing-profile'].$get({ param }, options(signal)), BillingProfile),
    checkoutBook: (page: number, signal: AbortSignal) =>
      read(
        api.checkouts[':page'].$get({ param: { ...param, page: String(page) } }, options(signal)),
        CheckoutBook,
      ),
    checkoutAction: (json: CheckoutCommand) =>
      read(api.checkouts.$post({ param, json }, { headers }), CheckoutResult),
    timeline: (json: TimelineRequest, signal: AbortSignal) =>
      read(api.timeline.$post({ param, json }, options(signal)), Timeline),
    change: (change: OrganizationChange) =>
      read(
        api.change.$post({ param, json: { revision: org.revision, change } }, { headers }),
        OrganizationResult,
      ),
  }
}
export const directoryApi = {
  create: (session: string, name: string, domain: string) =>
    read(
      endpoint.organizations.$post({ json: { name, domain } }, { headers: authenticated(session) }),
      OrganizationResult,
    ),
  allow: (session: string, enabled: boolean) =>
    read(
      endpoint.operator.organizations.$post({ json: { enabled } }, { headers: authenticated(session) }),
      OrganizationAvailability,
    ),
  preview: (token: string, signal: AbortSignal, session?: string) =>
    read(
      endpoint.invitations.preview.$post(
        { json: { token } },
        { init: { signal }, headers: session ? authenticated(session) : {} },
      ),
      InvitationPreview,
    ),
  accept: (token: string, session: string) =>
    read(
      endpoint.invitations.accept.$post({ json: { token } }, { headers: authenticated(session) }),
      OrganizationResult,
    ),
  register: (token: string, name: string, password: string) =>
    read(endpoint.invitations.register.$post({ json: { token, name, password } }), OrganizationResult),
}
