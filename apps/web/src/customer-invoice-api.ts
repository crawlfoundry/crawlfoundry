import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import { z } from 'zod'
import {
  InvoiceAnswer,
  InvoiceView,
  type InvoiceCommand,
  type InvoiceId,
} from '@crawlfoundry/contracts/customer-invoice'
import type { Organization } from '@crawlfoundry/contracts/organization'
import type { InvoiceApi } from '@crawlfoundry/server/invoices'
import { read } from './api.ts'

const api = hc<InvoiceApi>('/').api.v1
function invoiceApi(session: string, org: Organization) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': org.accessRevision }
  const team = { organizationId: org.organizationId }
  const { invoices } = api.organizations[':organizationId']
  return {
    page: (page: number, signal: AbortSignal) =>
      read(
        invoices.page[':page'].$get(
          { param: { ...team, page: String(page) } },
          { headers, init: { signal } },
        ),
        InvoiceView,
      ),
    command: (json: InvoiceCommand) =>
      read(invoices.$post({ param: team, json }, { headers }), InvoiceAnswer),
    file: async (id: InvoiceId, signal?: AbortSignal): Promise<Blob> => {
      const pending = invoices[':id'].file.$get(
        { param: { ...team, id } },
        { headers, ...(signal && { init: { signal } }) },
      )
      const answer = await pending.catch(() => undefined)
      if (answer?.ok && answer.headers.get('Content-Type') === 'application/pdf') return answer.blob()
      // Every other answer is a refusal, which read() turns into its error.
      return read(pending, z.never())
    },
  }
}

type Buyer = {
  data: { identity: { session: string } }
  generation: number
  view: { organization: Organization }
}
export function useInvoices({ data, generation, view }: Buyer, page = 1, enabled = true) {
  const { organization: o } = view
  const scope = [generation, o.organizationId, o.accessRevision]
  const cache = useQueryClient()
  const query = useQuery({
    queryKey: ['invoices', ...scope, page],
    queryFn: ({ signal }) => invoiceApi(data.identity.session, o).page(page, signal),
    enabled: enabled && o.level !== 'customer' && o.billing,
    retry: false,
    // The list of the previous page stays until the next one arrives.
    placeholderData: (previous, before) =>
      scope.every((part, i) => before?.queryKey[i + 1] === part) ? previous : undefined,
    // A document that is still being written appears on its own.
    refetchInterval: ({ state }) =>
      state.data?.items.some((item) => item.kind !== 'merchant' && !item.ready) ? 5000 : false,
  })
  // The details decide what a purchase costs, so its totals are read again too.
  const refresh = () =>
    Promise.all(
      ['invoices', 'payments'].map((key) => cache.invalidateQueries({ queryKey: [key, ...scope] })),
    )
  return { api: invoiceApi(data.identity.session, o), query, refresh, scope }
}
