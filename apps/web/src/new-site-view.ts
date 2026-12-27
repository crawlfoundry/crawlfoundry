import { useQuery } from '@tanstack/react-query'
import type { Organization, OrgView } from '@crawlfoundry/contracts/organization'
import { RequestError } from './api.ts'
import { useSessionPage } from './context.ts'
import { orgApi } from './organization-api.ts'

// The clients and websites of the organization a website is added to.
export function useSiteView(org: Organization | undefined) {
  const { data, generation } = useSessionPage()
  return useQuery<OrgView>({
    queryKey: ['site-dialog', generation, org?.organizationId, org?.accessRevision, org?.revision],
    queryFn: ({ signal }) => {
      if (!org) throw new RequestError('not_found')
      return orgApi(data.identity.session, org).view(signal)
    },
    // The client stays on screen while a change of the organization loads.
    placeholderData: (before) =>
      before?.organization.organizationId === org?.organizationId ? before : undefined,
    enabled: !!org,
    retry: false,
    gcTime: 0,
  })
}
