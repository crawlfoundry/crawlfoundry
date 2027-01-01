import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { PurchaseItem } from '@crawlfoundry/contracts/payments'
import { errorLabel } from './api.ts'
import type { Label } from './messages.ts'
import type { OrganizationPage } from './organization-context.ts'
import { paymentApi } from './payments-api.ts'

// Also inside a purchase of a website, which knows the organization but not its whole view.
export type TopUpPage = Omit<OrganizationPage, 'view' | 'change'> & {
  view: Pick<OrganizationPage['view'], 'organization'>
}

export const sourceNames = { polar: 'Polar', stripe: 'Stripe' } as const

export function usePayments({ data, generation, view }: TopUpPage, page = 1) {
  const { organization: o } = view
  const scope = [generation, o.organizationId, o.accessRevision]
  const api = paymentApi(data.identity.session, o)
  const cache = useQueryClient()
  const query = useQuery({
    queryKey: ['payments', ...scope, page],
    queryFn: ({ signal }) => api.page(page, signal),
    enabled: o.level !== 'customer' && o.billing,
    retry: false,
    gcTime: 0,
    refetchInterval: 15000,
  })
  // Every figure that a purchase or refund can move.
  const refresh = () =>
    Promise.all(
      ['payments', 'balance', 'spending', 'available', 'connect-welcome'].map((key) =>
        cache.invalidateQueries({ queryKey: [key, ...scope] }),
      ),
    )
  return { api, query, refresh, scope }
}

// The provider that sold the balance keeps the invoice. The tab opens with the
// click, otherwise the browser would block it. A returned label says why not.
export async function openDocument(
  api: ReturnType<typeof paymentApi>,
  id: PurchaseItem['id'],
): Promise<Label | undefined> {
  const tab = window.open('', '_blank')
  if (tab) tab.opener = null
  let warning: Label
  try {
    const found = await api.document(id)
    if (found.state === 'ready') {
      if (tab) tab.location.replace(found.url)
      else window.location.assign(found.url)
      return undefined
    }
    warning = found.state === 'pending' ? 'payInvoicePending' : 'payInvoiceNone'
  } catch (error) {
    warning = errorLabel(error)
  }
  tab?.close()
  return warning
}
