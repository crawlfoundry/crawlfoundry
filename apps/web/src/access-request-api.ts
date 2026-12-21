import { hc } from 'hono/client'
import type { AccessRequestApi } from '@crawlfoundry/server/access-requests'
import type { OrganizationId } from '@crawlfoundry/contracts/access'
import {
  AccessContact,
  AccessDecisionResult,
  AccessNoticeReadResult,
  AccessNotices,
  AccessReceipt,
  AccessRequestList,
  type AccessAsk,
  type AccessDecision,
  type AccessRequestInput,
} from '@crawlfoundry/contracts/access-requests'
import { read } from './api.ts'

const endpoint = hc<AccessRequestApi>('/').api.v1
const own = (session: string) => ({ 'X-Crawl-Session': session })

// Organization calls carry the organization stamp the caller saw. A changed
// membership turns it stale, and the server refuses instead of guessing.
export function accessRequestApi(
  session: string,
  org: { organizationId: OrganizationId; accessRevision: string },
) {
  const param = { organizationId: org.organizationId }
  const headers = { ...own(session), 'X-Crawl-Access': org.accessRevision }
  const api = endpoint.organizations[':organizationId']['access-requests']
  return {
    list: (signal: AbortSignal) =>
      read(api.$get({ param }, { headers, init: { signal } }), AccessRequestList),
    contact: (json: AccessAsk, signal: AbortSignal) =>
      read(api.contact.$post({ param, json }, { headers, init: { signal } }), AccessContact),
    ask: (json: AccessRequestInput) => read(api.$post({ param, json }, { headers }), AccessReceipt),
    decide: (requestId: string, json: AccessDecision) =>
      read(
        api[':requestId'].decision.$post({ param: { ...param, requestId }, json }, { headers }),
        AccessDecisionResult,
      ),
  }
}
export const accessNoticeApi = {
  list: (session: string, signal: AbortSignal) =>
    read(
      endpoint['access-requests'].notices.$get({}, { headers: own(session), init: { signal } }),
      AccessNotices,
    ),
  read: (session: string, ids: string[]) =>
    read(
      endpoint['access-requests'].notices.read.$post({ json: { ids } }, { headers: own(session) }),
      AccessNoticeReadResult,
    ),
}
