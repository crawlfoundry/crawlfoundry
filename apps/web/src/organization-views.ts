import { useMemo } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { canWork, type OrganizationChange, type OrgView } from '@crawlfoundry/contracts/organization'
import { RequestError } from './api.ts'
import { useSessionPage, type SessionPage } from './context.ts'
import type { Customer } from './customers-data.ts'
import { orgApi } from './organization-api.ts'
import type { OrganizationPage } from './organization-context.ts'
import { pendingView } from './paths.ts'

// The clients of the organizations this person works in, or of one of them.
// PostgreSQL decides which clients and websites a view holds, so nothing here
// widens the access.
export function useOrganizationViews(only?: string) {
  const { data, generation } = useSessionPage()
  const { session } = data.identity
  const organizations = (data.directory?.organizations ?? []).filter(
    (o) => canWork(o) && (!only || o.organizationId === only),
  )
  const { views, pending, failed } = useQueries({
    queries: organizations.map((org) => ({
      queryKey: ['clients', generation, org.organizationId, org.accessRevision, org.revision],
      queryFn: ({ signal }: { signal: AbortSignal }) => orgApi(session, org).view(signal),
      // A changed name or assignment replaces the list without an empty moment.
      placeholderData: (before: OrgView | undefined) =>
        before?.organization.organizationId === org.organizationId &&
        before.organization.accessRevision === org.accessRevision
          ? before
          : undefined,
      // Every change of clients and assignments moves the revision in the key.
      staleTime: Infinity,
      retry: false,
      gcTime: 0,
    })),
    combine: (results) => ({
      views: results.flatMap((result) => result.data ?? []),
      pending: results.some((result) => result.isPending),
      failed: results.some((result) => result.isError),
    }),
  })
  const clientOf = useMemo(() => {
    const map = new Map<string, Customer>()
    for (const view of views) {
      const clients = new Map(view.customers.map((client) => [client.id, client]))
      for (const site of view.sites) {
        const client = site.customerId === null ? undefined : clients.get(site.customerId)
        if (client) map.set(site.workspaceId, client)
      }
    }
    return map
  }, [views])
  return { views, pending, failed, clientOf }
}

// The clients of an organization whose websites this person sees.
export function useSiteClients(organizationId: string) {
  const { clientOf } = useOrganizationViews(organizationId)
  return useMemo(
    () => [...new Map([...clientOf.values()].map((client) => [client.id, client])).values()],
    [clientOf],
  )
}

// One command for the organization of this view. Afterwards the session and the
// view show the new state, also when another change came first.
export function organizationPage<T extends OrgView>(
  page: SessionPage,
  view: T,
  reload: () => Promise<unknown>,
): OrganizationPage<T> {
  const { feed, data } = page
  return {
    ...page,
    view,
    async change(command: OrganizationChange) {
      try {
        const result = await orgApi(data.identity.session, view.organization).change(command)
        if (command.action === 'leave') {
          // The restart ends this session's view, and a visit that waits for its code
          // with it. The address module keeps the target for the next one (paths.ts).
          pendingView.set('/dashboard', {})
          feed.restart()
        } else {
          feed.refresh()
          if (command.action !== 'transferOwner') await reload()
        }
        return result
      } catch (error) {
        if (error instanceof RequestError && error.code === 'unauthorized') feed.fail(error)
        else {
          feed.refresh()
          reload().catch(feed.fail)
        }
        throw error
      }
    },
  }
}
// The same for a view of useOrganizationViews.
export function useClientsPage(view: OrgView) {
  const page = useSessionPage()
  const queries = useQueryClient()
  return organizationPage(page, view, () =>
    queries.invalidateQueries({
      queryKey: ['clients', page.generation, view.organization.organizationId],
    }),
  )
}
