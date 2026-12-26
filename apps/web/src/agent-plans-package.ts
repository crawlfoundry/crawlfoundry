import { PackageId } from '@crawlfoundry/contracts/access'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

// Both the package detail and its single-package report read the same evidence.
export function useWorkPackage(enabled = true) {
  const { client, site, search } = usePage()
  const target = PackageId.safeParse(search.task)
  const query = useSiteQuery(
    ['package', search.task],
    async (signal) => {
      if (!target.success) throw new RequestError('not_found')
      const result = await client.task(target.data, signal)
      if (result.packageId !== target.data || result.workspaceId !== site.workspaceId)
        throw new RequestError('proxy')
      return result
    },
    enabled && target.success,
  )
  return { target, query }
}
