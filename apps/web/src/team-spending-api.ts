import { hc } from 'hono/client'
import type { AccessRequestApi } from '@crawlfoundry/server/access-requests'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  AccessDecisionResult,
  AccessReceipt,
  MySpending,
  SpendingRequestList,
  type SpendingAsk,
  type SpendingDecision,
} from '@crawlfoundry/contracts/access-requests'
import { read } from './api.ts'

const endpoint = hc<AccessRequestApi>('/').api.v1

// The reader's own allowance in one organization and the requests for more.
export function spendingApi(
  session: string,
  org: { organizationId: OrganizationId; accessRevision: string },
) {
  const param = { organizationId: org.organizationId }
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': org.accessRevision }
  const api = endpoint.organizations[':organizationId'].spending
  return {
    mine: (signal: AbortSignal) => read(api.$get({ param }, { headers, init: { signal } }), MySpending),
    ask: (json: SpendingAsk) => read(api.requests.$post({ param, json }, { headers }), AccessReceipt),
    list: (signal: AbortSignal) =>
      read(api.requests.$get({ param }, { headers, init: { signal } }), SpendingRequestList),
    decide: (requestId: string, json: SpendingDecision) =>
      read(
        api.requests[':requestId'].decision.$post({ param: { ...param, requestId }, json }, { headers }),
        AccessDecisionResult,
      ),
  }
}
