import { hc } from 'hono/client'
import { useQuery } from '@tanstack/react-query'
import {
  ApprovalPrice,
  ConnectionBudget,
  ConnectionPurchases,
  PurchaseApproval,
  PurchaseApprovals,
  PurchasePayer,
  type ApprovePurchase,
  type BudgetAction,
  type ConfirmBudget,
  type LowerBudget,
} from '@crawlfoundry/contracts/agent/budgets'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { PurchaseApi } from '@crawlfoundry/server/agent-purchases'
import { read } from './api.ts'
import { useSessionPage } from './context.ts'

const endpoint = hc<PurchaseApi>('/').api.v1
const signed = (session: string) => ({ 'X-Crawl-Session': session })

export type PayerInfo = Pick<PurchasePayer, 'payer' | 'payerName' | 'availableCents' | 'consent'>
export const readPayer = (session: string, organizationId: string, signal: AbortSignal) =>
  read(
    endpoint.organizations[':organizationId']['purchase-payer'].$get(
      { param: { organizationId } },
      { headers: signed(session), init: { signal } },
    ),
    PurchasePayer,
  )
// Budget and purchases of one connection. Only owners get here.
function moneyApi(session: string, organizationId: Organization['organizationId']) {
  const headers = signed(session)
  const one = endpoint.organizations[':organizationId'].connections[':connectionId']
  const at = (connectionId: string) => ({ organizationId, connectionId })
  return {
    budget: (id: string, signal: AbortSignal) =>
      read(one.budget.$get({ param: at(id) }, { headers, init: { signal } }), ConnectionBudget),
    confirm: (id: string, json: ConfirmBudget) =>
      read(one.budget.$post({ param: at(id), json }, { headers }), ConnectionBudget),
    lower: (id: string, json: LowerBudget) =>
      read(one.budget.lower.$post({ param: at(id), json }, { headers }), ConnectionBudget),
    state: (id: string, json: BudgetAction) =>
      read(one.budget.state.$post({ param: at(id), json }, { headers }), ConnectionBudget),
    purchases: (id: string, signal: AbortSignal) =>
      read(
        one.purchases.$get({ param: at(id), query: { limit: '50' } }, { headers, init: { signal } }),
        ConnectionPurchases,
      ),
  }
}
export function useMoneyApi(organization: Organization) {
  const { data, generation } = useSessionPage()
  const { organizationId } = organization
  return {
    api: moneyApi(data.identity.session, organizationId),
    key: ['programs', generation, organizationId, 'money'] as const,
  }
}
export function usePayer(organization: Organization) {
  const { data } = useSessionPage()
  const { key } = useMoneyApi(organization)
  return useQuery({
    queryKey: [...key, 'payer'],
    queryFn: ({ signal }) => readPayer(data.identity.session, organization.organizationId, signal),
    gcTime: 0,
    retry: false,
  })
}
export function useBudget(organization: Organization, connection: string) {
  const { api, key } = useMoneyApi(organization)
  return useQuery({
    queryKey: [...key, 'budget', connection],
    queryFn: ({ signal }) => api.budget(connection, signal),
    gcTime: 0,
    retry: false,
    refetchInterval: 15000,
  })
}
export function usePurchases(organization: Organization, connection: string) {
  const { api, key } = useMoneyApi(organization)
  return useQuery({
    queryKey: [...key, 'purchases', connection],
    queryFn: ({ signal }) => api.purchases(connection, signal),
    gcTime: 0,
    retry: false,
    refetchInterval: 15000,
  })
}

// The questions of programs to the people of one website.
export const approvalsApi = (session: string, workspaceId: string, signal: AbortSignal) =>
  read(
    endpoint.workspaces[':workspaceId']['purchase-approvals'].$get(
      { param: { workspaceId } },
      { headers: signed(session), init: { signal } },
    ),
    PurchaseApprovals,
  )
export function approvalApi(session: string, workspaceId: string, number: number) {
  const headers = signed(session)
  // Also for commands without a body.
  const bare = { headers: { ...headers, 'Content-Type': 'application/json' } }
  const one = endpoint.workspaces[':workspaceId']['purchase-approvals'][':number']
  const param = { workspaceId, number: String(number) }
  return {
    read: (signal: AbortSignal) =>
      read(one.$get({ param }, { headers, init: { signal } }), PurchaseApproval),
    // The price of now for this person. It costs nothing.
    price: () => read(one.price.$post({ param }, bare), ApprovalPrice),
    approve: (json: ApprovePurchase) =>
      read(one.approve.$post({ param, json }, { headers }), PurchaseApproval),
    decline: () => read(one.decline.$post({ param }, bare), PurchaseApproval),
  }
}
