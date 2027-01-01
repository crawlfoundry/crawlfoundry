import { hc } from 'hono/client'
import type { Site } from '@crawlfoundry/contracts/access'
import {
  CheckAdopted,
  CheckChanged,
  CheckEntry,
  CheckList,
  CheckOffer,
  CheckPage,
  CheckStarted,
  CheckTerms,
  type CheckKind,
  type CheckNamed,
  type CheckPageQuery,
  type CheckPurchase,
  type CheckQuery,
  type CheckRequest,
} from '@crawlfoundry/contracts/domain-checks'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { DomainCheckApi } from '@crawlfoundry/server/domain-checks'
import { read, write, RequestError } from './api.ts'

// Typed client of the checks an organization bought (docs/domain-checks.md).
export function checksApi(
  session: string,
  { organizationId, accessRevision }: Pick<Organization, 'organizationId' | 'accessRevision'>,
) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<DomainCheckApi>('/', { headers }).api.v1.organizations[':organizationId'].checks
  const param = { organizationId }
  const until = (signal?: AbortSignal) => ({ init: { signal: signal ?? null } })
  const own = <T extends { organizationId: string }>(value: T) => {
    if (value.organizationId !== organizationId) throw new RequestError('proxy')
    return value
  }
  return {
    terms: async (kind: CheckKind, signal?: AbortSignal) =>
      own(await read(route.terms.$post({ param, json: { kind } }, until(signal)), CheckTerms)),
    offer: (json: CheckRequest, signal?: AbortSignal) =>
      read(route.quote.$post({ param, json }, until(signal)), CheckOffer),
    buy: (json: CheckPurchase) => read(route.buy.$post({ param, json }), CheckStarted),
    list: async (json: CheckQuery, signal?: AbortSignal) =>
      own(await read(route.list.$post({ param, json }, until(signal)), CheckList)),
    entry: (json: CheckNamed, signal?: AbortSignal) =>
      read(route.entry.$post({ param, json }, until(signal)), CheckEntry),
    page: (json: CheckPageQuery, signal?: AbortSignal) =>
      read(route.page.$post({ param, json }, until(signal)), CheckPage),
    stop: (number: number) => read(route.stop.$post({ param, json: { number } }), CheckChanged),
    remove: (number: number) => write(route.remove.$post({ param, json: { number } }), CheckChanged),
  }
}

// Copies the lists of a check into a website of the same organization.
export async function adoptCheck(
  session: string,
  { workspaceId, accessRevision }: Pick<Site, 'workspaceId' | 'accessRevision'>,
  number: number,
) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<DomainCheckApi>('/', { headers }).api.v1.workspaces[':workspaceId']
  const value = await write(
    route['adopt-check'].$post({ param: { workspaceId }, json: { number } }),
    CheckAdopted,
  )
  if (value.workspaceId !== workspaceId) throw new RequestError('proxy')
  return value
}
