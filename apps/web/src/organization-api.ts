import { hc } from 'hono/client'
import type { OrganizationApi } from '@crawlfoundry/server/organizations'
import {
  ClientBudgets,
  OrganizationResult,
  OrgView,
  SpendLimit,
  TeamView,
  OrganizationAvailability,
  InvitationPreview,
  type OrganizationChange,
  type Organization,
} from '@crawlfoundry/contracts/organization'
import {
  ActivityDays,
  ActivityOverview,
  Timeline,
  type ActivityDaysRequest,
  type ActivityOverviewRequest,
  type TimelineRequest,
} from '@crawlfoundry/contracts/activity'
import {
  SpendingJobs,
  SpendingOverview,
  SpendingReport,
  type SpendingJobsRequest,
  SpendingQuery,
  type SpendingRequest,
} from '@crawlfoundry/contracts/spending-report'
import { ConnectionOverview, type ConnectionSearch } from '@crawlfoundry/contracts/connections'
import { Funds, HeaderBalance } from '@crawlfoundry/contracts/funds'
import { HandoverResult, type HandoverCommand } from '@crawlfoundry/contracts/site-transfer'
import { BillingReport, type BillingRequest } from '@crawlfoundry/contracts/billing-report'
import { ChatOptions, type ChatSettings } from '@crawlfoundry/contracts/chat'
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
    handover: (change: HandoverCommand['change'], signal?: AbortSignal) =>
      read(
        api['site-handovers'].$post(
          { param, json: { revision: org.revision, change } },
          { headers, ...(signal && { init: { signal } }) },
        ),
        HandoverResult,
      ),
    connections: (json: ConnectionSearch, signal: AbortSignal) =>
      read(api['connection-overview'].$post({ param, json }, options(signal)), ConnectionOverview),
    team: (signal: AbortSignal) => read(api.team.$get({ param }, options(signal)), TeamView),
    chat: (signal: AbortSignal) =>
      read(api['chat-settings'].$get({ param }, options(signal)), ChatOptions),
    saveChat: (json: ChatSettings) =>
      read(api['chat-settings'].$post({ param, json }, { headers }), ChatOptions),
    balance: (signal: AbortSignal) =>
      read(api['header-balance'].$get({ param }, options(signal)), HeaderBalance),
    funds: (signal: AbortSignal) => read(api.funds.$get({ param }, options(signal)), Funds),
    // Monthly money limit. Change it with change({ action: 'monthlyLimit', ... }).
    spendLimit: (signal: AbortSignal) =>
      read(api['spend-limit'].$get({ param }, options(signal)), SpendLimit),
    // Monthly budgets of clients and websites, changed with change({ action: 'siteBudget', ... }).
    budgets: (signal: AbortSignal) => read(api.budgets.$get({ param }, options(signal)), ClientBudgets),
    billingReport: (json: BillingRequest, signal: AbortSignal) =>
      read(api['billing-report'].$post({ param, json }, options(signal)), BillingReport),
    spending: (json: SpendingRequest, signal: AbortSignal) =>
      read(api.spending.$post({ param, json }, options(signal)), SpendingReport),
    spendingOverview: (json: SpendingQuery, signal: AbortSignal) =>
      read(
        api.spending.overview.$post({ param, json: SpendingQuery.parse(json) }, options(signal)),
        SpendingOverview,
      ),
    spendingJobs: (json: SpendingJobsRequest, signal: AbortSignal) =>
      read(api.spending.jobs.$post({ param, json }, options(signal)), SpendingJobs),
    timeline: (json: TimelineRequest, signal: AbortSignal) =>
      read(api.timeline.$post({ param, json }, options(signal)), Timeline),
    activityOverview: (json: ActivityOverviewRequest, signal: AbortSignal) =>
      read(api.activity.overview.$post({ param, json }, options(signal)), ActivityOverview),
    activityDays: (json: ActivityDaysRequest, signal: AbortSignal) =>
      read(api.activity.days.$post({ param, json }, options(signal)), ActivityDays),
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
  accept: (token: string, session: string, receipt?: string) =>
    read(
      endpoint.invitations.accept.$post(
        { json: { token, receipt } },
        { headers: authenticated(session) },
      ),
      OrganizationResult,
    ),
  register: (token: string, name: string, password: string) =>
    read(endpoint.invitations.register.$post({ json: { token, name, password } }), OrganizationResult),
}
