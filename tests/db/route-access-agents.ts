import { randomUUID } from 'node:crypto'
import { bases, capabilities, readsQuery } from '@crawlfoundry/server/capabilities'
import { budgetOf } from '../agent.ts'
import type { RouteObjects } from './route-access-objects.ts'
import type { RouteRequest } from './route-access-requests.ts'

// The routes of the register. They admit connections only, so no person gets in with a
// session. capabilities.test.ts asks each of them with a connection. Paths they share
// with a route of the browser keep the row of that route.
const entries = capabilities.capabilities.map((use) => {
  const path = (bases[use.reach] + use.rest.path).replaceAll(/\{(\w+)\}/g, ':$1')
  const key = path.replace(/^\/api\/v1\/organizations\/:organizationId(?=\/|$)/, 'team')
  return { use, key: `${use.rest.method} ${key}` }
})
export const agentRoutes = (known: readonly string[]) =>
  entries.map(({ key }) => key).filter((key) => !known.includes(key))
export const agentRequests = (): Record<string, RouteRequest> =>
  Object.fromEntries(
    entries.map(({ use, key }) => {
      const { params } = use.rest
      const at = Object.fromEntries(params.map((name) => [name, String(use.example[name])]))
      return [
        key,
        {
          at: { siteId: randomUUID(), ...at },
          ...(!readsQuery(use) && {
            body: Object.fromEntries(
              Object.entries(use.example).filter(([name]) => !params.includes(name)),
            ),
          }),
        },
      ]
    }),
  )

const question = { at: { number: '1' } }
export const connectionRequests = (x: RouteObjects): Record<string, RouteRequest> => {
  const scope = {
    label: 'Claude Code',
    customerId: x.customerId,
    sites: [x.website],
    rights: { sites: ['read'] },
    lifetimeDays: null,
  }
  return {
    'POST team/connections': { body: { ...scope, kind: 'api', requestId: randomUUID() } },
    'POST team/connections/:connectionId/change': { body: { label: 'Neu' } },
    'POST team/connections/:connectionId/end': {},
    'POST team/connections/:connectionId/budget': { body: budgetOf('wallet', [x.website]) },
    'POST team/connections/:connectionId/budget/lower': {
      body: { budgetId: x.budgetId, perPurchaseCents: 1 },
    },
    'POST team/connections/:connectionId/budget/state': {
      body: { budgetId: x.budgetId, action: 'pause' },
    },
    'GET site/purchase-approvals/:number': question,
    'POST site/purchase-approvals/:number/price': question,
    'POST site/purchase-approvals/:number/approve': {
      ...question,
      body: { offerId: randomUUID(), maximumCents: 5, supplierUsd: null, confirmed: true },
    },
    'POST site/purchase-approvals/:number/decline': question,
    'POST /api/v1/oauth/connect/preview': { body: { request: x.connectRequest } },
    'POST /api/v1/oauth/connect/approve': {
      body: { ...scope, request: x.connectRequest, organizationId: x.organization, confirmed: true },
    },
    'GET /.well-known/oauth-protected-resource/mcp/:customer': { at: { customer: randomUUID() } },
    'POST /mcp/:customer': { at: { customer: randomUUID() }, body: {} },
    'ALL /mcp/:customer': { at: { customer: randomUUID() } },
  }
}
